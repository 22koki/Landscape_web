/* Shared photo validation and publishing. Public pages use only safeImageUrl. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RiverstoneImages = api;
})(typeof window === 'undefined' ? globalThis : window, function () {
  'use strict';
  const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
  const TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif']);
  const COLUMNS = 'slot,image_url,storage_path,updated_by,updated_at';

  function validateFile(file) {
    if (!file || !file.size) throw new Error('Choose a photo first. Empty files cannot be used.');
    const supported = TYPES.has(file.type) || (!file.type && /\.(jpe?g|png|webp|avif)$/i.test(file.name || ''));
    if (!supported) throw new Error('Choose a JPG, PNG, WebP or AVIF photo. For an iPhone HEIC photo, export or share it as JPG first.');
    if (file.size > MAX_UPLOAD_BYTES) throw new Error('This photo is larger than 12 MB. Choose a smaller copy.');
    return file;
  }

  function fitImage(width, height, maxEdge = 2000) {
    if (![width, height, maxEdge].every((value) => Number.isFinite(value) && value > 0)) {
      throw new Error('This photo has invalid dimensions. Please choose another.');
    }
    const scale = Math.min(1, maxEdge / Math.max(width, height));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
  }

  function safeImageUrl(value, config) {
    try {
      const base = new URL(config.supabaseUrl);
      const url = new URL(value);
      const prefix = `/storage/v1/object/public/${encodeURIComponent(config.bucket)}/`;
      if (base.protocol !== 'https:' || url.protocol !== 'https:' || url.origin !== base.origin || url.username || url.password) return null;
      if (!url.pathname.startsWith(prefix) || url.pathname.length <= prefix.length) return null;
      const path = decodeURIComponent(url.pathname.slice(prefix.length));
      if (path.split('/').some((part) => part === '..' || part === '.') || /[\\\u0000-\u001f]/.test(path)) return null;
      return url.href;
    } catch (_) {
      return null;
    }
  }

  async function prepareImage(source) {
    validateFile(source);
    const temporaryUrl = URL.createObjectURL(source);
    try {
      const image = await new Promise((resolve, reject) => {
        const decoded = new Image();
        decoded.onload = () => resolve(decoded);
        decoded.onerror = () => reject(new Error('This photo could not be opened. Try a different JPG or PNG copy.'));
        decoded.src = temporaryUrl;
      });
      if (Math.min(image.naturalWidth, image.naturalHeight) < 200 || Math.max(image.naturalWidth, image.naturalHeight) < 400) {
        throw new Error('This photo is too small to look clear. Choose a larger original.');
      }
      const size = fitImage(image.naturalWidth, image.naturalHeight);
      const canvas = document.createElement('canvas');
      canvas.width = size.width;
      canvas.height = size.height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Your browser could not prepare this photo. Try an updated browser.');
      context.drawImage(image, 0, 0, size.width, size.height);
      const encode = (quality) => new Promise((resolve, reject) => {
        canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('This photo could not be prepared. Try another image.')), 'image/webp', quality);
      });
      let file = await encode(0.86);
      if (file.size > 4 * 1024 * 1024) file = await encode(0.72);
      if (file.size > 4 * 1024 * 1024) throw new Error('This photo is still too large after resizing. Please choose a smaller copy.');
      return { file, ...size, originalBytes: source.size };
    } finally {
      URL.revokeObjectURL(temporaryUrl);
    }
  }

  function assertOwnerAndSlot(user, slot) {
    if (!user?.id) throw new Error('Please sign in again before changing a photo.');
    if (!slot?.key || !/^[a-z0-9-]+$/.test(slot.key)) throw new Error('This photo location is not valid. Reload the page and try again.');
  }

  async function removeOwnedFile(client, config, slot, path) {
    if (!path || !path.startsWith(`overrides/${slot.key}-`) || path.slice('overrides/'.length).includes('/')) return false;
    try {
      const { error } = await client.storage.from(config.bucket).remove([path]);
      return Boolean(error);
    } catch (_) {
      return true;
    }
  }

  async function saveOverride(client, config, user, slot, file, previous) {
    assertOwnerAndSlot(user, slot);
    validateFile(file);
    const extension = { 'image/webp': 'webp', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/avif': 'avif' }[file.type];
    if (!extension) throw new Error('The prepared photo has an unsupported format. Choose the photo again.');
    const path = `overrides/${slot.key}-${crypto.randomUUID()}.${extension}`;
    const storage = client.storage.from(config.bucket);
    const { error: uploadError } = await storage.upload(path, file, { cacheControl: '31536000', upsert: false, contentType: file.type });
    if (uploadError) throw new Error('The photo could not be uploaded. Check your connection and try again.');
    const { data: publicData } = storage.getPublicUrl(path);
    const imageUrl = safeImageUrl(publicData?.publicUrl, config);
    if (!imageUrl) throw new Error('The photo address could not be verified. Reload the editor before trying again.');
    const row = { slot: slot.key, image_url: imageUrl, storage_path: path, updated_by: user.id, updated_at: new Date().toISOString() };
    let saved;
    try {
      const result = await client.from('site_image_overrides').upsert(row, { onConflict: 'slot' }).select(COLUMNS).single();
      if (!result.error && result.data?.storage_path === path && result.data?.image_url === imageUrl) saved = result.data;
    } catch (_) { /* A lost response does not prove that the write failed. */ }
    if (!saved) {
      try {
        const result = await client.from('site_image_overrides').select(COLUMNS).eq('slot', slot.key).maybeSingle();
        if (!result.error && result.data?.storage_path === path && result.data?.image_url === imageUrl) saved = result.data;
      } catch (_) { /* Preserve files until the published state can be established. */ }
    }
    if (!saved) {
      throw new Error('We could not confirm that this photo was saved. Refresh the photo list before trying again. The uploaded file has been kept safe.');
    }
    const cleanupWarning = await removeOwnedFile(client, config, slot, previous?.storage_path === path ? null : previous?.storage_path);
    return { row: saved, cleanupWarning };
  }

  async function restoreOverride(client, config, user, slot, previous) {
    assertOwnerAndSlot(user, slot);
    if (!previous?.storage_path) throw new Error('Refresh the photo list before restoring this photo.');
    const result = await client.from('site_image_overrides').delete().eq('slot', slot.key).eq('storage_path', previous.storage_path).select('slot,storage_path');
    if (result.error) throw new Error('We could not confirm the restoration. Close the editor and choose Refresh photos before trying again.');
    if (!result.data?.some((row) => row.slot === slot.key && row.storage_path === previous.storage_path)) {
      throw new Error('This photo changed in another window. Refresh the photo list before restoring it.');
    }
    const check = await client.from('site_image_overrides').select(COLUMNS).eq('slot', slot.key).maybeSingle();
    if (check.error || check.data) throw new Error('The photo changed while we were checking it. Refresh the photo list to see the latest version.');
    return { cleanupWarning: await removeOwnedFile(client, config, slot, previous.storage_path) };
  }

  return Object.freeze({ MAX_UPLOAD_BYTES, validateFile, fitImage, safeImageUrl, prepareImage, saveOverride, restoreOverride });
});
