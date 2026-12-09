'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const OWNER = { id: 'owner-id', email: 'theriverstonefinishes@gmail.com' };
const CONFIG = {
  supabaseUrl: 'https://photos.example.test',
  supabaseKey: 'test-publishable-key',
  ownerEmail: OWNER.email,
};
const RESET_URL = 'https://22koki.github.io/Landscape_web/reset-password.html';
const RECOVERY_HASH = '#access_token=test-access-token&refresh_token=test-refresh-token&type=recovery';
const MARKER_KEY = 'riverstone-owner-recovery-state';

function node(initial = {}) {
  const listeners = new Map();
  const attributes = new Map();
  return Object.assign({
    hidden: false,
    disabled: false,
    textContent: '',
    value: '',
    type: 'password',
    dataset: {},
    classList: { toggle() {}, add() {}, remove() {} },
    addEventListener(name, callback) { listeners.set(name, callback); },
    async fire(name, event = {}) {
      let prevented = false;
      const payload = { currentTarget: this, preventDefault() { prevented = true; }, ...event };
      await listeners.get(name)?.(payload);
      return { prevented };
    },
    setAttribute(name, value) { attributes.set(name, value); },
    getAttribute(name) { return attributes.get(name); },
    removeAttribute(name) { attributes.delete(name); },
    setCustomValidity(text) { this.validationMessage = text; },
    reportValidity() { return !this.validationMessage; },
    focus() { this.focused = true; },
  }, initial);
}

// This models only the reset page's DOM and Auth boundary. It does not contact
// Supabase, deliver email, change an account, or execute a browser.
function boot(options = {}) {
  const source = readFileSync(join(__dirname, '../landscape/assets/password-reset.js'), 'utf8');
  const state = { updates: [], signouts: [], getUserCalls: 0, getSessionCalls: 0, logs: [], history: [], clientOptions: null, timers: new Set() };
  const password = node();
  const confirmation = node();
  const form = node({ elements: { password, confirmation } });
  form.reportValidity = () => !password.validationMessage && !confirmation.validationMessage;
  form.reset = () => { password.value = ''; confirmation.value = ''; };
  const fields = node({ disabled: true });
  const status = node();
  const save = node();
  const retry = node({ hidden: true });
  const heading = node();
  const intro = node();
  const login = node();
  const toggles = [node({ dataset: { resetToggle: 'password' } }), node({ dataset: { resetToggle: 'confirmation' } })];
  const nodes = {
    '[data-password-reset-form]': form,
    '[data-password-reset-fields]': fields,
    '[data-reset-message]': status,
    '[data-save-password]': save,
    '[data-retry-reset]': retry,
    '[data-reset-heading]': heading,
    '[data-reset-intro]': intro,
    '[data-return-login]': login,
  };
  const queryAll = (selector) => selector === '[data-reset-toggle]' ? toggles : [];
  form.querySelectorAll = queryAll;
  const store = new Map(Object.entries(options.storage || {}));
  const sessionStorage = {
    getItem(key) {
      if (options.throwStorage === 'get') throw new Error('Storage access denied');
      return store.get(key) ?? null;
    },
    setItem(key, value) {
      if (options.throwStorage === 'set') throw new Error('Storage quota exceeded');
      store.set(key, String(value));
    },
    removeItem(key) {
      if (options.throwStorage === 'remove') throw new Error('Storage access denied');
      store.delete(key);
    },
  };
  const location = new URL(RESET_URL + (options.hash || ''));
  location.reload = () => { state.reloaded = true; };
  const history = {
    replaceState(_data, _title, url) {
      state.history.push(String(url));
      const next = new URL(url, location.href);
      location.href = next.href;
    },
  };
  const callbacks = [];
  const auth = {
    async initialize() { return { error: options.initializeError || null }; },
    onAuthStateChange(callback) {
      callbacks.push(callback);
      return { data: { subscription: { unsubscribe() {} } } };
    },
    async getSession() {
      state.getSessionCalls += 1;
      if (options.recoveryEvent) callbacks.forEach((callback) => callback('PASSWORD_RECOVERY', options.session || { user: OWNER }));
      return { data: { session: options.session || null }, error: options.sessionError || null };
    },
    async getUser() {
      state.getUserCalls += 1;
      if (options.getUser) return options.getUser();
      return { data: { user: options.user === undefined ? OWNER : options.user }, error: options.userError || null };
    },
    async updateUser(values) {
      state.updates.push(values);
      if (options.update) return options.update(values);
      return { data: { user: OWNER }, error: options.updateError || null };
    },
    async signOut(values) {
      state.signouts.push(values);
      if (!options.signoutError) callbacks.forEach((callback) => callback('SIGNED_OUT', null));
      return { error: options.signoutError || null };
    },
  };
  const supabase = {
    createClient(_url, _key, clientOptions) {
      state.clientOptions = clientOptions;
      if (options.clientError) throw new Error('Client unavailable');
      return { auth };
    },
  };
  const window = {
    RIVERSTONE_IMAGE_MANAGER: options.noConfig ? undefined : CONFIG,
    supabase: options.noSdk ? undefined : supabase,
    location,
    history,
    sessionStorage,
    addEventListener() {},
  };
  const setTimer = (callback, ms = 0) => {
    const timer = setTimeout(() => { state.timers.delete(timer); callback(); }, ms);
    timer.unref();
    state.timers.add(timer);
    return timer;
  };
  const clearTimer = (timer) => { clearTimeout(timer); state.timers.delete(timer); };
  const context = {
    window, location, history, sessionStorage,
    document: { querySelector: (selector) => nodes[selector], querySelectorAll: queryAll, documentElement: { dataset: {} } },
    URL, URLSearchParams, AbortController,
    setTimeout: setTimer, clearTimeout: clearTimer,
    console: Object.fromEntries(['log', 'info', 'warn', 'error'].map((name) => [name, (...values) => state.logs.push(values.map(String).join(' '))])),
  };
  vm.runInNewContext(source, context);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 15));
  const cleanup = () => { state.timers.forEach(clearTimeout); state.timers.clear(); };
  return { state, form, fields, status, password, confirmation, save, retry, heading, intro, login, store, location, callbacks, settle, cleanup };
}

function recoveryOptions(extra = {}) {
  return { hash: RECOVERY_HASH, session: { user: OWNER }, recoveryEvent: true, ...extra };
}

test('a malformed callback requires a fresh link even when the SDK assigns status 500', async (t) => {
  const page = boot(recoveryOptions({ initializeError: { name: 'AuthImplicitGrantRedirectError', status: 500 } }));
  t.after(page.cleanup);
  await page.settle();
  assert.equal(page.fields.disabled, true);
  assert.equal(page.retry.hidden, true);
  assert.equal(page.location.hash, '');
  assert.match(page.status.textContent, /request a new link/i);
  assert.equal(page.state.updates.length, 0);
});

test('a temporary stored-session refresh failure preserves recovery for a retry', async (t) => {
  const saved = { userId: OWNER.id, expiresAt: Date.now() + 60000 };
  const page = boot({ storage: { [MARKER_KEY]: JSON.stringify(saved) }, sessionError: { name: 'AuthRetryableFetchError', status: 0 } });
  t.after(page.cleanup);
  await page.settle();
  assert.equal(page.fields.disabled, true);
  assert.equal(page.retry.hidden, false);
  assert.equal(page.store.has(MARKER_KEY), true);
  assert.match(page.status.textContent, /connection.*try again/i);
  await page.retry.fire('click');
  await page.settle();
  assert.equal(page.fields.disabled, false);
  assert.equal(page.state.updates.length, 0);
});

test('missing dependencies and client failure leave reset fields disabled and block form navigation', async (t) => {
  for (const options of [{ noConfig: true }, { noSdk: true }, { clientError: true }]) {
    const page = boot(recoveryOptions(options));
    t.after(page.cleanup);
    await page.settle();
    assert.equal(page.fields.disabled, true);
    assert.equal(page.retry.hidden, false);
    assert.match(page.status.textContent, /could not (load|start)/i);
    const result = await page.form.fire('submit');
    assert.equal(result.prevented, true);
    assert.equal(page.state.updates.length, 0);
  }
});

test('an ordinary cached session cannot authorize a password reset', async (t) => {
  const page = boot({ session: { user: OWNER } });
  t.after(page.cleanup);
  await page.settle();
  assert.equal(page.fields.disabled, true);
  assert.equal(page.state.getUserCalls, 0);
  assert.equal(page.state.clientOptions, null);
  assert.match(page.status.textContent, /latest password reset link/i);
  page.password.value = page.confirmation.value = 'Different-password-123';
  await page.form.fire('submit');
  assert.equal(page.state.updates.length, 0);
});

test('expired and incomplete recovery URLs stay disabled and remove callback data from the URL', async (t) => {
  for (const hash of ['#error=access_denied&error_code=otp_expired&error_description=expired', '#type=recovery&access_token=incomplete']) {
    const page = boot({ hash, session: { user: OWNER } });
    t.after(page.cleanup);
    await page.settle();
    assert.equal(page.fields.disabled, true);
    assert.equal(page.location.hash, '');
    assert.equal(page.state.updates.length, 0);
    assert.equal(page.store.has(MARKER_KEY), false);
  }
});

test('a recovery event verifies the owner with the server before enabling the form', async (t) => {
  const page = boot(recoveryOptions());
  t.after(page.cleanup);
  await page.settle();
  assert.equal(page.fields.disabled, false);
  assert.ok(page.state.getUserCalls >= 1);
  assert.equal(page.location.hash, '');
  assert.equal(page.state.updates.length, 0, 'Loading a valid link must not change the password');
  const marker = JSON.parse(page.store.get(MARKER_KEY));
  assert.equal(marker.userId, OWNER.id);
  assert.ok(marker.expiresAt > Date.now());
  assert.equal(page.state.clientOptions.auth.storageKey, 'riverstone-owner-password-recovery');
  assert.equal(page.state.clientOptions.auth.storage.getItem(MARKER_KEY), page.store.get(MARKER_KEY));
});

test('a recovery link for a different account is rejected', async (t) => {
  const page = boot(recoveryOptions({ user: { id: 'another-user', email: 'someone@example.test' } }));
  t.after(page.cleanup);
  await page.settle();
  assert.equal(page.fields.disabled, true);
  assert.match(page.status.textContent, /not for the Riverstone owner/i);
  assert.equal(page.store.has(MARKER_KEY), false);
  assert.equal(page.state.updates.length, 0);
});

test('only an unexpired same-tab recovery marker matching the verified account allows a reload', async (t) => {
  const cases = [
    { marker: { userId: OWNER.id, expiresAt: Date.now() + 60000 }, enabled: true },
    { marker: { userId: OWNER.id, expiresAt: Date.now() - 1000 }, enabled: false },
    { marker: { userId: 'another-user', expiresAt: Date.now() + 60000 }, enabled: false },
  ];
  for (const { marker, enabled } of cases) {
    const page = boot({ session: { user: OWNER }, storage: { [MARKER_KEY]: JSON.stringify(marker) } });
    t.after(page.cleanup);
    await page.settle();
    assert.equal(page.fields.disabled, !enabled);
    assert.equal(page.state.updates.length, 0);
  }
});

test('short passwords and mismatched confirmation cannot update the account', async (t) => {
  const page = boot(recoveryOptions());
  t.after(page.cleanup);
  await page.settle();
  page.password.value = page.confirmation.value = 'short';
  assert.equal((await page.form.fire('submit')).prevented, true);
  assert.match(page.status.textContent, /at least 8/i);
  page.password.value = 'Different-password-123';
  page.confirmation.value = 'Does-not-match-456';
  await page.form.fire('submit');
  assert.match(page.status.textContent, /do not match/i);
  assert.equal(page.state.updates.length, 0);
  assert.equal(page.fields.disabled, false);
});

test('manual submission rechecks identity, updates once, clears secrets and signs out locally', async (t) => {
  const page = boot(recoveryOptions());
  t.after(page.cleanup);
  await page.settle();
  const initialChecks = page.state.getUserCalls;
  const newPassword = 'Different-password-123';
  page.password.value = page.confirmation.value = newPassword;
  assert.equal(page.state.updates.length, 0);
  await page.form.fire('submit');
  assert.equal(page.state.getUserCalls, initialChecks + 1);
  assert.equal(page.state.updates.length, 1);
  assert.equal(page.state.updates[0].password, newPassword);
  assert.equal(page.state.signouts.length, 1);
  assert.equal(page.state.signouts[0].scope, 'local');
  assert.equal(page.fields.disabled, true);
  assert.equal(page.form.hidden, true);
  assert.equal(page.password.value, '');
  assert.equal(page.confirmation.value, '');
  assert.equal(page.store.has(MARKER_KEY), false);
  assert.match(page.heading.textContent, /password updated/i);
  assert.ok(page.state.logs.every((line) => !line.includes(newPassword)));
  await page.form.fire('submit');
  assert.equal(page.state.updates.length, 1);
});

test('a password policy rejection allows correction without claiming success or logging the password', async (t) => {
  const page = boot(recoveryOptions({ updateError: { code: 'weak_password', message: 'Rejected' } }));
  t.after(page.cleanup);
  await page.settle();
  const newPassword = 'Weak-password-123';
  page.password.value = page.confirmation.value = newPassword;
  await page.form.fire('submit');
  assert.equal(page.state.updates.length, 1);
  assert.equal(page.fields.disabled, false);
  assert.equal(page.form.hidden, false);
  assert.equal(page.state.signouts.length, 0);
  assert.match(page.status.textContent, /stronger password/i);
  assert.ok(page.state.logs.every((line) => !line.includes(newPassword)));
});

test('server-expired recovery sessions cannot enable password changes', async (t) => {
  const page = boot(recoveryOptions({ userError: { code: 'session_expired', status: 401 }, user: null }));
  t.after(page.cleanup);
  await page.settle();
  assert.equal(page.fields.disabled, true);
  assert.equal(page.store.has(MARKER_KEY), false);
  assert.match(page.status.textContent, /expired|already been used/i);
  assert.equal(page.state.updates.length, 0);
});

test('a temporary verification failure keeps the form locked and offers retry', async (t) => {
  const page = boot(recoveryOptions({ userError: { message: 'Network unavailable' }, user: null }));
  t.after(page.cleanup);
  await page.settle();
  assert.equal(page.fields.disabled, true);
  assert.equal(page.retry.hidden, false);
  assert.match(page.status.textContent, /could not check/i);
  assert.equal(page.state.updates.length, 0);
});

test('a retryable initialization failure preserves the reset callback and allows a reload', async (t) => {
  const page = boot(recoveryOptions({ initializeError: { name: 'AuthRetryableFetchError', message: 'Network unavailable', status: 503 } }));
  t.after(page.cleanup);
  await page.settle();
  assert.equal(page.fields.disabled, true);
  assert.equal(page.location.hash, RECOVERY_HASH);
  assert.equal(page.state.getSessionCalls, 0);
  assert.equal(page.state.history.length, 0);
  assert.equal(page.retry.hidden, false);
  assert.match(page.status.textContent, /could not open.*reset link/i);
  await page.retry.fire('click');
  assert.equal(page.state.reloaded, true);
  assert.equal(page.state.updates.length, 0);
});

test('denied browser storage uses an in-memory recovery session without blocking a valid reset', async (t) => {
  for (const operation of ['get', 'set', 'remove']) {
    const page = boot(recoveryOptions({ throwStorage: operation }));
    t.after(page.cleanup);
    await page.settle();
    assert.equal(page.state.clientOptions.auth.persistSession, false);
    assert.equal(page.state.clientOptions.auth.storage, undefined);
    assert.equal(page.fields.disabled, false);
    assert.equal(page.store.has(MARKER_KEY), false);
    page.password.value = page.confirmation.value = 'Storage-fallback-password-123';
    await page.form.fire('submit');
    assert.equal(page.state.updates.length, 1);
    assert.equal(page.form.hidden, true);
  }
});

test('signing out during owner verification cannot re-enable the reset form when that request finishes', async (t) => {
  let resolveUser;
  const pendingUser = new Promise((resolve) => { resolveUser = resolve; });
  const page = boot(recoveryOptions({ getUser: () => pendingUser }));
  t.after(page.cleanup);
  await page.settle();
  assert.ok(page.state.getUserCalls >= 1);
  assert.equal(page.fields.disabled, true);
  page.callbacks.forEach((callback) => callback('SIGNED_OUT', null));
  resolveUser({ data: { user: OWNER }, error: null });
  await page.settle();
  assert.equal(page.fields.disabled, true);
  assert.equal(page.store.has(MARKER_KEY), false);
  assert.match(page.status.textContent, /expired|already been used/i);
  page.password.value = page.confirmation.value = 'Should-not-be-saved-123';
  await page.form.fire('submit');
  assert.equal(page.state.updates.length, 0);
});
