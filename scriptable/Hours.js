// Hours: a one-button Home Screen widget for Scriptable.
//
// Tapping the button logs a set number of minutes. Tapping again before those
// minutes are up logs nothing, and the arrow beside it takes the press back.
// Run the script inside Scriptable for its menu.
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
const EARLIER_MAX_AGE_MS = 6 * 60 * 60 * 1000;

const REFRESH_TOKEN_KEY = 'hours-refresh-token';
const SESSION_KEY = 'hours-session';
const REMINDER_ID = 'hours-window-ended';

const files = FileManager.local();
const statePath = files.joinPath(files.documentsDirectory(), 'hours-widget.json');

// ---------- Saved state ----------

// entries: [{ id, startedAt, minutes, source, sentAt }], sentAt 0 until synced.
//   Only this week's and yesterday's, plus anything not synced.
// removed: [{ id, sentAt }], undone presses the app may still have
// periodStart: the app's last New month, 0 if there was none
// notify: whether to send a notification when a press stops covering you
// earlier: { minutes, from, to, at }, the part of the period before entries

function loadState() {
  const empty = {
    intervalMinutes: DEFAULT_INTERVAL,
    entries: [],
    removed: [],
    periodStart: 0,
    earlier: null,
    notify: false,
    problem: '',
    syncedAt: 0
  };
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

function periodMinutes({ entries, periodStart, earlier }) {
  if (!earlier) return minutesSince(entries, periodStart);
  return earlier.minutes + minutesSince(entries, Math.max(periodStart, earlier.to));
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

function formatDate(time) {
  const formatter = new DateFormatter();
  formatter.dateFormat = 'MMM d';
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
  for (const { id } of loadState().removed.filter((entry) => !entry.sentAt)) {
    await firestore(session, `/entries/${id}`, { method: 'DELETE' });
    updateState((state) => {
      state.removed.find((entry) => entry.id === id).sentAt = Date.now();
    });
  }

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

// Gets the entries from one time up to another.
async function queryEntries(session, from, to) {
  const compare = (op, time) => ({
    fieldFilter: { field: { fieldPath: 'startedAt' }, op, value: { integerValue: String(time) } }
  });
  const filters = [compare('GREATER_THAN_OR_EQUAL', from)];
  if (to) filters.push(compare('LESS_THAN', to));

  const rows = await firestore(session, ':runQuery', {
    method: 'POST',
    body: {
      structuredQuery: {
        from: [{ collectionId: 'entries' }],
        where: { compositeFilter: { op: 'AND', filters } }
      }
    }
  });
  return rows
    .filter((row) => row.document)
    .map(({ document }) => ({
      id: document.name.split('/').pop(),
      startedAt: Number(document.fields.startedAt.integerValue),
      minutes: Number(document.fields.minutes.integerValue),
      source: document.fields.source.stringValue,
      sentAt: 1
    }));
}

// The rest of the month is only fetched now and then: it rarely changes, and
// asking for it on every redraw would use up Firebase's free daily reads.
async function pullEarlier(session, from, to, force) {
  if (from >= to) return null;
  const { earlier } = loadState();
  const isCurrent = earlier && earlier.from === from && earlier.to === to;
  if (isCurrent && !force && Date.now() - earlier.at < EARLIER_MAX_AGE_MS) return earlier;
  const entries = await queryEntries(session, from, to);
  return { minutes: minutesSince(entries, from), from, to, at: Date.now() };
}

async function pullEntries(session, force) {
  const startedAt = Date.now();
  // Reaches back at least a day, so a press from before midnight still counts
  const since = startOfWeek(startedAt - DAY_MS);
  const [pulled, settings] = await Promise.all([
    queryEntries(session, since),
    firestore(session, '/settings/app')
  ]);

  const fields = (settings && settings.fields) || {};
  const resets = (fields.resets && fields.resets.arrayValue.values) || [];
  const periodStart = resets.length ? Number(resets[resets.length - 1].integerValue) : 0;
  const earlier = await pullEarlier(session, periodStart, since, force);

  updateState((state) => {
    // Keep what the server could not have known about when it answered
    const isNewer = (entry) => !entry.sentAt || entry.sentAt >= startedAt;
    state.removed = state.removed.filter(isNewer);
    const removedIds = new Set(state.removed.map((entry) => entry.id));
    const pulledIds = new Set(pulled.map((entry) => entry.id));
    state.entries = [
      ...pulled.filter((entry) => !removedIds.has(entry.id)),
      ...state.entries.filter((entry) => !pulledIds.has(entry.id) && isNewer(entry))
    ];
    state.periodStart = periodStart;
    state.earlier = earlier;
    state.intervalMinutes = fields.intervalMinutes ? Number(fields.intervalMinutes.integerValue) : DEFAULT_INTERVAL;
  });
}

// Never throws: offline, the widget carries on with what it has saved.
async function sync(force = false) {
  if (!isConnected()) return;
  let problem = '';
  try {
    const session = await getSession();
    await pushEntries(session);
    await pullEntries(session, force);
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

// Takes back the press that is covering you now and returns it, or null if
// there is none. Older presses are left for the app to delete.
async function undoPress() {
  // Learn about presses made in the app before choosing one
  await sync();

  let undone = null;
  updateState((state) => {
    const now = Date.now();
    const until = lockedUntil(state.entries, now);
    if (!until) return;
    undone = state.entries.find(
      (entry) => entry.source === 'button' && entry.startedAt + entry.minutes * 60000 === until
    );
    state.entries = state.entries.filter((entry) => entry !== undone);
    if (isConnected()) state.removed.push({ id: undone.id, sentAt: 0 });
  });

  if (undone) await sync();
  return undone;
}

// Matches the pending notification to the current press. Runs after anything
// that could have logged, undone or synced one.
async function updateReminder() {
  try {
    const { entries, notify, intervalMinutes } = loadState();
    const until = lockedUntil(entries, Date.now());
    await Notification.removePending([REMINDER_ID]);
    if (!notify || !until) return;

    const reminder = new Notification();
    reminder.identifier = REMINDER_ID;
    reminder.title = 'Time is up';
    reminder.body = `Press again to log another ${formatMinutes(intervalMinutes)}.`;
    reminder.openURL = APP_URL;
    reminder.setTriggerDate(new Date(until));
    await reminder.schedule();
  } catch (error) {
    // A notification problem should not stop the widget from drawing
    console.error(error);
  }
}

async function toggleNotify() {
  const notify = !loadState().notify;
  if (notify) {
    // iOS asks for permission on the first notification, which a widget
    // cannot do, so send one while the app is open
    const test = new Notification();
    test.title = 'Notifications are on';
    test.body = 'You will get one when each press runs out.';
    await test.schedule();
  }
  updateState((state) => {
    state.notify = notify;
  });
  await showMessage(
    notify ? 'Notifications on' : 'Notifications off',
    notify ? 'If none arrive, allow notifications for Scriptable in iOS Settings.' : ''
  );
}

// Forgets the account's entries, keeping presses that never reached one.
function forgetAccount() {
  for (const key of [REFRESH_TOKEN_KEY, SESSION_KEY]) {
    if (Keychain.contains(key)) Keychain.remove(key);
  }
  updateState((state) => {
    state.entries = state.entries.filter((entry) => !entry.sentAt);
    state.removed = [];
    state.periodStart = 0;
    state.earlier = null;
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
  const state = loadState();
  const { entries, intervalMinutes, problem, periodStart } = state;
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
    week: formatMinutes(minutesSince(entries, startOfWeek(now))),
    period: formatMinutes(periodMinutes(state)),
    periodLabel: periodStart ? `since ${formatDate(periodStart)}` : 'all time',
    isWide: Boolean(family) && family !== 'small'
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

// Counts down to `until`. iOS keeps it ticking without running this script, and
// it counts up past zero until the widget is redrawn. Timer text takes all the
// width it can get, so it needs a fixed width to stay centered.
function addCountdown(stack, until, size, color) {
  const box = stack.addStack();
  box.size = new Size(size * 4.6, 0);
  const timer = box.addDate(new Date(until));
  timer.applyTimerStyle();
  timer.centerAlignText();
  timer.font = Font.boldSystemFont(size);
  timer.textColor = color;
  timer.lineLimit = 1;
  timer.minimumScaleFactor = 0.6;
}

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
  if (until) {
    addCountdown(button, until, 16, Color.white());
  } else {
    const text = button.addText(`+ ${interval}`);
    text.font = Font.boldSystemFont(16);
    text.textColor = Color.white();
    text.lineLimit = 1;
    text.minimumScaleFactor = 0.7;
  }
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

function addLabel(stack, label, font, color) {
  const text = stack.addText(label);
  text.font = font;
  text.textColor = new Color(color);
  text.lineLimit = 1;
  text.minimumScaleFactor = 0.6;
}

function addIcon(stack, name, size, color) {
  const icon = stack.addImage(SFSymbol.named(name).image);
  icon.imageSize = new Size(size, size);
  icon.tintColor = new Color(color);
}

function fillHomeScreen(widget, { until, problem, action, interval, today, week, period, periodLabel, isWide }) {
  widget.backgroundColor = new Color('#1c1c1f');
  widget.setPadding(12, 14, 14, 14);

  const header = widget.addStack();
  header.centerAlignContent();
  addLabel(
    header,
    problem ? `Today · ${problem}` : 'Today',
    Font.semiboldSystemFont(12),
    problem ? '#f0899a' : '#9d9da8'
  );
  header.addSpacer();
  const refresh = header.addStack();
  refresh.setPadding(5, 14, 5, 0);
  addIcon(refresh, 'arrow.clockwise', 14, '#9d9da8');
  refresh.setAction('Refresh', { id: 'refresh' });

  // Wide widgets have room for the month beside today
  const totals = widget.addStack();
  addLabel(totals, today, Font.boldSystemFont(30), '#f4f4f6');
  totals.addSpacer();
  if (isWide) addLabel(totals, period, Font.boldSystemFont(30), '#f4f4f6');

  const captions = widget.addStack();
  addLabel(captions, `${week} this week`, Font.mediumSystemFont(12), '#9d9da8');
  captions.addSpacer();
  if (isWide) addLabel(captions, periodLabel, Font.mediumSystemFont(12), '#9d9da8');

  widget.addSpacer();

  const buttons = widget.addStack();
  buttons.spacing = 6;

  // Stays tappable while locked, because iOS may redraw the widget late and
  // the press itself decides whether to log.
  const log = buttons.addStack();
  log.setPadding(12, 8, 12, 8);
  log.cornerRadius = 14;
  log.backgroundColor = new Color(until ? '#2b2440' : '#a78bfa');
  log.addSpacer();
  if (until) {
    if (isWide) {
      addLabel(log, `✓ until ${formatTime(until)}`, Font.boldSystemFont(13), '#c4b1ff');
      log.addSpacer();
    }
    addCountdown(log, until, 14, new Color('#c4b1ff'));
  } else {
    addLabel(log, `+ ${interval}`, Font.boldSystemFont(17), '#1b1b1f');
  }
  log.addSpacer();
  log.setAction(action, { id: 'log' });

  if (until) {
    const undo = buttons.addStack();
    undo.setPadding(12, 12, 12, 12);
    undo.cornerRadius = 14;
    undo.backgroundColor = new Color('#2b2440');
    addIcon(undo, 'arrow.uturn.backward', 16, '#c4b1ff');
    undo.setAction('Undo last press', { id: 'undo' });
  }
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
  const { entries, intervalMinutes, problem, notify } = loadState();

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
    ['Undo last press', async () => {
      const undone = await undoPress();
      if (!undone) return showMessage('Nothing to undo', 'Only a press that is still covering you can be undone here. Delete older ones in the app.');
      await showMessage('Undone', `Removed ${formatMinutes(undone.minutes)} from ${formatTime(undone.startedAt)}.`);
    }],
    [notify ? 'Turn off notifications' : 'Notify me when time is up', toggleNotify],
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
  const action = args.widgetAction && args.widgetAction.id;
  if (action === 'log') {
    await press();
  } else if (action === 'undo') {
    await undoPress();
  } else if (action === 'refresh') {
    await sync(true);
  } else if (Date.now() - loadState().syncedAt > RESYNC_MS) {
    // A tap redraws the widget straight after it has synced
    await sync();
  }
  await updateReminder();
  Script.setWidget(buildWidget(config.widgetFamily));
} else if (args.queryParameters.connect) {
  await connect(args.queryParameters.connect);
  await updateReminder();
} else if (config.runsInApp) {
  await showMenu();
  await updateReminder();
} else {
  // Shortcuts, Siri, or the Action button
  const logged = await press();
  await updateReminder();
  Script.setShortcutOutput(logged ? 'Logged' : 'Already logged');
}
Script.complete();
