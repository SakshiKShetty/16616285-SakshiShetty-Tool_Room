const root = document.querySelector('#app');

const PERMISSION_LABELS = Object.freeze({
  'window.operate': 'Run the tool crib window (issue, return, reserve, explain, undo)',
  'calibration.send': 'Send a gauge for calibration',
  'calibration.record': 'Record calibration PASS/FAIL results',
  'view.operations': 'View inventory, reservations, reconciliation and quality views',
});

const GAUGE_STATUS_LABELS = Object.freeze({
  IN_TOOL_ROOM: 'In tool room',
  ISSUED: 'Issued',
  OUT_FOR_CALIBRATION: 'Out for calibration',
  QUARANTINED: 'Quarantined',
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

function formatIst(iso, { short = false } = {}) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    const options = short
      ? { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }
      : {
          timeZone: 'Asia/Kolkata',
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        };
    return `${new Intl.DateTimeFormat('en-IN', options).format(date)} IST`;
  } catch {
    return iso;
  }
}

function renderLoading() {
  root.classList.remove('wide');
  root.replaceChildren(make('p', 'loading', 'Loading tool room…'));
}

function renderLogin(message = '') {
  currentUser = null;
  root.classList.remove('wide');

  const card = make('section', 'card');
  card.setAttribute('aria-labelledby', 'login-title');
  card.append(make('p', 'eyebrow', 'Unit-2 tool crib'));
  const title = make('h1', '', 'Staff sign in');
  title.id = 'login-title';
  card.append(title);
  card.append(make('p', 'subtitle', 'Use your staff username and PIN.'));

  const form = document.createElement('form');
  form.id = 'login-form';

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

function buildWindowPanel() {
  const panel = make('section', 'window-panel');
  panel.setAttribute('aria-labelledby', 'window-title');
  const title = make('h2', '', 'Gauge issue & return');
  title.id = 'window-title';
  panel.append(title);
  panel.append(
    make(
      'p',
      'panel-hint',
      'Select an operator by badge or name, then scan or type a gauge code or serial. Expired gauges and inactive operators are blocked; due-today gauges are issued with a warning.',
    ),
  );

  const grid = make('div', 'window-grid');

  // --- Issue card ---------------------------------------------------------
  const issueCard = make('div', 'panel-card');
  issueCard.append(make('h3', '', 'Issue gauge'));

  const operatorField = make('label', 'field');
  operatorField.htmlFor = 'operator-input';
  operatorField.append(make('span', '', 'Operator badge or name'));
  const operatorInput = document.createElement('input');
  operatorInput.id = 'operator-input';
  operatorInput.name = 'operator';
  operatorInput.type = 'text';
  operatorInput.placeholder = 'e.g. B-0101 or Ravi';
  operatorInput.autocomplete = 'off';
  operatorInput.maxLength = 64;
  operatorField.append(operatorInput);
  issueCard.append(operatorField);

  const findRow = make('div', 'inline-actions');
  const findButton = make('button', 'button-secondary', 'Find operator');
  findButton.id = 'operator-lookup';
  findButton.type = 'button';
  findRow.append(findButton);
  issueCard.append(findRow);

  const operatorResults = make('div', 'result-list');
  operatorResults.id = 'operator-results';
  operatorResults.setAttribute('aria-live', 'polite');
  issueCard.append(operatorResults);

  const selectedOperatorLine = make('p', 'selected-chip');
  selectedOperatorLine.id = 'selected-operator';
  selectedOperatorLine.hidden = true;
  issueCard.append(selectedOperatorLine);

  const gaugeField = make('label', 'field');
  gaugeField.htmlFor = 'gauge-code';
  gaugeField.append(make('span', '', 'Gauge code or serial'));
  const gaugeInput = document.createElement('input');
  gaugeInput.id = 'gauge-code';
  gaugeInput.name = 'gauge-code';
  gaugeInput.type = 'text';
  gaugeInput.placeholder = 'e.g. G-005 or HG0150';
  gaugeInput.autocomplete = 'off';
  gaugeInput.maxLength = 64;
  gaugeField.append(gaugeInput);
  issueCard.append(gaugeField);

  const jobField = make('label', 'field');
  jobField.htmlFor = 'job-code';
  jobField.append(make('span', '', 'Job (optional)'));
  const jobInput = document.createElement('input');
  jobInput.id = 'job-code';
  jobInput.name = 'job-code';
  jobInput.type = 'text';
  jobInput.placeholder = 'e.g. J-5501 — leave blank if none';
  jobInput.autocomplete = 'off';
  jobInput.maxLength = 64;
  jobField.append(jobInput);
  issueCard.append(jobField);
  issueCard.append(make('p', 'hint', 'A reservation uses its own job automatically.'));

  const issueButton = make('button', 'button-wide', 'Issue gauge');
  issueButton.id = 'issue-button';
  issueButton.type = 'button';
  issueCard.append(issueButton);

  // --- Return card --------------------------------------------------------
  const returnCard = make('div', 'panel-card');
  returnCard.append(make('h3', '', 'Return gauge'));

  const returnCodeField = make('label', 'field');
  returnCodeField.htmlFor = 'return-code';
  returnCodeField.append(make('span', '', 'Gauge code or serial'));
  const returnCodeInput = document.createElement('input');
  returnCodeInput.id = 'return-code';
  returnCodeInput.name = 'return-code';
  returnCodeInput.type = 'text';
  returnCodeInput.placeholder = 'e.g. G-004 or BG0077';
  returnCodeInput.autocomplete = 'off';
  returnCodeInput.maxLength = 64;
  returnCodeField.append(returnCodeInput);
  returnCard.append(returnCodeField);

  const conditionField = make('label', 'field');
  conditionField.htmlFor = 'return-condition';
  conditionField.append(make('span', '', 'Condition'));
  const conditionSelect = document.createElement('select');
  conditionSelect.id = 'return-condition';
  conditionSelect.name = 'return-condition';
  for (const [value, label] of [
    ['INTACT', 'Intact — back in tool room'],
    ['DAMAGED', 'Damaged — quarantine'],
  ]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    conditionSelect.append(option);
  }
  conditionField.append(conditionSelect);
  returnCard.append(conditionField);

  const notesField = make('label', 'field');
  notesField.htmlFor = 'return-notes';
  notesField.append(make('span', '', 'Note (optional)'));
  const notesInput = document.createElement('input');
  notesInput.id = 'return-notes';
  notesInput.name = 'return-notes';
  notesInput.type = 'text';
  notesInput.placeholder = 'Optional condition note';
  notesInput.autocomplete = 'off';
  notesInput.maxLength = 500;
  notesField.append(notesInput);
  returnCard.append(notesField);
  returnCard.append(
    make('p', 'hint', 'Returns are accepted even if the gauge is expired or the borrower is inactive.'),
  );

  const returnButton = make('button', 'button-wide', 'Return gauge');
  returnButton.id = 'return-button';
  returnButton.type = 'button';
  returnCard.append(returnButton);

  grid.append(issueCard, returnCard);
  panel.append(grid);

  // --- Message area -------------------------------------------------------
  const message = make('div', 'window-message');
  message.id = 'window-message';
  message.hidden = true;
  message.setAttribute('role', 'status');
  message.setAttribute('aria-live', 'polite');
  panel.append(message);

  // --- Gauge register -----------------------------------------------------
  panel.append(make('h3', 'register-title', 'Gauge register'));
  const tableWrap = make('div', 'table-wrap');
  const table = make('table', 'gauge-table');
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const heading of ['Gauge', 'Description', 'Calibration', 'Status', 'Custody / hold']) {
    const th = make('th', '', heading);
    th.scope = 'col';
    headRow.append(th);
  }
  thead.append(headRow);
  const tbody = document.createElement('tbody');
  tbody.id = 'gauge-rows';
  table.append(thead, tbody);
  tableWrap.append(table);
  panel.append(tableWrap);

  // --- Local state --------------------------------------------------------
  let selectedOperator = null;

  function setBusy(button, busy, busyLabel, idleLabel) {
    button.disabled = busy;
    button.textContent = busy ? busyLabel : idleLabel;
  }

  function showMessage(kind, title, warnings = []) {
    message.hidden = false;
    message.className = `window-message ${kind}`;
    message.replaceChildren(make('p', 'message-title', title));
    for (const warning of warnings) {
      message.append(make('p', 'message-warning', warning));
    }
  }

  function clearMessage() {
    message.hidden = true;
    message.replaceChildren();
    message.className = 'window-message';
  }

  function selectOperator(operator) {
    selectedOperator = operator;
    operatorInput.value = operator.badgeId;
    operatorResults.replaceChildren();
    selectedOperatorLine.hidden = false;
    selectedOperatorLine.classList.toggle('inactive', !operator.active);
    selectedOperatorLine.textContent = operator.active
      ? `Selected: ${operator.name} (${operator.badgeId}) — active`
      : `Selected: ${operator.name} (${operator.badgeId}) — INACTIVE since ${operator.exitDate}`;
  }

  function clearSelectedOperator() {
    selectedOperator = null;
    selectedOperatorLine.hidden = true;
    selectedOperatorLine.textContent = '';
  }

  async function findOperators() {
    const query = operatorInput.value.trim();
    if (!query) {
      showMessage('error', 'Enter an operator badge or name first.');
      operatorInput.focus();
      return;
    }

    operatorResults.replaceChildren(make('p', 'muted', 'Looking up operator…'));
    const { response, data, networkError } = await api(
      `/api/operators?query=${encodeURIComponent(query)}`,
    );

    if (response?.status === 401) {
      renderLogin('Your session expired. Sign in again.');
      return;
    }
    if (networkError || !response?.ok) {
      operatorResults.replaceChildren();
      showMessage(
        'error',
        networkError ? 'Cannot reach the tool room server.' : data?.message ?? 'Operator lookup failed.',
      );
      return;
    }

    const operators = data?.operators ?? [];
    if (operators.length === 0) {
      operatorResults.replaceChildren();
      showMessage('error', `No operator matches "${query}".`);
      return;
    }
    if (operators.length === 1) {
      selectOperator(operators[0]);
      clearMessage();
      return;
    }

    operatorResults.replaceChildren();
    for (const operator of operators) {
      const button = make(
        'button',
        'result-button',
        operator.active
          ? `${operator.name} — ${operator.badgeId}`
          : `${operator.name} — ${operator.badgeId} (inactive since ${operator.exitDate})`,
      );
      button.type = 'button';
      button.addEventListener('click', () => {
        selectOperator(operator);
        clearMessage();
      });
      operatorResults.append(button);
    }
  }

  function gaugeRowCells(gauge) {
    const calibrationClass =
      gauge.calibration.state === 'EXPIRED'
        ? 'cal-expired'
        : gauge.calibration.state === 'DUE_TODAY'
          ? 'cal-due-today'
          : gauge.calibration.state === 'DUE_SOON'
            ? 'cal-due-soon'
            : '';

    let custody = '—';
    if (gauge.openLoan) {
      const holder = gauge.openLoan.operator;
      custody = `${holder.name} (${holder.badgeId})`;
      if (gauge.openLoan.jobId) custody += ` · ${gauge.openLoan.jobId}`;
      if (gauge.openLoan.overdueCalibrationWhileOut) {
        custody += ' · calibration overdue while out';
      }
    } else if (gauge.activeReservation) {
      const reservation = gauge.activeReservation;
      custody = `Held for ${reservation.forOperator.name} (${reservation.forOperator.badgeId}) · ${formatIst(reservation.startsAt, { short: true })}–${formatIst(reservation.endsAt, { short: true })} · ${reservation.job.id}`;
    }

    const codeCell = make('td');
    codeCell.append(make('strong', 'mono', gauge.id));
    const serial = make('span', 'cell-sub', gauge.serial);
    codeCell.append(serial);

    const calCell = make('td');
    const calLabel = make('span', `cal-label ${calibrationClass}`.trim(), gauge.calibration.label);
    calCell.append(calLabel);
    calCell.append(make('span', 'cell-sub', gauge.calibratedUntil));

    const statusCell = make('td');
    statusCell.append(
      make('span', `status-pill status-${gauge.status.toLowerCase()}`, GAUGE_STATUS_LABELS[gauge.status] ?? gauge.status),
    );

    return [
      codeCell,
      make('td', '', gauge.description),
      calCell,
      statusCell,
      make('td', '', custody),
    ];
  }

  async function refreshGaugeRegister() {
    tbody.replaceChildren();
    const loadingRow = document.createElement('tr');
    const loadingCell = make('td', 'table-empty', 'Loading gauges…');
    loadingCell.colSpan = 5;
    loadingRow.append(loadingCell);
    tbody.append(loadingRow);

    const { response, data, networkError } = await api('/api/gauges');
    if (response?.status === 401) {
      renderLogin('Your session expired. Sign in again.');
      return;
    }
    if (networkError || !response?.ok) {
      tbody.replaceChildren();
      const row = document.createElement('tr');
      const cell = make(
        'td',
        'table-empty',
        networkError ? 'Cannot reach the tool room server.' : data?.message ?? 'Could not load gauges.',
      );
      cell.colSpan = 5;
      row.append(cell);
      tbody.append(row);
      return;
    }

    const gauges = data?.gauges ?? [];
    tbody.replaceChildren();
    if (gauges.length === 0) {
      const row = document.createElement('tr');
      const cell = make('td', 'table-empty', 'No gauges in the register.');
      cell.colSpan = 5;
      row.append(cell);
      tbody.append(row);
      return;
    }
    for (const gauge of gauges) {
      const row = document.createElement('tr');
      row.dataset.gaugeId = gauge.id;
      row.append(...gaugeRowCells(gauge));
      tbody.append(row);
    }
  }

  async function issueGaugeFromForm() {
    const operator = selectedOperator ? selectedOperator.badgeId : operatorInput.value.trim();
    const code = gaugeInput.value.trim();
    const job = jobInput.value.trim() || null;

    if (!operator) {
      showMessage('error', 'Select an operator by badge or name first.');
      operatorInput.focus();
      return;
    }
    if (!code) {
      showMessage('error', 'Enter or scan a gauge code or serial.');
      gaugeInput.focus();
      return;
    }

    setBusy(issueButton, true, 'Issuing…', 'Issue gauge');
    const { response, data, networkError } = await api('/api/gauges/issue', {
      method: 'POST',
      body: { operator, code, job },
    });
    setBusy(issueButton, false, 'Issuing…', 'Issue gauge');

    if (response?.status === 401) {
      renderLogin('Your session expired. Sign in again.');
      return;
    }
    if (networkError) {
      showMessage('error', 'Cannot reach the tool room server. Try again.');
      return;
    }
    if (!response.ok) {
      showMessage('error', data?.message ?? 'Gauge could not be issued.');
      gaugeInput.focus();
      gaugeInput.select();
      await refreshGaugeRegister();
      return;
    }

    const warnings = (data.warnings ?? []).map((warning) => warning.message);
    const jobText = data.job ? ` on ${data.job.id}` : '';
    showMessage(
      warnings.length ? 'warning' : 'success',
      `Issued ${data.gauge.id} (${data.gauge.serial}) to ${data.loan.operator.name} (${data.loan.operator.badgeId})${jobText}.`,
      warnings,
    );
    gaugeInput.value = '';
    jobInput.value = '';
    await refreshGaugeRegister();
    gaugeInput.focus();
  }

  async function returnGaugeFromForm() {
    const code = returnCodeInput.value.trim();
    const condition = conditionSelect.value;
    const notes = notesInput.value.trim() || null;

    if (!code) {
      showMessage('error', 'Enter or scan the gauge code or serial being returned.');
      returnCodeInput.focus();
      return;
    }

    setBusy(returnButton, true, 'Returning…', 'Return gauge');
    const { response, data, networkError } = await api('/api/gauges/return', {
      method: 'POST',
      body: { code, condition, notes },
    });
    setBusy(returnButton, false, 'Returning…', 'Return gauge');

    if (response?.status === 401) {
      renderLogin('Your session expired. Sign in again.');
      return;
    }
    if (networkError) {
      showMessage('error', 'Cannot reach the tool room server. Try again.');
      return;
    }
    if (!response.ok) {
      showMessage('error', data?.message ?? 'Gauge could not be returned.');
      returnCodeInput.focus();
      returnCodeInput.select();
      await refreshGaugeRegister();
      return;
    }

    const warnings = (data.warnings ?? []).map((warning) => warning.message);
    const outcome = data.gauge.status === 'QUARANTINED' ? 'quarantined' : 'back in the tool room';
    showMessage(
      warnings.length ? 'warning' : 'success',
      `Returned ${data.gauge.id} (${data.gauge.serial}) — ${outcome}.`,
      warnings,
    );
    returnCodeInput.value = '';
    notesInput.value = '';
    conditionSelect.value = 'INTACT';
    await refreshGaugeRegister();
    returnCodeInput.focus();
  }

  // --- Events -------------------------------------------------------------
  operatorInput.addEventListener('input', () => {
    if (selectedOperator !== null) clearSelectedOperator();
  });
  operatorInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      findOperators();
    }
  });
  findButton.addEventListener('click', findOperators);
  gaugeInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      issueGaugeFromForm();
    }
  });
  jobInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      issueGaugeFromForm();
    }
  });
  issueButton.addEventListener('click', issueGaugeFromForm);
  returnCodeInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      returnGaugeFromForm();
    }
  });
  notesInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      returnGaugeFromForm();
    }
  });
  returnButton.addEventListener('click', returnGaugeFromForm);

  refreshGaugeRegister();
  return panel;
}

function renderHome(user) {
  const canOperate = (user.permissions ?? []).includes('window.operate');
  root.classList.toggle('wide', canOperate);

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
      canOperate
        ? 'Gauge issue and return are available below. Cutting tools and other operational features are not implemented yet.'
        : 'Your role can view data but cannot issue or return gauges. Access is enforced on the server.',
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

  const nodes = [card];
  let windowPanel = null;
  if (canOperate) {
    windowPanel = buildWindowPanel();
    nodes.push(windowPanel);
  }
  root.replaceChildren(...nodes);

  if (windowPanel) {
    const input = windowPanel.querySelector('#operator-input');
    if (input) input.focus();
  } else {
    logout.focus();
  }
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
