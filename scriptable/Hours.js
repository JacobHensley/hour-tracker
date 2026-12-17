// Hours: a one-button Home Screen widget for Scriptable.
//
// Tapping the button logs a set number of minutes. Tapping again before those
// minutes are up logs nothing. Run the script inside Scriptable for its menu.
//
// Presses are saved on this phone first. Once connected from the Hours app
// (Settings > Connect) they also sync to it.

const API_KEY = 'AIzaSyDs-H4grv6Ti6UKTL0JHG_8FvP08vV-9bg';
const PROJECT_ID = 'hour-tracker-ce485';
const APP_URL = 'https://jacobhensley.github.io/hour-tracker/';

const DEFAULT_INTERVAL = 30;
const MAX_INTERVAL = 720;
const TIMEOUT_SECONDS = 5;
const RESYNC_MS = 10000;
const DAY_MS = 24 * 60 * 60 * 1000;

const REFRESH_TOKEN_KEY = 'hours-refresh-token';
const SESSION_KEY = 'hours-session';

const files = FileManager.local();
const statePath = files.joinPath(files.documentsDirectory(), 'hours-widget.json');

// ---------- Saved state ----------

// entries: [{ id, startedAt, minutes, source, sentAt }], sentAt 0 until synced

function loadState() {
  const empty = { intervalMinutes: DEFAULT_INTERVAL, entries: [], problem: '', syncedAt: 0 };
  if (!files.fileExists(statePath)) return empty;
  return { ...empty, ...JSON.parse(files.readString(statePath)) };
}

// Always reads fresh and never waits in between, so two overlapping runs
// cannot overwrite each other's changes.
function updateState(change) {
  const state = loadState();
  change(state);
  files.writeString(statePath, JSON.stringify(state));
}

// ---------- Hours ----------

// When the current press stops covering you, or 0 if a press would log now.
// src/hours.js in the app has the same rule; change both.
function lockedUntil(entries, now) {
  const ends = entries
    .filter((entry) => entry.source === 'button')
    .map((entry) => entry.startedAt + entry.minutes * 60000);
  const latest = Math.max(0, ...ends);
  return latest > now ? latest : 0;
}

function startOfDay(time) {
  return new Date(time).setHours(0, 0, 0, 0);
}

function startOfWeek(time) {
  const date = new Date(startOfDay(time));
  return date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
}

function minutesSince(entries, start) {
  return entries
    .filter((entry) => entry.startedAt >= start)
    .reduce((sum, entry) => sum + entry.minutes, 0);
}

function formatMinutes(total) {
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  if (!hours) return `${minutes}m`;
  return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
}

function formatTime(time) {
  const formatter = new DateFormatter();
  formatter.useNoDateStyle();
  formatter.useShortTimeStyle();
  return formatter.string(new Date(time));
}

// ---------- Sync ----------

function isConnected() {
  return Keychain.contains(REFRESH_TOKEN_KEY);
}

async function send(url, { method = 'GET', headers = {}, body } = {}) {
  const request = new Request(url);
  request.method = method;
  request.headers = headers;
  request.timeoutInterval = TIMEOUT_SECONDS;
  if (body) request.body = body;
  const text = await request.loadString();
  return { status: request.response.statusCode, data: text ? JSON.parse(text) : null };
}

async function getSession() {
  if (Keychain.contains(SESSION_KEY)) {
    const session = JSON.parse(Keychain.get(SESSION_KEY));
    if (session.expiresAt > Date.now() + 60000) return session;
  }

  const refreshToken = Keychain.get(REFRESH_TOKEN_KEY);
  const { status, data } = await send(`https://securetoken.googleapis.com/v1/token?key=${API_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(refreshToken)}`
  });
  if (status === 400) throw new Error('Reconnect');
  if (status !== 200) throw new Error('Not synced');

  const session = {
    uid: data.user_id,
    token: data.id_token,
    expiresAt: Date.now() + Number(data.expires_in) * 1000
  };
  Keychain.set(SESSION_KEY, JSON.stringify(session));
  return session;
}

async function firestore(session, path, options = {}) {
  const root = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
  const { status, data } = await send(`${root}/users/${session.uid}${path}`, {
    method: options.method,
    headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' },
    body: options.body && JSON.stringify(options.body)
  });
  if (status === 404) return null;
  if (status !== 200) {
    // Start from a new session next time
    if (status === 401 && Keychain.contains(SESSION_KEY)) Keychain.remove(SESSION_KEY);
    throw new Error('Not synced');
  }
  return data;
}

async function pushEntries(session) {
  for (const entry of loadState().entries.filter((entry) => !entry.sentAt)) {
    await firestore(session, `/entries/${entry.id}`, {
      method: 'PATCH',
      body: {
        fields: {
          startedAt: { integerValue: String(entry.startedAt) },
          minutes: { integerValue: String(entry.minutes) },
          source: { stringValue: entry.source }
        }
      }
    });
    updateState((state) => {
      const saved = state.entries.find((other) => other.id === entry.id);
      if (saved) saved.sentAt = Date.now();
    });
  }
}

async function pullEntries(session) {
  const startedAt = Date.now();
  const since = Math.min(startOfWeek(startedAt), startedAt - DAY_MS);
  const [rows, settings] = await Promise.all([
    firestore(session, ':runQuery', {
      method: 'POST',
      body: {
        structuredQuery: {
          from: [{ collectionId: 'entries' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'startedAt' },
              op: 'GREATER_THAN_OR_EQUAL',
              value: { integerValue: String(since) }
            }
          }
        }
      }
    }),
    firestore(session, '/settings/app')
  ]);

  const pulled = rows
    .filter((row) => row.document)
    .map(({ document }) => ({
      id: document.name.split('/').pop(),
      startedAt: Number(document.fields.startedAt.integerValue),
      minutes: Number(document.fields.minutes.integerValue),
      source: document.fields.source.stringValue,
      sentAt: 1
    }));
  const pulledIds = new Set(pulled.map((entry) => entry.id));

  updateState((state) => {
    // Keep what the server could not have known about when it answered
    const newer = state.entries.filter(
      (entry) => !pulledIds.has(entry.id) && (!entry.sentAt || entry.sentAt >= startedAt)
    );
    state.entries = [...pulled, ...newer];
    const interval = settings && settings.fields && settings.fields.intervalMinutes;
    state.intervalMinutes = interval ? Number(interval.integerValue) : DEFAULT_INTERVAL;
  });
}

// Never throws: offline, the widget carries on with what it has saved.
async function sync() {
  if (!isConnected()) return;
  let problem = '';
  try {
    const session = await getSession();
    await pushEntries(session);
    await pullEntries(session);
  } catch (error) {
    console.error(error);
    problem = error.message === 'Reconnect' ? 'Reconnect' : 'Not synced';
  }
  updateState((state) => {
    state.problem = problem;
    state.syncedAt = Date.now();
  });
}

// ---------- Actions ----------

// Returns whether the press logged anything.
async function press() {
  // Learn about presses made in the app before deciding
  await sync();

  let logged = false;
  updateState((state) => {
    const now = Date.now();
    if (lockedUntil(state.entries, now)) return;
    state.entries.push({
      id: now.toString(36) + Math.random().toString(36).slice(2, 8),
      startedAt: now,
      minutes: state.intervalMinutes,
      source: 'button',
      sentAt: 0
    });
    logged = true;
  });

  if (logged && isConnected() && !loadState().problem) {
    try {
      await pushEntries(await getSession());
    } catch (error) {
      console.error(error);
      updateState((state) => {
        state.problem = 'Not synced';
      });
    }
  }
  return logged;
}

async function undoLastPress() {
  const presses = loadState().entries.filter((entry) => entry.source === 'button');
  const last = presses.sort((a, b) => b.startedAt - a.startedAt)[0];
  if (!last) return showMessage('Nothing to undo');

  if (last.sentAt && isConnected()) {
    try {
      await firestore(await getSession(), `/entries/${last.id}`, { method: 'DELETE' });
    } catch (error) {
      return showMessage('Could not undo', 'The Hours app could not be reached. Try again when you are online.');
    }
  }
  updateState((state) => {
    state.entries = state.entries.filter((entry) => entry.id !== last.id);
  });
  await showMessage('Undone', `Removed ${formatMinutes(last.minutes)} from ${formatTime(last.startedAt)}.`);
}

// Forgets the account's entries, keeping presses that never reached one.
function forgetAccount() {
  for (const key of [REFRESH_TOKEN_KEY, SESSION_KEY]) {
    if (Keychain.contains(key)) Keychain.remove(key);
  }
  updateState((state) => {
    state.entries = state.entries.filter((entry) => !entry.sentAt);
    state.problem = '';
    state.syncedAt = 0;
  });
}

async function connect(refreshToken) {
  const alert = new Alert();
  alert.title = 'Connect to Hours?';
  alert.message = 'Presses on this widget will sync to the account you are using in the Hours app.';
  alert.addAction('Connect');
  alert.addCancelAction('Cancel');
  if ((await alert.presentAlert()) === -1) return;

  forgetAccount();
  Keychain.set(REFRESH_TOKEN_KEY, refreshToken);
  await sync();
  const { problem } = loadState();
  await showMessage(
    problem ? 'Could not connect' : 'Connected',
    problem ? 'Check your connection, then tap Connect in the Hours app again.' : 'The widget now syncs with the Hours app.'
  );
}

// The app's Connect button copies the same link it opens, for when Scriptable
// opens without passing the link's contents on.
async function connectFromClipboard() {
  const match = /[?&]connect=([^&\s]+)/.exec(Pasteboard.pasteString() || '');
  if (!match) {
    return showMessage('Nothing to connect with', 'In the Hours app, open Settings and tap Connect. Then come back and tap Connect here.');
  }
  await connect(decodeURIComponent(match[1]));
  // The link signs in to the account, so do not leave it on the clipboard
  if (isConnected()) Pasteboard.copyString('');
}

async function changeInterval() {
  const alert = new Alert();
  alert.title = 'Minutes per press';
  const field = alert.addTextField('Minutes', String(loadState().intervalMinutes));
  field.setNumberPadKeyboard();
  alert.addAction('Save');
  alert.addCancelAction('Cancel');
  if ((await alert.presentAlert()) === -1) return;

  const minutes = Math.round(Number(alert.textFieldValue(0)));
  if (!(minutes >= 1 && minutes <= MAX_INTERVAL)) return showMessage(`Use 1 to ${MAX_INTERVAL} minutes`);
  updateState((state) => {
    state.intervalMinutes = minutes;
  });
}

// ---------- Widget ----------

function buildWidget(family) {
  const now = Date.now();
  const { entries, intervalMinutes, problem } = loadState();
  const until = lockedUntil(entries, now);

  const widget = new ListWidget();
  // Where taps outside the button go. Without it they open Scriptable.
  widget.url = APP_URL;
  const view = {
    until,
    problem,
    action: `Log ${formatMinutes(intervalMinutes)}`,
    interval: formatMinutes(intervalMinutes),
    today: formatMinutes(minutesSince(entries, startOfDay(now))),
    week: formatMinutes(minutesSince(entries, startOfWeek(now)))
  };

  if (family === 'accessoryInline') widget.addText(`${view.today} today`);
  else if (family === 'accessoryCircular') fillCircular(widget, view);
  else if (family === 'accessoryRectangular') fillRectangular(widget, view);
  else fillHomeScreen(widget, view);

  // Redraw when the button unlocks, at midnight, or in 30 minutes
  const midnight = startOfDay(now + DAY_MS);
  widget.refreshAfterDate = new Date(Math.min(until || Infinity, midnight, now + 30 * 60000));
  return widget;
}

// iOS tints the Lock Screen to one color, so these use white at different
// strengths instead of the Home Screen colors.

function fillRectangular(widget, { until, problem, action, interval, today }) {
  widget.setPadding(0, 0, 0, 0);

  const total = widget.addText(`${today} today${problem ? ' · !' : ''}`);
  total.font = Font.semiboldSystemFont(14);
  total.textColor = Color.white();
  total.lineLimit = 1;
  total.minimumScaleFactor = 0.7;

  widget.addSpacer(5);

  const button = widget.addStack();
  button.setPadding(8, 6, 8, 6);
  button.cornerRadius = 12;
  button.backgroundColor = new Color('#ffffff', until ? 0.12 : 0.3);
  button.addSpacer();
  const text = button.addText(until ? `✓ until ${formatTime(until)}` : `+ ${interval}`);
  text.font = Font.boldSystemFont(until ? 13 : 16);
  text.textColor = Color.white();
  text.lineLimit = 1;
  text.minimumScaleFactor = 0.7;
  button.addSpacer();
  button.setAction(action, { id: 'log' });
}

function fillCircular(widget, { until, action, interval, today }) {
  widget.setPadding(0, 0, 0, 0);
  widget.addAccessoryWidgetBackground = true;

  const button = widget.addStack();
  button.layoutVertically();
  button.centerAlignContent();
  button.size = new Size(58, 58);
  button.addSpacer();
  for (const [label, size] of [[until ? '✓' : `+${interval}`, 15], [today, 11]]) {
    const row = button.addStack();
    row.addSpacer();
    const text = row.addText(label);
    text.font = Font.boldSystemFont(size);
    text.textColor = Color.white();
    text.lineLimit = 1;
    text.minimumScaleFactor = 0.6;
    row.addSpacer();
  }
  button.addSpacer();
  button.setAction(action, { id: 'log' });
}

function fillHomeScreen(widget, { until, problem, action, interval, today, week: weekTotal }) {
  widget.backgroundColor = new Color('#1c1c1f');
  widget.setPadding(14, 14, 14, 14);

  const label = widget.addText(problem ? `Today · ${problem}` : 'Today');
  label.font = Font.semiboldSystemFont(12);
  label.textColor = new Color(problem ? '#f0899a' : '#9d9da8');
  label.lineLimit = 1;
  label.minimumScaleFactor = 0.7;

  const total = widget.addText(today);
  total.font = Font.boldSystemFont(30);
  total.textColor = new Color('#f4f4f6');
  total.lineLimit = 1;
  total.minimumScaleFactor = 0.6;

  const week = widget.addText(`${weekTotal} this week`);
  week.font = Font.mediumSystemFont(12);
  week.textColor = new Color('#9d9da8');
  week.lineLimit = 1;

  widget.addSpacer();

  // Button. It stays tappable while locked, because iOS may redraw the widget
  // late and the press itself decides whether to log.
  const button = widget.addStack();
  button.setPadding(12, 8, 12, 8);
  button.cornerRadius = 14;
  button.backgroundColor = new Color(until ? '#2b2440' : '#a78bfa');
  button.addSpacer();
  const text = button.addText(until ? `✓ until ${formatTime(until)}` : `+ ${interval}`);
  text.font = Font.boldSystemFont(until ? 13 : 17);
  text.textColor = new Color(until ? '#c4b1ff' : '#1b1b1f');
  text.lineLimit = 1;
  text.minimumScaleFactor = 0.7;
  button.addSpacer();
  button.setAction(action, { id: 'log' });
}

// ---------- Menu ----------

async function showMessage(title, message = '') {
  const alert = new Alert();
  alert.title = title;
  alert.message = message;
  alert.addAction('OK');
  await alert.presentAlert();
}

async function showMenu() {
  await sync();
  const { entries, intervalMinutes, problem } = loadState();

  const menu = new Alert();
  menu.title = 'Hours';
  menu.message = [
    `${formatMinutes(minutesSince(entries, startOfDay(Date.now())))} today`,
    `${formatMinutes(intervalMinutes)} per press`,
    isConnected() ? problem || 'Synced with the app' : 'Not connected to the app'
  ].join('\n');

  const choices = [
    ['Log now', async () => {
      if (await press()) return showMessage('Logged');
      const until = lockedUntil(loadState().entries, Date.now());
      await showMessage('Already logged', `Covered until ${formatTime(until)}.`);
    }],
    ['Undo last press', undoLastPress],
    ['Preview widget', () => buildWidget().presentSmall()]
  ];
  if (isConnected()) choices.push(['Disconnect', async () => forgetAccount()]);
  else {
    choices.unshift(['Connect to the app', connectFromClipboard]);
    choices.push(['Change minutes per press', changeInterval]);
  }

  for (const [title] of choices) menu.addAction(title);
  menu.addCancelAction('Close');
  const choice = await menu.presentSheet();
  if (choice !== -1) await choices[choice][1]();
}

// ---------- Run ----------

if (config.runsInWidget) {
  if (args.widgetAction && args.widgetAction.id === 'log') {
    await press();
  } else if (Date.now() - loadState().syncedAt > RESYNC_MS) {
    // A tap redraws the widget straight after it has synced
    await sync();
  }
  Script.setWidget(buildWidget(config.widgetFamily));
} else if (args.queryParameters.connect) {
  await connect(args.queryParameters.connect);
} else if (config.runsInApp) {
  await showMenu();
} else {
  // Shortcuts, Siri, or the Action button
  Script.setShortcutOutput((await press()) ? 'Logged' : 'Already logged');
}
Script.complete();
