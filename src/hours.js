// hours.js: pure calculations and formatting. No DOM, no Firebase.
//
// An entry is `{ id, startedAt, minutes, source }`, where `startedAt` is epoch
// milliseconds and `source` is 'button', 'timer' or 'manual'.

/** When the current button press stops covering you, or 0 if a press would
 *  log now. scriptable/Hours.js carries a copy of this rule; change both. */
export function lockedUntil(entries, now) {
  const ends = entries
    .filter((entry) => entry.source === 'button')
    .map((entry) => entry.startedAt + entry.minutes * 60000);
  const latest = Math.max(0, ...ends);
  return latest > now ? latest : 0;
}

export function startOfDay(time) {
  return new Date(time).setHours(0, 0, 0, 0);
}

/** Weeks start on Monday. */
export function startOfWeek(time) {
  const date = new Date(startOfDay(time));
  return date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
}

export function totalMinutes(entries) {
  return entries.reduce((sum, entry) => sum + entry.minutes, 0);
}

export function between(entries, start, end = Infinity) {
  return entries.filter((entry) => entry.startedAt >= start && entry.startedAt < end);
}

/** Splits time at each reset, newest first. The first period is the current
 *  one and has no end; the last reaches back to the first entry. */
export function periodsOf(resets) {
  const edges = [0, ...resets, Infinity];
  return edges
    .slice(0, -1)
    .map((start, i) => ({ start, end: edges[i + 1] }))
    .reverse();
}

// A timer is `{ startedAt, pausedAt, pauses }`. `pausedAt` is 0 while it runs,
// and `pauses` holds the finished ones as `[from, to]`.

/** Milliseconds between start and end that none of the ranges cover. */
function uncovered(start, end, ranges) {
  let free = 0;
  let reached = start;
  for (const [from, to] of [...ranges].sort((a, b) => a[0] - b[0])) {
    if (from > reached) free += Math.min(from, end) - Math.min(reached, end);
    reached = Math.max(reached, to);
  }
  return free + Math.max(0, end - reached);
}

/** Milliseconds on the timer, leaving out pauses. */
export function timerElapsed(timer, now) {
  return uncovered(timer.startedAt, timer.pausedAt || now, timer.pauses);
}

/** The same, also leaving out time that button presses already logged. */
export function timerUncounted(timer, entries, now) {
  const presses = entries
    .filter((entry) => entry.source === 'button')
    .map((entry) => [entry.startedAt, entry.startedAt + entry.minutes * 60000]);
  return uncovered(timer.startedAt, timer.pausedAt || now, [...timer.pauses, ...presses]);
}

/** `95` → `1h 35m`; `120` → `2h`; `40` → `40m` */
export function formatMinutes(total) {
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  if (!hours) return `${minutes}m`;
  return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
}

/** `3661000` → `1:01:01` */
export function formatClock(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const pad = (n) => String(n).padStart(2, '0');
  return `${Math.floor(seconds / 3600)}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
}

export function formatTime(time) {
  return new Date(time).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export function formatDate(time) {
  return new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Local `YYYY-MM-DD`, the format date inputs use. */
export function toDateInput(time) {
  const date = new Date(time);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function formatDay(time) {
  return new Date(time).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}
