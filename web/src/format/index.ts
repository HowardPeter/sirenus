/**
 * The one formatter for times and durations (ui.md "Time and numbers"; requirement 11.1).
 * Times are in the browser's time zone, so two sources that hold the same instant read the
 * same (6.8). Durations are `mm:ss`, or `h:mm:ss` from one hour, and never negative.
 */

const pad2 = (n: number): string => String(n).padStart(2, "0");

/** Local `HH:mm:ss`; `dd/MM HH:mm` when the instant is not on the same local day as `now`. */
export function formatTime(at: string | number | Date, now: Date = new Date()): string {
  const d = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(d.getTime())) return String(at);
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Whole seconds as `mm:ss`, or `h:mm:ss` from one hour. Negative or non-finite gives `00:00`. */
export function formatDuration(totalSeconds: number): string {
  const s = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const mm = pad2(m);
  const ss = pad2(s % 60);
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
