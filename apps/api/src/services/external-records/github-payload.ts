/** Checks shared by the live GitHub readers; GitHub's responses are a trust boundary. */

export function isString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

export function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

const RFC3339_DATE_TIME =
  /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})T(?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2})(?:\.\d+)?(?:Z|[+-](?<offsetHour>\d{2}):(?<offsetMinute>\d{2}))$/;

/** A real calendar date-time: the parsed fields must survive a round trip through Date. */
export function isRfc3339DateTime(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }

  const groups = RFC3339_DATE_TIME.exec(value)?.groups;
  if (!groups) {
    return false;
  }

  const year = Number(groups.year);
  const month = Number(groups.month);
  const day = Number(groups.day);
  const hour = Number(groups.hour);
  const minute = Number(groups.minute);
  const second = Number(groups.second);
  if (Number(groups.offsetHour ?? 0) > 23) {
    return false;
  }
  if (Number(groups.offsetMinute ?? 0) > 59) {
    return false;
  }

  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));

  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second
  );
}

/**
 * GitHub account names: alphanumeric segments joined by single hyphens (no leading, trailing or
 * consecutive hyphen), optionally followed by one `_` and a short alphanumeric suffix, which is
 * the form of an enterprise managed-user name.
 */
export const OWNER_PATTERN =
  '[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*(?:_[A-Za-z0-9]{1,8})?';
export const REPOSITORY_PATTERN =
  '(?!\\.{1,2}(?![A-Za-z0-9._-]))[A-Za-z0-9._-]+';

export const REPOSITORY_NAME = new RegExp(
  `^(?<owner>${OWNER_PATTERN})/(?<repo>${REPOSITORY_PATTERN})$`,
);

/** GitHub's immutable numeric id, as stored on a record. */
export const STORED_GITHUB_ID = /^[1-9][0-9]{0,15}$/;

export function hasLogin(value: unknown): value is { login: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    isString((value as { login?: unknown }).login)
  );
}
