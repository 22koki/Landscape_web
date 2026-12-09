'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const {
  MAX_UPLOAD_BYTES,
  validateFile,
  fitImage,
  safeImageUrl,
  saveOverride,
  restoreOverride,
} = require('../landscape/assets/image-tools.js');

const config = { supabaseUrl: 'https://photos.example.test', bucket: 'site-images' };
const user = { id: 'owner-test-id' };
const slot = { key: 'home-hero' };
const publicUrl = (path) => `${config.supabaseUrl}/storage/v1/object/public/${config.bucket}/${path}`;
const previous = {
  slot: slot.key,
  storage_path: 'overrides/home-hero-previous.webp',
  image_url: publicUrl('overrides/home-hero-previous.webp'),
};
const photo = () => new Blob(['test image bytes'], { type: 'image/webp' });

// Model the storage/database boundary, including lost acknowledgements and
// another editor changing the same photo. No network or real uploads are used.
function fakeClient(options = {}) {
  const state = { row: { ...previous }, events: [], uploaded: null };
  const client = {
    storage: {
      from(bucket) {
        assert.equal(bucket, config.bucket);
        return {
          async upload(path) {
            state.events.push({ type: 'upload', path });
            state.uploaded = path;
            return { error: options.uploadError || null };
          },
          getPublicUrl(path) { return { data: { publicUrl: publicUrl(path) } }; },
          async remove(paths) {
            state.events.push({ type: 'remove', paths });
            return { error: options.cleanupError || null };
          },
        };
      },
    },
    from(table) {
      assert.equal(table, 'site_image_overrides');
      let operation = 'read';
      let nextRow;
      const filters = {};
      const finish = async () => {
        if (operation === 'upsert') {
          state.events.push({ type: 'save', row: nextRow });
          if (options.save) return options.save(nextRow, state);
          state.row = nextRow;
          return { data: nextRow, error: null };
        }
        if (operation === 'delete') {
          state.events.push({ type: 'delete', filters: { ...filters } });
          if (options.removeRow) return options.removeRow(filters, state);
          const matches = state.row && Object.entries(filters).every(([key, value]) => state.row[key] === value);
          const removed = matches ? [state.row] : [];
          if (matches) state.row = null;
          return { data: removed, error: null };
        }
        state.events.push({ type: 'read', filters: { ...filters } });
        if (options.read) return options.read(filters, state);
        return { data: state.row, error: null };
      };
      const query = {
        upsert(row) { operation = 'upsert'; nextRow = row; return query; },
        delete() { operation = 'delete'; return query; },
        select() { return query; },
        eq(key, value) { filters[key] = value; return query; },
        single() { return finish(); },
        maybeSingle() { return finish(); },
        then(resolve, reject) { return finish().then(resolve, reject); },
      };
      return query;
    },
  };
  return { client, state };
}

test('accepts supported, nonempty files up to the upload limit', () => {
  for (const type of ['image/jpeg', 'image/png', 'image/webp', 'image/avif']) {
    const file = { type, size: MAX_UPLOAD_BYTES, name: 'photo' };
    assert.equal(validateFile(file), file);
  }
  const untypedPhoto = { type: '', size: 1024, name: 'garden.JPG' };
  assert.equal(validateFile(untypedPhoto), untypedPhoto);
});

test('rejects missing, empty, unsupported and oversized files', () => {
  for (const file of [
    null,
    { type: 'image/jpeg', size: 0 },
    { type: 'text/html', size: 1024, name: 'photo.jpg' },
    { type: '', size: 1024, name: 'photo.html' },
    { type: 'image/heic', size: 1024, name: 'photo.heic' },
    { type: 'image/png', size: MAX_UPLOAD_BYTES + 1 },
  ]) assert.throws(() => validateFile(file));
});

test('fits portrait and landscape photos without distortion or upscaling', () => {
  assert.deepEqual(fitImage(6000, 4000), { width: 2000, height: 1333 });
  assert.deepEqual(fitImage(3000, 4500), { width: 1333, height: 2000 });
  assert.deepEqual(fitImage(700, 500), { width: 700, height: 500 });
  assert.deepEqual(fitImage(3200, 1600, 800), { width: 800, height: 400 });
  for (const values of [[0, 100], [100, -1], [Infinity, 100], [100, 100, 0]]) {
    assert.throws(() => fitImage(...values));
  }
});

test('accepts public image URLs only from the configured HTTPS storage bucket', () => {
  const valid = publicUrl('overrides/home-hero-image.webp');
  assert.equal(safeImageUrl(valid, config), valid);
  for (const value of [
    'javascript:alert(1)',
    'data:image/svg+xml,<svg/>',
    valid.replace('https:', 'http:'),
    valid.replace('photos.example.test', 'other.example.test'),
    valid.replace('/site-images/', '/other-bucket/'),
    valid.replace('https://', 'https://user:password@'),
    `${config.supabaseUrl}/storage/v1/object/public/${config.bucket}/`,
    publicUrl('safe%2F..%2Fprivate.webp'),
    publicUrl('unsafe%5Cphoto.webp'),
    publicUrl('unsafe%00photo.webp'),
    '/relative/photo.webp',
  ]) assert.equal(safeImageUrl(value, config), null, value);
});

test('a confirmed save publishes the new row before cleaning up the old photo', async () => {
  const { client, state } = fakeClient();
  const result = await saveOverride(client, config, user, slot, photo(), previous);
  assert.equal(result.row.storage_path, state.uploaded);
  assert.equal(result.row.image_url, publicUrl(state.uploaded));
  assert.equal(state.row.storage_path, state.uploaded);
  assert.equal(result.cleanupWarning, false);
  const removed = state.events.filter((event) => event.type === 'remove');
  assert.deepEqual(removed.map((event) => event.paths), [[previous.storage_path]]);
  assert.ok(state.events.findIndex((event) => event.type === 'save') < state.events.findIndex((event) => event.type === 'remove'));
});

test('an upload failure never changes the published row or removes its image', async () => {
  const { client, state } = fakeClient({ uploadError: new Error('storage unavailable') });
  await assert.rejects(saveOverride(client, config, user, slot, photo(), previous));
  assert.deepEqual(state.row, previous);
  assert.deepEqual(state.events.map((event) => event.type), ['upload']);
});

test('a lost save acknowledgement is reconciled before reporting success', async () => {
  const { client, state } = fakeClient({
    save(row, data) {
      data.row = row;
      throw new Error('network connection lost after commit');
    },
  });
  const result = await saveOverride(client, config, user, slot, photo(), previous);
  assert.equal(result.row.storage_path, state.uploaded);
  const readIndex = state.events.findIndex((event) => event.type === 'read');
  const cleanupIndex = state.events.findIndex((event) => event.type === 'remove');
  assert.ok(readIndex >= 0 && cleanupIndex > readIndex);
});

test('an unconfirmed save preserves both uploads, including when it may have committed', async () => {
  for (const committed of [false, true]) {
    const { client, state } = fakeClient({
      save(row, data) {
        if (committed) data.row = row;
        return { data: null, error: new Error('save response unavailable') };
      },
      read() { return { data: null, error: new Error('read unavailable') }; },
    });
    await assert.rejects(saveOverride(client, config, user, slot, photo(), previous), /could not confirm/i);
    assert.ok(state.uploaded);
    assert.equal(state.events.some((event) => event.type === 'remove'), false);
    assert.equal(state.row.storage_path, committed ? state.uploaded : previous.storage_path);
  }
});

test('cleanup failure is a warning after a successfully published save', async () => {
  const { client, state } = fakeClient({ cleanupError: new Error('cleanup unavailable') });
  const result = await saveOverride(client, config, user, slot, photo(), previous);
  assert.equal(result.cleanupWarning, true);
  assert.equal(state.row.storage_path, state.uploaded);
});

test('saving a photo never deletes a file belonging to another photo position', async () => {
  const { client, state } = fakeClient();
  await saveOverride(client, config, user, slot, photo(), { ...previous, storage_path: 'overrides/gallery-1-shared.webp' });
  assert.equal(state.events.some((event) => event.type === 'remove'), false);
});

test('restoring verifies the override is gone before deleting its uploaded photo', async () => {
  const { client, state } = fakeClient();
  const result = await restoreOverride(client, config, user, slot, previous);
  assert.equal(state.row, null);
  assert.equal(result.cleanupWarning, false);
  assert.deepEqual(state.events.map((event) => event.type), ['delete', 'read', 'remove']);
  assert.deepEqual(state.events[2].paths, [previous.storage_path]);
});

test('restoring does not remove a newer photo saved from another window', async () => {
  const { client, state } = fakeClient();
  const newer = { ...previous, storage_path: 'overrides/home-hero-newer.webp', image_url: publicUrl('overrides/home-hero-newer.webp') };
  state.row = newer;
  await assert.rejects(restoreOverride(client, config, user, slot, previous), /changed in another window/i);
  assert.deepEqual(state.row, newer);
  assert.equal(state.events.some((event) => event.type === 'remove'), false);
});

test('restore failure or an uncertain final state preserves the uploaded file', async () => {
  const scenarios = [
    { removeRow() { return { data: null, error: new Error('delete denied') }; } },
    { read() { return { data: null, error: new Error('read unavailable') }; } },
    { read() { return { data: { ...previous, storage_path: 'overrides/home-hero-concurrent.webp' }, error: null }; } },
  ];
  for (const scenario of scenarios) {
    const { client, state } = fakeClient(scenario);
    await assert.rejects(restoreOverride(client, config, user, slot, previous));
    assert.equal(state.events.some((event) => event.type === 'remove'), false);
  }
});

test('save and restore require a signed-in user before any storage or row changes', async () => {
  const { client, state } = fakeClient();
  await assert.rejects(saveOverride(client, config, null, slot, photo(), previous), /sign in/i);
  await assert.rejects(restoreOverride(client, config, null, slot, previous), /sign in/i);
  assert.deepEqual(state.events, []);
});

test('sign-in stays disabled and prevents form navigation when its dependencies fail', async () => {
  const source = readFileSync(join(__dirname, '../landscape/assets/admin.js'), 'utf8');
  const dependencies = [
    {},
    { RIVERSTONE_IMAGE_MANAGER: config },
    { RIVERSTONE_IMAGE_MANAGER: config, supabase: { createClient() { throw new Error('SDK failed to initialize'); } }, RiverstoneImages: {} },
  ];
  for (const window of dependencies) {
    let submit;
    let prevented = false;
    const fields = { disabled: true };
    const status = { textContent: '', classList: { toggle() {} } };
    const retry = { hidden: true, addEventListener() {} };
    const form = {
      addEventListener(name, callback) { if (name === 'submit') submit = callback; },
      reportValidity() { throw new Error('Disabled credential fields should not be read'); },
    };
    const nodes = {
      '[data-login-form]': form,
      '[data-login-fields]': fields,
      '[data-login-message]': status,
      '[data-retry-login]': retry,
    };
    vm.runInNewContext(source, { window, document: { querySelector: (selector) => nodes[selector] } });
    assert.equal(fields.disabled, true);
    assert.equal(retry.hidden, false);
    assert.match(status.textContent, /could not (load|start)/i);
    await submit({ preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(fields.disabled, true);
  }
});
