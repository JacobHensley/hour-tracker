// app.js: entry point. Holds the state, paints it into index.html, and wires
// up the buttons.

import {
  lockedUntil,
  startOfDay,
  startOfWeek,
  totalMinutes,
  between,
  periodsOf,
  timerElapsed,
  timerUncounted,
  formatMinutes,
  formatClock,
  formatTime,
  formatDate,
  formatDay,
  toDateInput
} from './hours.js';
import * as store from './firebase.js';

const TIMER_KEY = 'hours-timer';
const DEFAULT_INTERVAL = 30;
const MAX_INTERVAL = 720;
// Stopping a timer longer than this asks for the right length first
const LONG_TIMER_MS = 6 * 60 * 60 * 1000;
const SCRIPT_NAME = 'Hours';
const SCRIPT_URL = 'scriptable/Hours.js';
const SOURCE_LABELS = { button: 'Button', timer: 'Timer', manual: 'Manual' };

const $ = (id) => document.getElementById(id);

const state = {
  // Null until their first snapshots. Meetings never count towards the hours.
  entries: null,
  meetings: null,
  intervalMinutes: DEFAULT_INTERVAL,
  resets: [], // when each new period began, oldest first
  timer: loadTimer()
};

let widgetScript = '';

// ---------- Timer storage ----------

// The timer stays on this device. Besides the fields in hours.js it has `kind`,
// the collection it will be logged to.

function loadTimer() {
  const saved = JSON.parse(localStorage.getItem(TIMER_KEY));
  // Earlier versions stored only the start time, then only a total for pauses
  if (typeof saved === 'number') return { startedAt: saved, pausedAt: 0, pauses: [], kind: 'entries' };
  if (saved && !saved.pauses) saved.pauses = [[saved.startedAt, saved.startedAt + (saved.pausedTotal || 0)]];
  return saved;
}

function setTimer(timer) {
  state.timer = timer;
  if (timer) localStorage.setItem(TIMER_KEY, JSON.stringify(timer));
  else localStorage.removeItem(TIMER_KEY);
  paintClock();
}

// ---------- Painting ----------

const isLoaded = () => Boolean(state.entries && state.meetings);

function paint() {
  const now = Date.now();
  const entries = state.entries || [];
  const meetings = state.meetings || [];
  const [current] = periodsOf(state.resets);

  $('today').textContent = formatMinutes(totalMinutes(between(entries, startOfDay(now))));
  $('week').textContent = `${formatMinutes(totalMinutes(between(entries, startOfWeek(now))))} this week`;
  $('interval').value = state.intervalMinutes;

  $('period').textContent = current.start ? `Since ${formatDate(current.start)}` : 'All time';
  $('period-hours').textContent = formatMinutes(totalMinutes(between(entries, current.start)));
  $('period-meetings').textContent = formatMinutes(totalMinutes(between(meetings, current.start)));
  $('copy').disabled = $('reset').disabled = $('add').disabled = !isLoaded();

  paintClock();
  paintEntries();
}

/** The parts that change with time alone, repainted every second. */
function paintClock() {
  const now = Date.now();
  const until = lockedUntil(state.entries || [], now);

  $('log').disabled = !isLoaded() || until > 0;
  $('log').textContent = until
    ? `Logged until ${formatTime(until)}`
    : `Log ${formatMinutes(state.intervalMinutes)}`;

  const { timer } = state;
  $('clock').textContent = formatClock(timer ? timerElapsed(timer, now) : 0);
  $('timer-state').textContent = timer && timer.pausedAt ? 'Timer · Paused' : 'Timer';
  $('start').hidden = Boolean(timer);
  $('pause').hidden = $('stop').hidden = !timer;
  $('pause').textContent = timer && timer.pausedAt ? 'Resume' : 'Pause';
  $('stop').disabled = !isLoaded();
  if (timer) $('timer-form').elements.kind.value = timer.kind;
}

/** One period's entries, newest first, under a heading for each day. */
function entriesHtml(rows) {
  let day = null;
  let html = '';
  for (const row of rows) {
    if (startOfDay(row.startedAt) !== day) {
      day = startOfDay(row.startedAt);
      const hours = rows.filter((other) => other.kind === 'entries' && startOfDay(other.startedAt) === day);
      html += `<h2>${formatDay(day)}<span>${formatMinutes(totalMinutes(hours))}</span></h2>`;
    }
    const label = SOURCE_LABELS[row.source] || '';
    html += `
      <div class="entry">
        <button class="entry-open" data-kind="${row.kind}" data-edit="${row.id}" aria-label="Edit entry">
          <span class="entry-label">${row.kind === 'meetings' ? `<b>Meeting</b> · ${label}` : label}${
          row.source === 'manual' ? '' : ` · ${formatTime(row.startedAt)}`
        }</span>
          <span class="entry-minutes">${formatMinutes(row.minutes)}</span>
        </button>
        <button class="delete" data-kind="${row.kind}" data-delete="${row.id}" aria-label="Delete entry">×</button>
      </div>`;
  }
  return html;
}

/** Every entry of both kinds, newest first. */
function allRows() {
  return ['entries', 'meetings']
    .flatMap((kind) => state[kind].map((entry) => ({ ...entry, kind })))
    .sort((a, b) => b.startedAt - a.startedAt);
}

/** A period as plain text: its dates, totals, and a line for each day. */
function summaryText(period) {
  const rows = between(allRows(), period.start, period.end).reverse();
  const sum = (list, kind) => totalMinutes(list.filter((row) => row.kind === kind));
  const start = period.start || (rows.length ? rows[0].startedAt : Date.now());
  const end = Math.min(period.end, Date.now());

  const days = [...new Set(rows.map((row) => startOfDay(row.startedAt)))].map((day) => {
    const ofDay = rows.filter((row) => startOfDay(row.startedAt) === day);
    const work = sum(ofDay, 'entries');
    const meetings = sum(ofDay, 'meetings');
    const parts = [];
    if (work) parts.push(formatMinutes(work));
    if (meetings) parts.push(`${formatMinutes(meetings)} meetings`);
    return `${formatDay(day)}: ${parts.join(', ')}`;
  });

  return [
    `Hours, ${formatDate(start)} – ${formatDate(end)}`,
    `Work: ${formatMinutes(sum(rows, 'entries'))}`,
    `Meetings: ${formatMinutes(sum(rows, 'meetings'))}`,
    '',
    ...days
  ].join('\n').trim();
}

function paintEntries() {
  if (!isLoaded()) {
    $('entries').innerHTML = '<p class="empty">Loading…</p>';
    return;
  }

  const all = allRows();
  const [current, ...earlier] = periodsOf(state.resets);

  // Rebuilding would close any earlier period being looked at
  const open = new Set([...document.querySelectorAll('#entries details[open]')].map((el) => el.dataset.start));

  let html = entriesHtml(between(all, current.start)) || '<p class="empty">Nothing logged yet.</p>';
  earlier.forEach((period, i) => {
    const rows = between(all, period.start, period.end);
    const sum = (kind) => formatMinutes(totalMinutes(rows.filter((row) => row.kind === kind)));
    const start = period.start || (rows.length ? rows[rows.length - 1].startedAt : period.end);
    html += `
      <details data-start="${period.start}"${open.has(String(period.start)) ? ' open' : ''}>
        <summary>
          <span>${formatDate(start)} – ${formatDate(period.end)}</span>
          <span>${sum('entries')} · ${sum('meetings')} meetings</span>
        </summary>
        <div class="links">
          <button class="quiet" data-copy="${period.start}">Copy</button>
          ${i === 0 ? '<button class="quiet" data-undo-reset>Undo this reset</button>' : ''}
        </div>
        ${entriesHtml(rows)}
      </details>`;
  });
  $('entries').innerHTML = html;
}

function paintAccount() {
  const account = store.currentAccount();
  const signedIn = Boolean(account && !account.anonymous);
  $('account').textContent = signedIn ? account.email : 'Hours are saved to this browser only.';
  $('sign-in').hidden = signedIn;
  $('sign-out').hidden = !signedIn;
  if (account) $('connect').href = `scriptable:///run/${SCRIPT_NAME}?connect=${encodeURIComponent(store.widgetKey())}`;
}

let toastTimer = null;

/** `undo`, when given, is offered as a button and gets a little longer. */
function toast(message, undo) {
  $('toast-text').textContent = message;
  $('toast-undo').hidden = !undo;
  $('toast-undo').onclick = () => {
    $('toast').hidePopover();
    undo();
  };
  // Re-shown each time so it lands above an open settings dialog
  $('toast').hidePopover();
  $('toast').showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').hidePopover(), undo ? 6000 : 3000);
}

const fail = (error) => toast(error.message);

// ---------- Actions ----------

// Changes show at once rather than when the snapshot lands, so a fast second
// tap already sees the first.

/** Adds the entry, or replaces the one with its id. */
function save(kind, entry) {
  state[kind] = [...state[kind].filter((other) => other.id !== entry.id), entry];
  store.addEntry(kind, entry).catch(fail);
  paint();
}

function remove(kind, id) {
  state[kind] = state[kind].filter((entry) => entry.id !== id);
  store.deleteEntry(kind, id).catch(fail);
  paint();
}

function add(kind, entry) {
  save(kind, { id: store.createId(), ...entry });
  if (entry.startedAt < periodsOf(state.resets)[0].start) {
    toast('Added to an earlier period, because it is from before your last reset.');
  }
}

$('log').addEventListener('click', () => {
  const now = Date.now();
  if (lockedUntil(state.entries, now)) return;
  add('entries', { startedAt: now, minutes: state.intervalMinutes, source: 'button' });
});

$('start').addEventListener('click', () => {
  const kind = $('timer-form').elements.kind.value;
  setTimer({ startedAt: Date.now(), pausedAt: 0, pauses: [], kind });
});

$('pause').addEventListener('click', () => {
  const { timer } = state;
  const now = Date.now();
  if (timer.pausedAt) setTimer({ ...timer, pausedAt: 0, pauses: [...timer.pauses, [timer.pausedAt, now]] });
  else setTimer({ ...timer, pausedAt: now });
});

$('stop').addEventListener('click', () => {
  const { timer } = state;
  const now = Date.now();
  const elapsed = timerElapsed(timer, now);
  // Meetings are counted apart from presses, so only work can overlap them
  const uncounted = timer.kind === 'entries' ? timerUncounted(timer, state.entries, now) : elapsed;
  const minutes = Math.round(uncounted / 60000);

  if (elapsed > LONG_TIMER_MS) {
    openForm('timer', timer.kind, { startedAt: timer.startedAt, minutes, source: 'timer' });
    return;
  }

  setTimer(null);
  const covered = Math.round(elapsed / 60000) - minutes;
  if (minutes) add(timer.kind, { startedAt: timer.startedAt, minutes, source: 'timer' });
  if (covered) toast(`Logged ${formatMinutes(minutes)}. The button already covered ${formatMinutes(covered)}.`);
  else if (!minutes) toast('Under a minute, so nothing was logged.');
});

$('timer-form').addEventListener('change', (event) => {
  if (state.timer) setTimer({ ...state.timer, kind: event.target.value });
});

// ---------- Entry form ----------

// One form adds entries, edits them, and corrects a long timer. `editing` is
// what it was opened with.
let editing = null;

const FORM_TITLES = { add: 'Add time', edit: 'Edit entry', timer: 'Long timer' };

function openForm(mode, kind, entry) {
  editing = { mode, kind, entry };
  const { elements } = $('add-form');
  $('form-title').textContent = FORM_TITLES[mode];
  $('form-note').hidden = mode !== 'timer';
  elements.kind.value = kind;
  elements.date.max = toDateInput(Date.now());
  elements.date.value = toDateInput(entry.startedAt);
  elements.hours.value = Math.floor(entry.minutes / 60) || '';
  elements.minutes.value = entry.minutes % 60 || '';
  $('add-dialog').showModal();
}

/** Puts a time on another day, keeping its time of day. Never in the future,
 *  which would hold the button locked. */
function moveToDate(time, date) {
  const [year, month, day] = date.split('-').map(Number);
  return Math.min(new Date(time).setFullYear(year, month - 1, day), Date.now());
}

$('add').addEventListener('click', () => {
  openForm('add', 'entries', { startedAt: Date.now(), minutes: 0, source: 'manual' });
});

$('cancel-add').addEventListener('click', () => $('add-dialog').close());

$('add-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const { elements } = $('add-form');
  const minutes = Math.round(Number(elements.hours.value) * 60 + Number(elements.minutes.value));
  if (minutes < 1 || minutes > 24 * 60) return toast('Enter between 1 minute and 24 hours.');

  const { mode, kind: oldKind, entry } = editing;
  const kind = elements.kind.value;
  const changed = { ...entry, minutes, startedAt: moveToDate(entry.startedAt, elements.date.value) };
  $('add-dialog').close();

  if (mode === 'edit') {
    if (kind !== oldKind) remove(oldKind, entry.id);
    save(kind, changed);
    return;
  }
  if (mode === 'timer') setTimer(null);
  add(kind, changed);
});

// ---------- Periods and the list ----------

function saveResets(resets) {
  state.resets = resets;
  store.saveSettings({ resets }).catch(fail);
  paint();
}

$('reset').addEventListener('click', () => {
  if (!confirm('Start a new month? Totals go back to zero, and everything so far moves to a past period below.')) return;
  saveResets([...state.resets, Date.now()]);
});

function copySummary(period) {
  navigator.clipboard.writeText(summaryText(period)).then(() => toast('Copied. Paste it anywhere.'), fail);
}

$('copy').addEventListener('click', () => copySummary(periodsOf(state.resets)[0]));

$('entries').addEventListener('click', (event) => {
  if ('copy' in event.target.dataset) {
    copySummary(periodsOf(state.resets).find((period) => String(period.start) === event.target.dataset.copy));
    return;
  }
  if ('undoReset' in event.target.dataset) {
    if (confirm('Undo this reset? Its hours join the current total again.')) saveResets(state.resets.slice(0, -1));
    return;
  }

  const button = event.target.closest('[data-edit], [data-delete]');
  if (!button) return;
  const { kind } = button.dataset;
  const entry = state[kind].find((other) => other.id === (button.dataset.edit || button.dataset.delete));
  if (!entry) return;

  if (button.dataset.edit) {
    openForm('edit', kind, entry);
  } else {
    remove(kind, entry.id);
    toast(`Deleted ${formatMinutes(entry.minutes)}.`, () => save(kind, entry));
  }
});

$('interval').addEventListener('change', () => {
  const minutes = Math.round(Number($('interval').value));
  if (minutes >= 1 && minutes <= MAX_INTERVAL) {
    state.intervalMinutes = minutes;
    store.saveSettings({ intervalMinutes: minutes }).catch(fail);
  } else {
    toast(`Use 1 to ${MAX_INTERVAL} minutes.`);
  }
  paint();
});

$('open-settings').addEventListener('click', async () => {
  $('settings').showModal();
  paintAccount();
  // Fetched ahead of the Copy tap: Safari blocks clipboard writes that happen
  // after waiting on the network.
  if (widgetScript) return;
  try {
    const response = await fetch(SCRIPT_URL);
    if (response.ok) widgetScript = await response.text();
  } catch (error) {
    fail(error);
  }
});

$('close-settings').addEventListener('click', () => $('settings').close());

$('copy-script').addEventListener('click', () => {
  if (!widgetScript) return toast('Still loading the script. Try again.');
  navigator.clipboard.writeText(widgetScript).then(() => toast('Widget script copied.'), fail);
});

// Copies the link before opening it, so the script's own Connect option can
// read it if Scriptable opens without passing it on.
$('connect').addEventListener('click', async (event) => {
  event.preventDefault();
  const link = $('connect').href;
  try {
    await navigator.clipboard.writeText(link);
    toast('In Scriptable, run Hours and tap Connect to the app.');
  } catch (error) {
    fail(error);
  }
  location.href = link;
});

$('sign-in').addEventListener('click', async () => {
  try {
    await store.signIn(() =>
      confirm('That account already has its own hours. Switch to it and leave the hours on this device behind?')
    );
  } catch (error) {
    if (error.code !== 'auth/popup-closed-by-user' && error.code !== 'auth/cancelled-popup-request') fail(error);
  }
  paintAccount();
});

$('sign-out').addEventListener('click', () => store.signOut().catch(fail));

// ---------- Start ----------

store.start({
  onAccount() {
    state.entries = state.meetings = null;
    state.intervalMinutes = DEFAULT_INTERVAL;
    state.resets = [];
    paint();
    paintAccount();
  },
  onEntries(kind, entries) {
    state[kind] = entries;
    paint();
  },
  onSettings(settings) {
    state.intervalMinutes = settings.intervalMinutes || DEFAULT_INTERVAL;
    state.resets = settings.resets || [];
    paint();
  },
  onError: fail
});

setInterval(paintClock, 1000);

// Totals go stale when the app is reopened on a later day
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) paint();
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
