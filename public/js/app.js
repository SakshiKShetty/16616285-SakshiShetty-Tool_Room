const root = document.querySelector('#app');

const PERMISSION_LABELS = Object.freeze({
  'window.operate': 'Run the tool crib window (issue, return, reserve, explain, undo)',
  'calibration.send': 'Send a gauge for calibration',
  'calibration.record': 'Record calibration PASS/FAIL results',
  'view.operations': 'View inventory, reservations, reconciliation and quality views',
});

let currentUser = null;

async function api(path, options = {}) {
  const headers = { ...(options.headers ?? {}) };
  const hasBody = options.body !== undefined;
  if (hasBody) headers['Content-Type'] = 'application/json';

  let response;
  try {
    response = await fetch(path, {
      method: options.method ?? 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers,
      body: hasBody ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    return { response: null, data: null, networkError: true };
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { response, data, networkError: false };
}

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderLoading() {
  root.replaceChildren(make('p', 'loading', 'Loading tool room…'));
}

function renderLogin(message = '') {
  currentUser = null;

  const card = make('section', 'card');
  card.setAttribute('aria-labelledby', 'login-title');
  card.append(make('p', 'eyebrow', 'Unit-2 tool crib'));
  const title = make('h1', '', 'Staff sign in');
  title.id = 'login-title';
  card.append(title);
  card.append(make('p', 'subtitle', 'Use your staff username and PIN.'));

  const form = document.createElement('form');
  form.id = 'login-form';
  form.noValidate = false;

  const usernameField = make('label', 'field');
  usernameField.htmlFor = 'username';
  usernameField.append(make('span', '', 'Username'));
  const usernameInput = document.createElement('input');
  usernameInput.id = 'username';
  usernameInput.name = 'username';
  usernameInput.type = 'text';
  usernameInput.autocomplete = 'username';
  usernameInput.autocapitalize = 'none';
  usernameInput.spellcheck = false;
  usernameInput.maxLength = 64;
  usernameInput.required = true;
  usernameField.append(usernameInput);
  form.append(usernameField);

  const pinField = make('label', 'field');
  pinField.htmlFor = 'pin';
  pinField.append(make('span', '', 'PIN'));
  const pinInput = document.createElement('input');
  pinInput.id = 'pin';
  pinInput.name = 'pin';
  pinInput.type = 'password';
  pinInput.inputMode = 'numeric';
  pinInput.autocomplete = 'current-password';
  pinInput.maxLength = 32;
  pinInput.required = true;
  pinField.append(pinInput);
  form.append(pinField);

  const error = make('p', 'error', message);
  error.id = 'login-error';
  error.setAttribute('role', 'alert');
  form.append(error);

  const submit = make('button', 'button-wide', 'Sign in');
  submit.type = 'submit';
  form.append(submit);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.textContent = '';

    const username = usernameInput.value.trim();
    const pin = pinInput.value;
    if (!username || !pin) {
      error.textContent = 'Enter your username and PIN.';
      (username ? pinInput : usernameInput).focus();
      return;
    }

    submit.disabled = true;
    usernameInput.disabled = true;
    pinInput.disabled = true;

    const { response, data, networkError } = await api('/api/auth/login', {
      method: 'POST',
      body: { username, pin },
    });

    submit.disabled = false;
    usernameInput.disabled = false;
    pinInput.disabled = false;

    if (networkError) {
      error.textContent = 'Cannot reach the tool room server. Try again.';
      return;
    }
    if (response.ok && data?.user) {
      pinInput.value = '';
      currentUser = data.user;
      renderHome(data.user);
      return;
    }
    if (response.status === 401) {
      error.textContent = 'Invalid username or PIN.';
      pinInput.value = '';
      pinInput.focus();
      return;
    }
    error.textContent = data?.message ?? 'Sign in failed. Try again.';
  });

  card.append(form);
  root.replaceChildren(card);
  usernameInput.focus();
}

function renderHome(user) {
  const card = make('section', 'card');
  card.setAttribute('aria-labelledby', 'staff-title');
  card.append(make('p', 'eyebrow', 'Signed in'));
  const name = make('h1', '', user.displayName);
  name.id = 'staff-title';
  card.append(name);
  card.append(make('p', 'subtitle', `Username: ${user.username}`));

  const roleLine = make('p', 'staff-line');
  roleLine.append(document.createTextNode('Role: '));
  const roleBadge = make('span', 'role-badge', user.role);
  roleBadge.id = 'staff-role';
  roleLine.append(roleBadge);
  card.append(roleLine);

  card.append(make('h2', '', 'Server-approved access'));
  const list = make('ul', 'permission-list');
  list.id = 'permission-list';
  for (const permission of user.permissions ?? []) {
    list.append(make('li', '', PERMISSION_LABELS[permission] ?? permission));
  }
  card.append(list);

  card.append(
    make(
      'p',
      'note',
      'Operational features are not implemented yet. Sign out to switch staff accounts.',
    ),
  );

  const logout = make('button', 'button-secondary button-wide', 'Log out');
  logout.id = 'logout-button';
  logout.type = 'button';
  logout.addEventListener('click', async () => {
    logout.disabled = true;
    logout.textContent = 'Logging out…';
    const { response, networkError } = await api('/api/auth/logout', { method: 'POST' });
    if (networkError || !response?.ok) {
      logout.disabled = false;
      logout.textContent = 'Log out';
      const error = make('p', 'error', 'Could not log out. Check the server and try again.');
      error.setAttribute('role', 'alert');
      card.append(error);
      return;
    }
    renderLogin();
  });
  card.append(logout);

  root.replaceChildren(card);
  logout.focus();
}

async function loadSession() {
  renderLoading();
  const { response, data, networkError } = await api('/api/auth/me');

  if (networkError) {
    renderLogin('Cannot reach the tool room server. Reload to try again.');
    return;
  }
  if (response.status === 401) {
    renderLogin();
    return;
  }
  if (response.ok && data?.user) {
    currentUser = data.user;
    renderHome(data.user);
    return;
  }
  renderLogin('Could not load your session. Reload to try again.');
}

loadSession();
