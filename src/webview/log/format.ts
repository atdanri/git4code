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

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * A time in seconds since the epoch, as git reports it, for a table cell. Like DateFormatUtil.formatPrettyDateTime
 * of the original: within the last hour "Moments ago", "A minute ago", "N minutes ago"; then "Today 21:01" and
 * "Yesterday 21:01"; older commits with date and time.
 */
export function formatCommitTime(seconds: number, now = Date.now()): string {
  const time = seconds * 1000;
  const delta = now - time;
  if (delta >= 0 && delta <= HOUR) {
    const minutes = Math.round(delta / MINUTE);
    return minutes === 0 ? 'Moments ago' : minutes === 1 ? 'A minute ago' : `${minutes} minutes ago`;
  }
  const startOfDay = (value: number): number => new Date(value).setHours(0, 0, 0, 0);
  const days = Math.round((startOfDay(now) - startOfDay(time)) / 86_400_000);
  if (days === 0) {
    return `Today ${timeFormat.format(time)}`;
  }
  if (days === 1) {
    return `Yesterday ${timeFormat.format(time)}`;
  }
  return dateTime.format(time).replace(',', '');
}

/** A name as VcsUserUtil.getNameInStandardForm compares it: lower case, single spaces. */
function standardName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * The author column (CommitPresentationUtil.getAuthorPresentation): the author, with `*` when someone else
 * committed the change, for example after a rebase or cherry-pick by another person.
 */
export function authorPresentation(author: string, committer: string | undefined): string {
  return committer === undefined || standardName(author) === standardName(committer) ? author : `${author}*`;
}
