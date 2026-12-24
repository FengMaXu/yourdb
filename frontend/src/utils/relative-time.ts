import { formatTemplate } from '../context/LanguageContext';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MONTH_MS = 30 * DAY_MS;
const YEAR_MS = 365 * DAY_MS;

/**
 * Formats an ISO string or epoch timestamp into a compact relative time label
 * (e.g. `now` / `刚刚`, `12m`, `18h`, `1d`) for sidebar metadata slots.
 */
export function formatRelativeTime(
    timestamp: string | number | undefined,
    t: (key: string) => string,
    nowMs: number = Date.now(),
): string {
    if (timestamp === undefined || timestamp === null || timestamp === '') {
        return '';
    }
    const parsed = typeof timestamp === 'number' ? timestamp : Date.parse(timestamp);
    if (!Number.isFinite(parsed)) {
        return '';
    }

    const diffMs = Math.max(0, nowMs - parsed);
    if (diffMs < MINUTE_MS) {
        return t('time.now');
    }
    if (diffMs < HOUR_MS) {
        return formatTemplate(t('time.minutesAgo'), { count: String(Math.floor(diffMs / MINUTE_MS)) });
    }
    if (diffMs < DAY_MS) {
        return formatTemplate(t('time.hoursAgo'), { count: String(Math.floor(diffMs / HOUR_MS)) });
    }
    if (diffMs < MONTH_MS) {
        return formatTemplate(t('time.daysAgo'), { count: String(Math.floor(diffMs / DAY_MS)) });
    }
    if (diffMs < YEAR_MS) {
        return formatTemplate(t('time.monthsAgo'), { count: String(Math.floor(diffMs / MONTH_MS)) });
    }
    return formatTemplate(t('time.yearsAgo'), { count: String(Math.max(1, Math.floor(diffMs / YEAR_MS))) });
}
