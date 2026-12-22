import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { Trace, TraceDescription, TraceLine } from '@/components/ui/trace';
import LandingPage from '../components/landing/LandingPage';
import { LanguageProvider } from '../context/LanguageContext';

describe('WCAG 2.2 AA semantic text contrast components', () => {
    it('renders TraceDescription with opaque text-muted-foreground', () => {
        const { container } = render(
            <Trace>
                <TraceLine>
                    <TraceDescription>8.2 s</TraceDescription>
                </TraceLine>
            </Trace>,
        );
        const description = container.querySelector('[data-slot="trace-description"]');
        expect(description).not.toBeNull();
        expect(description!.className).toContain('text-muted-foreground');
        expect(description!.className).not.toContain('text-muted-foreground/');
    });

    it('uses text-ink-panel-muted on dark --ink-panel landing sections', () => {
        const { container } = render(
            <LanguageProvider>
                <LandingPage />
            </LanguageProvider>,
        );
        const darkSections = Array.from(container.querySelectorAll('section.bg-ink-panel'));
        expect(darkSections.length).toBeGreaterThanOrEqual(2);
        for (const section of darkSections) {
            expect(section.querySelectorAll('.text-ink-panel-muted').length).toBeGreaterThanOrEqual(2);
            expect(section.querySelector('.text-faint')).toBeNull();
        }
    });
});
