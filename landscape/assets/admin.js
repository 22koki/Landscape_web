(() => {
  'use strict';
  const find = (selector) => document.querySelector(selector);
  const form = find('[data-login-form]');
  if (!form) return;
  const fields = find('[data-login-fields]');
  const loginMessage = find('[data-login-message]');
  const retry = find('[data-retry-login]');
  const requestReset = find('[data-request-reset]');
  const resetMessage = find('[data-reset-request-message]');
  let client;
  let signingIn = false;
  let requestingReset = false;
  let resetAvailableAt = 0;
  const message = (element, text, success = false) => {
    element.textContent = text;
    element.classList.toggle('success', success);
  };
  // Fail closed before accessing optional dependencies. The HTML fieldset starts disabled.
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!client || signingIn || requestingReset || !form.reportValidity()) return;
    signingIn = true;
    updateResetButton();
    const password = form.elements.password.value;
    fields.disabled = true;
    message(loginMessage, 'Signing in…');
    try {
      const result = await client.auth.signInWithPassword({ email: config.ownerEmail, password });
      if (result.error) {
        const invalid = /invalid login|invalid credentials/i.test(result.error.message || '');
        throw new Error(invalid ? 'That password did not work. Please check it and try again.' : 'Sign-in is unavailable right now. Check your connection and try again.');
      }
      await showDashboard();
      form.elements.password.value = '';
    } catch (error) {
      message(loginMessage, error.message || 'We could not sign you in. Please try again.');
    } finally {
      fields.disabled = false;
      signingIn = false;
      updateResetButton();
    }
  });
  retry.addEventListener('click', () => window.location.reload());
  const config = window.RIVERSTONE_IMAGE_MANAGER;
  const photos = window.RiverstoneImages;
  if (!config || !window.supabase?.createClient || !photos) {
    message(loginMessage, 'The secure photo editor could not load. Check your connection, then reload this page.');
    retry.hidden = false;
    return;
  }
  try {
    client = window.supabase.createClient(config.supabaseUrl, config.supabaseKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, flowType: 'implicit' },
      global: { fetch: (url, options = {}) => {
        const controller = new AbortController();
        const abort = () => controller.abort();
        if (options.signal?.aborted) controller.abort();
        else options.signal?.addEventListener('abort', abort, { once: true });
        const timer = setTimeout(abort, 45000);
        return fetch(url, { ...options, signal: controller.signal }).finally(() => {
          clearTimeout(timer);
          options.signal?.removeEventListener('abort', abort);
        });
      } }
    });
  } catch (_) {
    message(loginMessage, 'The photo editor could not start. Reload the page and try again.');
    retry.hidden = false;
    return;
  }
  function updateResetButton() {
    if (requestReset) requestReset.disabled = !client || signingIn || requestingReset || Date.now() < resetAvailableAt;
  }
  requestReset?.addEventListener('click', async () => {
    if (!client || signingIn || requestingReset || Date.now() < resetAvailableAt) return;
    requestingReset = true;
    fields.disabled = true;
    updateResetButton();
    message(resetMessage, 'Requesting your password reset email…');
    try {
      const redirectTo = new URL('reset-password.html', window.location.href).href;
      const { error } = await client.auth.resetPasswordForEmail(config.ownerEmail, { redirectTo });
      if (error) {
        if (error.code === 'email_address_not_authorized') {
          message(resetMessage, 'Password reset emails are not enabled for this address yet. Please contact your website administrator to finish email setup.');
        } else if (error.status === 429 || ['over_email_send_rate_limit', 'over_request_rate_limit'].includes(error.code)) {
          message(resetMessage, 'Too many reset requests. Check your inbox and wait a few minutes before trying again.');
        } else {
          message(resetMessage, 'The reset email could not be requested. Please try again shortly or contact your website administrator.');
        }
      } else {
        message(resetMessage, `Reset email requested. Check ${config.ownerEmail}, including Spam, and open the latest reset link.`, true);
        requestReset.textContent = 'Send another reset email';
      }
    } catch (_) {
      message(resetMessage, 'We could not confirm whether the email was sent. Check your inbox before trying again.');
    } finally {
      requestingReset = false;
      fields.disabled = false;
      resetAvailableAt = Date.now() + 60000;
      updateResetButton();
      setTimeout(updateResetButton, 60000);
    }
  });
  const loginPanel = find('[data-login-panel]');
  const dashboard = find('[data-dashboard]');
  const globalMessage = find('[data-global-message]');
  const groupsRoot = find('[data-image-groups]');
  const filters = find('[data-page-filters]');
  const editor = find('[data-photo-editor]');
  const restoreDialog = find('[data-restore-dialog]');
  const discardDialog = find('[data-discard-dialog]');
  const currentPhoto = find('[data-current-photo]');
  const newPhoto = find('[data-new-photo]');
  const input = find('[data-photo-input]');
  const saveButton = find('[data-save-photo]');
  const restoreButton = find('[data-restore-photo]');
  const editorMessage = find('[data-editor-message]');
  const fileDetail = find('[data-file-detail]');
  const signOut = find('[data-sign-out]');
  const state = { user: null, overrides: new Map(), group: 'all', slot: null, selected: null, previewUrl: null, preparing: false, saving: false, selection: 0, opener: null };
  const groupLabels = { 'Home page': 'Home', 'Services page': 'Services', 'Gallery page': 'Projects', 'Contact page': 'Contact' };

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }
  function originalUrl(slot) { return new URL(slot.src, window.location.href).href; }
  function publishedUrl(slot) {
    return photos.safeImageUrl(state.overrides.get(slot.key)?.image_url, config) || originalUrl(slot);
  }
  async function getOwner() {
    const { data, error } = await client.auth.getUser();
    const user = data?.user;
    if (error || !user || user.email?.toLowerCase() !== config.ownerEmail.toLowerCase()) {
      throw new Error('Please sign in with the Riverstone owner account to manage photos.');
    }
    const access = await client.from('image_admins').select('email').eq('email', config.ownerEmail).maybeSingle();
    if (access.error || !access.data) throw new Error('Photo editing is not available for this account. Please contact the website administrator.');
    state.user = user;
    return user;
  }
  async function loadOverrides() {
    const { data, error } = await client.from('site_image_overrides').select('slot,image_url,storage_path,updated_by,updated_at');
    if (error) throw new Error('The photo list could not load. Check your connection and try again.');
    state.overrides = new Map((data || []).map((row) => [row.slot, row]));
  }
  async function showDashboard() {
    await getOwner();
    await loadOverrides();
    renderFilters();
    renderCards();
    loginPanel.hidden = true;
    dashboard.hidden = false;
    message(globalMessage, 'Choose a photo below. Changes appear on the website after you save.');
    document.documentElement.dataset.managerReady = 'true';
    dashboard.querySelector('h1').setAttribute('tabindex', '-1');
    dashboard.querySelector('h1').focus();
  }
  function renderFilters() {
    filters.replaceChildren();
    ['all', ...new Set(config.slots.map((slot) => slot.group))].forEach((group) => {
      const button = element('button', 'page-filter', group === 'all' ? 'All photos' : groupLabels[group] || group);
      button.type = 'button';
      button.dataset.group = group;
      button.setAttribute('aria-pressed', String(group === state.group));
      button.classList.toggle('is-active', group === state.group);
      button.addEventListener('click', () => {
        state.group = group;
        filters.querySelectorAll('button').forEach((item) => {
          const active = item.dataset.group === group;
          item.setAttribute('aria-pressed', String(active));
          item.classList.toggle('is-active', active);
        });
        renderCards();
      });
      filters.append(button);
    });
  }
  function renderCards() {
    groupsRoot.replaceChildren();
    const groups = new Map();
    config.slots.forEach((slot) => {
      if (state.group !== 'all' && slot.group !== state.group) return;
      if (!groups.has(slot.group)) groups.set(slot.group, []);
      groups.get(slot.group).push(slot);
    });
    groups.forEach((slots, group) => {
      const section = element('section', 'image-group');
      section.append(element('h2', '', `${groupLabels[group] || group} photos`));
      const grid = element('div', 'image-grid');
      slots.forEach((slot) => {
        const card = element('article', 'image-card');
        const preview = element('div', 'image-preview');
        const image = element('img');
        image.alt = slot.label;
        image.src = publishedUrl(slot);
        image.loading = 'lazy';
        image.addEventListener('error', () => { image.src = originalUrl(slot); }, { once: true });
        preview.append(image, element('span', 'image-badge', state.overrides.has(slot.key) ? 'Updated photo' : 'Original photo'));
        const content = element('div', 'image-card-body');
        content.append(element('h3', '', slot.label));
        content.append(element('p', 'image-location', slot.background || slot.key.endsWith('hero') ? 'Page banner' : `${groupLabels[group] || group} page`));
        const button = element('button', 'change-photo', 'Change photo');
        button.type = 'button';
        button.setAttribute('aria-label', `Change photo: ${slot.label} (${groupLabels[group] || group})`);
        button.addEventListener('click', () => openEditor(slot, button));
        content.append(button);
        card.append(preview, content);
        grid.append(card);
      });
      section.append(grid);
      groupsRoot.append(section);
    });
  }
  function clearPreview() {
    state.selection += 1;
    state.selected = null;
    state.preparing = false;
    if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
    state.previewUrl = null;
    input.value = '';
    newPhoto.removeAttribute('src');
    newPhoto.hidden = true;
    fileDetail.textContent = '';
    find('[data-preview-label]').textContent = 'Choose a new photo';
  }
  function setBusy(busy) {
    state.saving = busy;
    editor.setAttribute('aria-busy', String(busy || state.preparing));
    editor.querySelectorAll('button,input').forEach((control) => { control.disabled = busy; });
    saveButton.disabled = busy || state.preparing || !state.selected;
    signOut.disabled = busy;
    restoreDialog.querySelectorAll('button').forEach((button) => { button.disabled = busy; });
  }
  function openEditor(slot, opener) {
    clearPreview();
    state.slot = slot;
    state.opener = opener;
    find('[data-editor-title]').textContent = slot.label;
    find('[data-editor-description]').textContent = `${groupLabels[slot.group] || slot.group} page · Choose a replacement, check the preview, then save.`;
    currentPhoto.src = publishedUrl(slot);
    currentPhoto.alt = `Current ${slot.label.toLowerCase()}`;
    newPhoto.alt = `Preview of the new ${slot.label.toLowerCase()}`;
    restoreButton.hidden = !state.overrides.has(slot.key);
    message(editorMessage, 'Only this photo will change. The website layout stays the same.');
    setBusy(false);
    editor.showModal();
    input.focus();
  }
  function closeEditor() {
    clearPreview();
    if (restoreDialog.open) restoreDialog.close();
    if (discardDialog.open) discardDialog.close();
    if (editor.open) editor.close();
    state.slot = null;
    if (state.opener?.isConnected) state.opener.focus();
    else filters.querySelector('[aria-pressed="true"]')?.focus();
  }
  function requestClose() {
    if (state.saving) return;
    if (state.selected || state.preparing) discardDialog.showModal();
    else closeEditor();
  }
  input.addEventListener('change', async () => {
    if (state.saving) return;
    const file = input.files[0];
    if (!file) return;
    if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
    state.previewUrl = null;
    state.selected = null;
    newPhoto.hidden = true;
    newPhoto.removeAttribute('src');
    fileDetail.textContent = '';
    const selection = ++state.selection;
    state.preparing = true;
    setBusy(false);
    message(editorMessage, 'Preparing your photo…');
    try {
      const prepared = await photos.prepareImage(file);
      if (selection !== state.selection || !editor.open) return;
      state.selected = prepared.file;
      state.previewUrl = URL.createObjectURL(prepared.file);
      newPhoto.src = state.previewUrl;
      newPhoto.hidden = false;
      find('[data-preview-label]').textContent = 'New photo preview';
      const kb = Math.ceil(prepared.file.size / 1024);
      fileDetail.textContent = `${file.name} · ${prepared.width} × ${prepared.height} · ${kb < 1024 ? `${kb} KB` : `${(kb / 1024).toFixed(1)} MB`}`;
      message(editorMessage, 'Preview ready. Choose Save photo to update the website.');
    } catch (error) {
      if (selection !== state.selection) return;
      message(editorMessage, error.message || 'This photo could not be prepared. Please choose another.');
    } finally {
      if (selection === state.selection) { state.preparing = false; setBusy(false); }
    }
  });
  saveButton.addEventListener('click', async () => {
    if (state.saving || state.preparing || !state.selected || !state.slot) return;
    const slot = state.slot;
    const file = state.selected;
    setBusy(true);
    saveButton.textContent = 'Saving…';
    message(editorMessage, 'Saving your photo. Please keep this window open.');
    try {
      const user = await getOwner();
      const result = await photos.saveOverride(client, config, user, slot, file, state.overrides.get(slot.key));
      state.overrides.set(slot.key, result.row);
      renderCards();
      closeEditor();
      message(globalMessage, `${slot.label} saved. The new photo is live; refresh any website page you already had open.`, true);
      if (result.cleanupWarning) console.warn('Photo saved; an unused older file could not be removed.');
    } catch (error) {
      message(editorMessage, error.message || 'The photo could not be saved. Please try again.');
    } finally { setBusy(false); saveButton.textContent = 'Save photo'; }
  });
  restoreButton.addEventListener('click', () => {
    if (!state.saving && state.slot) restoreDialog.showModal();
  });
  find('[data-cancel-restore]').addEventListener('click', () => restoreDialog.close());
  find('[data-confirm-restore]').addEventListener('click', async () => {
    if (state.saving || !state.slot) return;
    const slot = state.slot;
    const previous = state.overrides.get(slot.key);
    // A pending image decode must not re-enable controls during restoration.
    clearPreview();
    setBusy(true);
    restoreDialog.close();
    message(editorMessage, 'Restoring the original photo…');
    try {
      const user = await getOwner();
      const result = await photos.restoreOverride(client, config, user, slot, previous);
      state.overrides.delete(slot.key);
      renderCards();
      closeEditor();
      message(globalMessage, `${slot.label} now uses the original photo.`, true);
      if (result.cleanupWarning) console.warn('Original photo restored; an unused upload could not be removed.');
    } catch (error) {
      message(editorMessage, error.message || 'The original photo could not be restored. Please try again.');
    } finally { setBusy(false); }
  });
  find('[data-editor-close]').addEventListener('click', requestClose);
  find('[data-cancel-photo]').addEventListener('click', requestClose);
  editor.addEventListener('cancel', (event) => { event.preventDefault(); requestClose(); });
  restoreDialog.addEventListener('cancel', (event) => { if (state.saving) event.preventDefault(); });
  find('[data-confirm-discard]').addEventListener('click', closeEditor);
  find('[data-cancel-discard]').addEventListener('click', () => discardDialog.close());
  window.addEventListener('beforeunload', (event) => {
    if (state.selected || state.preparing || state.saving) { event.preventDefault(); event.returnValue = ''; }
  });
  find('[data-toggle-password]').addEventListener('click', (event) => {
    const show = form.elements.password.type === 'password';
    form.elements.password.type = show ? 'text' : 'password';
    event.currentTarget.textContent = show ? 'Hide password' : 'Show password';
    event.currentTarget.setAttribute('aria-pressed', String(show));
  });
  find('[data-refresh-photos]').addEventListener('click', async (event) => {
    if (state.saving || editor.open) return;
    const button = event.currentTarget;
    button.disabled = true;
    message(globalMessage, 'Checking the latest saved photos…');
    try {
      await getOwner();
      await loadOverrides();
      renderCards();
      message(globalMessage, 'The photo list is up to date.', true);
    } catch (error) {
      message(globalMessage, error.message || 'The latest photos could not be loaded. Please try again.');
    } finally { button.disabled = false; }
  });
  function showLogin(text) {
    closeEditor();
    state.user = null;
    state.overrides.clear();
    groupsRoot.replaceChildren();
    dashboard.hidden = true;
    loginPanel.hidden = false;
    fields.disabled = false;
    form.elements.password.value = '';
    form.elements.password.type = 'password';
    find('[data-toggle-password]').textContent = 'Show password';
    find('[data-toggle-password]').setAttribute('aria-pressed', 'false');
    message(loginMessage, text);
  }
  signOut.addEventListener('click', async () => {
    if (state.saving) return;
    signOut.disabled = true;
    try {
      const { error } = await client.auth.signOut({ scope: 'local' });
      if (error) throw error;
      showLogin('You are signed out. Your saved photos remain on the website.');
    } catch (_) {
      message(globalMessage, 'Sign-out could not be confirmed. Please try again before leaving a shared device.');
    } finally { signOut.disabled = false; }
  });
  client.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT') showLogin('Your session has ended. Sign in again to edit photos.');
  });
  (async () => {
    try {
      const { data, error } = await client.auth.getSession();
      if (error) throw error;
      if (data.session) await showDashboard();
      else message(loginMessage, 'Sign in with the existing Riverstone owner password.');
    } catch (_) {
      message(loginMessage, 'Sign in to continue. If the service is unavailable, reload this page in a moment.');
    } finally {
      if (!signingIn && !requestingReset) fields.disabled = false;
      updateResetButton();
    }
  })();
})();

