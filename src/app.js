// app.js: entry point. Holds the state, paints it into index.html, and wires
// up the buttons.

import {
  lockedUntil,
  startOfDay,
  startOfWeek,
  minutesSince,
  formatMinutes,
  formatClock,
  formatTime,
  formatDay
} from './hours.js';
import * as store from './firebase.js';

const TIMER_KEY = 'hours-timer';
const DEFAULT_INTERVAL = 30;
const MAX_INTERVAL = 720;
const SCRIPT_NAME = 'Hours';
const SCRIPT_URL = 'scriptable/Hours.js';

const $ = (id) => document.getElementById(id);

const state = {
  entries: null, // null until the first snapshot
  intervalMinutes: DEFAULT_INTERVAL,
  // The running timer stays on this device
  timerStartedAt: Number(localStorage.getItem(TIMER_KEY)) || 0
};

let widgetScript = '';

// ---------- Painting ----------

function paint() {
  const now = Date.now();
  const entries = state.entries || [];

  $('today').textContent = formatMinutes(minutesSince(entries, startOfDay(now)));
  $('week').textContent = `${formatMinutes(minutesSince(entries, startOfWeek(now)))} this week`;
  $('interval').value = state.intervalMinutes;

  paintClock();
  paintEntries(entries);
}

/** The parts that change with time alone, repainted every second. */
function paintClock() {
  const now = Date.now();
  const until = lockedUntil(state.entries || [], now);

  $('log').disabled = !state.entries || until > 0;
  $('log').textContent = until
    ? `Logged until ${formatTime(until)}`
    : `Log ${formatMinutes(state.intervalMinutes)}`;

  const running = state.timerStartedAt > 0;
  $('clock').textContent = formatClock(running ? now - state.timerStartedAt : 0);
  $('timer').textContent = running ? 'Stop' : 'Start';
  $('timer').disabled = !state.entries;
  $('timer').classList.toggle('running', running);
}

function paintEntries(entries) {
  if (!entries.length) {
    $('entries').innerHTML = `<p class="empty">${state.entries ? 'Nothing logged yet.' : 'Loading…'}</p>`;
    return;
  }

  let day = null;
  let html = '';
  for (const entry of [...entries].sort((a, b) => b.startedAt - a.startedAt)) {
    if (startOfDay(entry.startedAt) !== day) {
      day = startOfDay(entry.startedAt);
      const total = entries
        .filter((other) => startOfDay(other.startedAt) === day)
        .reduce((sum, other) => sum + other.minutes, 0);
      html += `<h2>${formatDay(day)}<span>${formatMinutes(total)}</span></h2>`;
    }
    html += `
      <div class="entry">
        <span class="entry-time">${formatTime(entry.startedAt)}</span>
        <span class="entry-source">${entry.source === 'timer' ? 'Timer' : 'Button'}</span>
        <span class="entry-minutes">${formatMinutes(entry.minutes)}</span>
        <button class="delete" data-delete="${entry.id}" aria-label="Delete entry">×</button>
      </div>`;
  }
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

function toast(message) {
  $('toast').textContent = message;
  // Re-shown each time so it lands above an open settings dialog
  $('toast').hidePopover();
  $('toast').showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').hidePopover(), 3000);
}

const fail = (error) => toast(error.message);

// ---------- Actions ----------

/** Shown at once rather than when the snapshot lands, so a fast second tap
 *  already sees the first. */
function add(entry) {
  const withId = { id: store.createId(), ...entry };
  state.entries = [...state.entries, withId];
  store.addEntry(withId).catch(fail);
  paint();
}

$('log').addEventListener('click', () => {
  const now = Date.now();
  if (lockedUntil(state.entries, now)) return;
  add({ startedAt: now, minutes: state.intervalMinutes, source: 'button' });
});

$('timer').addEventListener('click', () => {
  const startedAt = state.timerStartedAt;
  if (!startedAt) {
    state.timerStartedAt = Date.now();
    localStorage.setItem(TIMER_KEY, state.timerStartedAt);
    paintClock();
    return;
  }

  state.timerStartedAt = 0;
  localStorage.removeItem(TIMER_KEY);
  const minutes = Math.round((Date.now() - startedAt) / 60000);
  if (minutes) {
    add({ startedAt, minutes, source: 'timer' });
  } else {
    toast('Under a minute, so nothing was logged.');
    paintClock();
  }
});

$('entries').addEventListener('click', (event) => {
  const id = event.target.dataset.delete;
  if (!id || !confirm('Delete this entry?')) return;
  store.deleteEntry(id).catch(fail);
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
    state.entries = null;
    state.intervalMinutes = DEFAULT_INTERVAL;
    paint();
    paintAccount();
  },
  onEntries(entries) {
    state.entries = entries;
    paint();
  },
  onSettings(settings) {
    state.intervalMinutes = settings.intervalMinutes || DEFAULT_INTERVAL;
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
