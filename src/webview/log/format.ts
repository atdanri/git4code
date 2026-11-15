/** Date formats of the log, in the locale of the user. */

/** Date and time of a commit in the table: `25.09.2025 21:01`. */
const dateTime = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});
export const dateFormat = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: '2-digit', day: '2-digit' });
export const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });

/** A time in seconds since the epoch, as git reports it, for a table cell. */
export function formatCommitTime(seconds: number): string {
  return dateTime.format(seconds * 1000).replace(',', '');
}
