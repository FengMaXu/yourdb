import { describe, expect, it } from 'vitest';
import { translate } from '../../context/LanguageContext';
import { formatRelativeTime } from '../relative-time';

describe('formatRelativeTime', () => {
    const now = Date.parse('2026-12-24T12:00:00.000Z');
    const tEn = (key: string) => translate('en', key);
    const tZh = (key: string) => translate('zh', key);

    it('formats sub-minute and future timestamps as now / 刚刚', () => {
        expect(formatRelativeTime('2026-12-24T11:59:30.000Z', tEn, now)).toBe('now');
        expect(formatRelativeTime('2026-12-24T11:59:30.000Z', tZh, now)).toBe('刚刚');
        expect(formatRelativeTime('2026-12-24T12:05:00.000Z', tEn, now)).toBe('now');
    });

    it('formats minutes, hours, days, months, and years compactly', () => {
        expect(formatRelativeTime(now - 12 * 60_000, tEn, now)).toBe('12m');
        expect(formatRelativeTime(now - 18 * 3_600_000, tEn, now)).toBe('18h');
        expect(formatRelativeTime(now - 18 * 3_600_000, tZh, now)).toBe('18h');
        expect(formatRelativeTime(now - 24 * 3_600_000, tEn, now)).toBe('1d');
        expect(formatRelativeTime(now - 65 * 86_400_000, tEn, now)).toBe('2mo');
        expect(formatRelativeTime(now - 65 * 86_400_000, tZh, now)).toBe('2月');
        expect(formatRelativeTime(now - 400 * 86_400_000, tEn, now)).toBe('1y');
        expect(formatRelativeTime(now - 400 * 86_400_000, tZh, now)).toBe('1年');
    });

    it('returns an empty string for missing or invalid timestamps', () => {
        expect(formatRelativeTime(undefined, tEn, now)).toBe('');
        expect(formatRelativeTime('', tEn, now)).toBe('');
        expect(formatRelativeTime('not-a-date', tEn, now)).toBe('');
    });
});
