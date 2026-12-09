(() => {
  'use strict';
  const find = (selector) => document.querySelector(selector);
  const form = find('[data-password-reset-form]');
  if (!form) return;
  const fields = find('[data-password-reset-fields]');
  const status = find('[data-reset-message]');
  const retry = find('[data-retry-reset]');
  const heading = find('[data-reset-heading]');
  const intro = find('[data-reset-intro]');
  const returnLink = find('[data-return-login]');
  const markerKey = 'riverstone-owner-recovery-state';
  const storageKey = 'riverstone-owner-password-recovery';
  const recoveryLifetime = 30 * 60 * 1000;
  let client;
  let recoverySeen = false;
  let readyUserId = null;
  let verifying = false;
  let saving = false;
  let completed = false;
  let recoveryVersion = 0;
  let marker = null;
  let storage;

  function message(text, success = false) {
    status.textContent = text;
    status.classList.toggle('success', success);
  }
  function clearPasswords() {
    form.elements.password.value = '';
    form.elements.confirmation.value = '';
    form.elements.password.type = 'password';
    form.elements.confirmation.type = 'password';
  }
  function clearMarker() {
    marker = null;
    try { storage?.removeItem(markerKey); } catch (_) { /* Private browsing can disable storage. */ }
  }
  function removeCallbackFromUrl() {
    try { window.history.replaceState(null, '', window.location.pathname); } catch (_) { /* The form remains safe without History support. */ }
  }
  function requireNewLink(text) {
    recoveryVersion += 1;
    recoverySeen = false;
    readyUserId = null;
    fields.disabled = true;
    retry.hidden = true;
    clearPasswords();
    clearMarker();
    message(text || 'This reset link has expired or has already been used. Go back to sign in and request a new link.');
    returnLink.textContent = 'Back to sign in — request a new link';
  }
  function isOwner(user) {
    return user && user.id && user.email?.toLowerCase() === config.ownerEmail.toLowerCase();
  }
  function expiredSession(error) {
    return ['session_not_found', 'session_expired', 'refresh_token_not_found', 'refresh_token_already_used', 'bad_jwt', 'invalid_jwt', 'otp_expired', 'reauthentication_needed', 'user_not_found'].includes(error?.code) || error?.status === 401;
  }
  function retryableSession(error) {
    // The SDK assigns 500 to malformed callback errors; those need a new link, not a retry.
    if (['AuthImplicitGrantRedirectError', 'AuthPKCEGrantCodeExchangeError'].includes(error?.name)) return false;
    return error && (error.name === 'AuthRetryableFetchError' || !error.status || error.status >= 500);
  }

  // Always intercept the form before loading optional dependencies. Never put a password in a URL.
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!client || !readyUserId || saving || completed || fields.disabled) return;
    if (!marker || marker.expiresAt <= Date.now()) {
      requireNewLink();
      return;
    }
    const password = form.elements.password.value;
    if (password.length < 8) {
      message('Use at least 8 characters for your new password.');
      form.elements.password.focus();
      return;
    }
    if (password !== form.elements.confirmation.value) {
      message('Your passwords do not match. Enter the same password in both fields.');
      form.elements.confirmation.focus();
      return;
    }
    if (!form.reportValidity()) return;
    saving = true;
    fields.disabled = true;
    retry.hidden = true;
    message('Saving your new password…');
    try {
      // Recheck the server-verified account immediately before updating it.
      const verified = await client.auth.getUser();
      if (verified.error) throw verified.error;
      if (!isOwner(verified.data?.user) || verified.data.user.id !== readyUserId) {
        requireNewLink('This link is not for the Riverstone owner account. Go back to sign in and request a new link.');
        return;
      }
      const result = await client.auth.updateUser({ password });
      if (result.error) throw result.error;
      completed = true;
      readyUserId = null;
      clearPasswords();
      clearMarker();
      removeCallbackFromUrl();
      form.hidden = true;
      heading.textContent = 'Password updated.';
      intro.textContent = 'Your new password is ready to use.';
      returnLink.textContent = 'Sign in with your new password →';
      message('You can now sign in to manage your website photos.', true);
      try {
        const signedOut = await client.auth.signOut({ scope: 'local' });
        if (signedOut.error) throw signedOut.error;
      } catch (_) {
        message('Your password was saved. Close this tab, then sign in with your new password.', true);
      } finally {
        client.auth.stopAutoRefresh?.();
        try { storage?.removeItem(storageKey); } catch (_) { /* The recovery client is isolated from the photo editor. */ }
      }
      heading.setAttribute('tabindex', '-1');
      heading.focus();
    } catch (error) {
      if (expiredSession(error)) requireNewLink();
      else if (error?.code === 'same_password') message('Choose a different password from the one you used before.');
      else if (error?.code === 'weak_password') message('Please choose a stronger password. Try a longer password with a mixture of letters, numbers and symbols.');
      else if (error?.status === 429 || error?.code === 'over_request_rate_limit') message('Please wait a few minutes before trying again.');
      else message('We could not confirm the change. Try signing in with your new password. If it does not work, return here and try again.');
    } finally {
      saving = false;
      fields.disabled = !readyUserId || completed;
    }
  });
  retry.addEventListener('click', () => {
    if (client && (recoverySeen || marker)) verifyRecovery();
    else window.location.reload();
  });

  const config = window.RIVERSTONE_IMAGE_MANAGER;
  if (!config?.ownerEmail || !window.supabase?.createClient) {
    message('The secure password page could not load. Check your connection and try again.');
    retry.hidden = false;
    return;
  }
  const currentUrl = new URL(window.location.href);
  const fragment = new URLSearchParams(currentUrl.hash.slice(1));
  const query = currentUrl.searchParams;
  const hasCallback = ['access_token', 'refresh_token', 'type', 'error', 'error_code', 'error_description'].some((key) => fragment.has(key)) || query.has('code') || query.has('error') || query.has('error_code');
  const isRecoveryUrl = fragment.get('type') === 'recovery' && fragment.has('access_token') && fragment.has('refresh_token');
  try {
    storage = window.sessionStorage;
    // A storage object can exist even when browser privacy settings or quota deny access.
    const probe = `${storageKey}-probe`;
    storage?.setItem(probe, '1');
    storage?.getItem(probe);
    storage?.removeItem(probe);
  } catch (_) { storage = undefined; }
  try {
    const saved = JSON.parse(storage?.getItem(markerKey) || 'null');
    if (saved && typeof saved.userId === 'string' && Number.isFinite(saved.expiresAt) && saved.expiresAt > Date.now() && saved.expiresAt <= Date.now() + recoveryLifetime) marker = saved;
  } catch (_) { clearMarker(); }
  if (hasCallback) clearMarker();
  if (fragment.has('error') || fragment.has('error_code') || query.has('error') || query.has('error_code')) {
    removeCallbackFromUrl();
    requireNewLink();
    return;
  }
  if (!isRecoveryUrl && !marker) {
    if (hasCallback) removeCallbackFromUrl();
    requireNewLink('Open the latest password reset link sent to your owner email. If you do not have one, go back to sign in and select Forgot password.');
    return;
  }

  try {
    client = window.supabase.createClient(config.supabaseUrl, config.supabaseKey, {
      auth: {
        flowType: 'implicit',
        detectSessionInUrl: true,
        persistSession: Boolean(storage),
        autoRefreshToken: true,
        storage,
        storageKey
      },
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
    // Supabase invokes listeners under its auth lock. Keep this callback synchronous.
    client.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY' && isRecoveryUrl && !completed) {
        recoverySeen = true;
        setTimeout(() => { verifyRecovery(); }, 0);
      } else if (event === 'SIGNED_OUT' && !completed) requireNewLink();
    });
  } catch (_) {
    message('The secure password page could not start. Reload this page and try again.');
    retry.hidden = false;
    return;
  }

  document.querySelectorAll('[data-reset-toggle]').forEach((button) => {
    button.addEventListener('click', () => {
      const input = form.elements[button.dataset.resetToggle];
      const reveal = input.type === 'password';
      input.type = reveal ? 'text' : 'password';
      button.textContent = reveal ? 'Hide' : 'Show';
      button.setAttribute('aria-pressed', String(reveal));
    });
  });

  async function verifyRecovery() {
    if (!client || verifying || saving || completed || (!recoverySeen && !marker)) return;
    const version = recoveryVersion;
    verifying = true;
    fields.disabled = true;
    retry.hidden = true;
    message('Checking your reset link…');
    try {
      const { data, error } = await client.auth.getUser();
      if (version !== recoveryVersion) return;
      if (error) throw error;
      if (!isOwner(data?.user) || (marker && marker.userId !== data.user.id)) {
        requireNewLink('This link is not for the Riverstone owner account. Go back to sign in and request a new link.');
        return;
      }
      if (marker && marker.expiresAt <= Date.now()) { requireNewLink(); return; }
      marker = marker || { userId: data.user.id, expiresAt: Date.now() + recoveryLifetime };
      try { storage?.setItem(markerKey, JSON.stringify(marker)); } catch (_) { /* No secret is stored in the recovery marker. */ }
      readyUserId = data.user.id;
      fields.disabled = false;
      removeCallbackFromUrl();
      message('Choose a new password, then enter it again to confirm.');
      form.elements.password.focus();
    } catch (error) {
      if (version !== recoveryVersion) return;
      if (expiredSession(error)) requireNewLink();
      else {
        message('We could not check your reset link. Check your connection, then try again.');
        retry.hidden = false;
      }
    } finally { verifying = false; }
  }

  (async () => {
    try {
      // getSession does not expose errors encountered while consuming an implicit callback.
      const initialized = await client.auth.initialize();
      if (initialized.error) {
        const error = initialized.error;
        if (retryableSession(error)) {
          message('We could not open your reset link. Check your connection and try again.');
          retry.hidden = false;
        } else {
          removeCallbackFromUrl();
          requireNewLink();
        }
        return;
      }
      // Initialization consumes the URL before it is cleared. A normal stored session is not a recovery signal.
      const { data, error } = await client.auth.getSession();
      if (retryableSession(error)) {
        message('We could not check your reset session. Check your connection, then try again.');
        retry.hidden = false;
        return;
      }
      removeCallbackFromUrl();
      if (error || !data?.session) { requireNewLink(); return; }
      if (marker || recoverySeen) await verifyRecovery();
      else setTimeout(() => {
        if (!recoverySeen && !readyUserId && !completed) requireNewLink('This reset link could not be verified. Go back to sign in and request a new link.');
      }, 2000);
    } catch (_) {
      message('We could not open your reset link. Check your connection and try again.');
      retry.hidden = false;
    }
  })();
})();
