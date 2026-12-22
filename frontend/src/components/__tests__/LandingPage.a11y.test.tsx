import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { LanguageProvider } from '../../context/LanguageContext';

vi.mock('../widgets/WidgetRenderer', () => ({
    default: () => <div data-testid="widget-renderer" />,
}));

import LandingPage from '../landing/LandingPage';

describe('LandingPage accessibility', () => {
    beforeEach(() => {
        localStorage.clear();
        document.title = 'yourdb';
    });

    it('sets document.title and marks mixed-language spans in zh-CN and en locales', () => {
        render(
            <LanguageProvider>
                <LandingPage />
            </LanguageProvider>,
        );

        // Default locale is zh-CN
        expect(document.documentElement.lang).toBe('zh-CN');
        expect(document.title).toBe('专为数据场景打造的智能 Agent - yourdb');

        const heroHeading = screen.getByRole('heading', { level: 1 });
        expect(heroHeading).toHaveAttribute('lang', 'en');

        const footerTagline = screen.getByText("Anytime, anywhere, it's yourdb.");
        expect(footerTagline).toHaveAttribute('lang', 'en');

        const limitKeyword = screen.getByText('LIMIT');
        expect(limitKeyword).toHaveAttribute('lang', 'en');

        const langSwitchToEn = screen.getByRole('button', { name: 'EN' });
        expect(langSwitchToEn).toHaveAttribute('lang', 'en');

        // Toggle to English
        fireEvent.click(langSwitchToEn);

        expect(document.documentElement.lang).toBe('en');
        expect(document.title).toBe('An AI agent built for data work - yourdb');

        expect(heroHeading).not.toHaveAttribute('lang');
        expect(footerTagline).not.toHaveAttribute('lang');
        expect(limitKeyword).not.toHaveAttribute('lang');

        const langSwitchToZh = screen.getByRole('button', { name: '中文' });
        expect(langSwitchToZh).toHaveAttribute('lang', 'zh-CN');
    });
});
