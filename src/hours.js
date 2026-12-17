// hours.js: pure calculations and formatting. No DOM, no Firebase.
//
// An entry is `{ id, startedAt, minutes, source }`, where `startedAt` is epoch
// milliseconds and `source` is 'button' or 'timer'.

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

export function minutesSince(entries, start) {
  return entries
    .filter((entry) => entry.startedAt >= start)
    .reduce((sum, entry) => sum + entry.minutes, 0);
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

export function formatDay(time) {
  return new Date(time).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}
