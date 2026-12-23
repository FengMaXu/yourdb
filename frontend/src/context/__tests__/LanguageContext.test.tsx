import { describe, expect, it } from 'vitest';
import { translate, translations } from '../LanguageContext';

const CJK_OR_FULLWIDTH_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/;
const EN_CJK_ALLOWLIST = new Set(['landing.langSwitch']);

describe('LanguageContext translations', () => {
    it('maintains 100% key parity between en and zh dictionaries', () => {
        const enKeys = Object.keys(translations.en).sort();
        const zhKeys = Object.keys(translations.zh).sort();

        const missingInZh = enKeys.filter((key) => !(key in translations.zh));
        const missingInEn = zhKeys.filter((key) => !(key in translations.en));

        expect(missingInZh).toEqual([]);
        expect(missingInEn).toEqual([]);
        expect(enKeys).toEqual(zhKeys);
    });

    it('contains no leaked CJK characters or full-width punctuation in en values', () => {
        const offendingKeys = Object.entries(translations.en)
            .filter(([key, value]) => !EN_CJK_ALLOWLIST.has(key) && CJK_OR_FULLWIDTH_RE.test(value))
            .map(([key, value]) => `${key}: ${value}`);

        expect(offendingKeys).toEqual([]);
    });

    it('uses grammatical singular/plural keys for setup remaining steps in English', () => {
        expect(translate('en', 'setup.remainingOne').replace('{count}', '1')).toBe('1 step left before you can start');
        expect(translate('en', 'setup.remainingOther').replace('{count}', '2')).toBe('2 steps left before you can start');
    });
});
