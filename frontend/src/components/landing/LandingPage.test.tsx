import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import LandingPage from './LandingPage';
import { LanguageProvider } from '../../context/LanguageContext';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

describe('LandingPage and Table accessibility', () => {
    it('marks WorkbenchDemo container as aria-hidden and inert while keeping figcaption accessible', () => {
        Object.defineProperty(window, 'matchMedia', {
            writable: true,
            value: vi.fn().mockImplementation((query: string) => ({
                matches: query === '(prefers-reduced-motion: reduce)',
                media: query,
                onchange: null,
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
                addListener: vi.fn(),
                removeListener: vi.fn(),
                dispatchEvent: vi.fn(),
            })),
        });

        const { container } = render(
            <LanguageProvider>
                <LandingPage />
            </LanguageProvider>,
        );

        const demoFigure = container.querySelector('figure');
        expect(demoFigure).not.toBeNull();
        expect(demoFigure?.querySelector('figcaption')).toHaveClass('sr-only');

        const demoContainer = demoFigure?.querySelector('div[aria-hidden="true"]');
        expect(demoContainer).not.toBeNull();
        expect(demoContainer).toHaveAttribute('inert');
    });

    it('renders Personas table container as a focusable labeled region', () => {
        render(
            <LanguageProvider>
                <LandingPage />
            </LanguageProvider>,
        );

        const personasSection = document.getElementById('who');
        expect(personasSection).not.toBeNull();

        const tableContainer = personasSection?.querySelector('[data-slot="table-container"]');
        expect(tableContainer).not.toBeNull();
        expect(tableContainer).toHaveAttribute('tabindex', '0');
        expect(tableContainer).toHaveAttribute('role', 'region');
        expect(tableContainer).toHaveAttribute('aria-label');
        expect(tableContainer?.getAttribute('aria-label')).not.toBe('');
        expect(tableContainer).toHaveClass(
            'focus-visible:outline-2',
            'focus-visible:outline-offset-2',
            'focus-visible:outline-brand',
        );
    });

    it('sets role="region" on Table container only when a label is provided', () => {
        const { container, rerender } = render(
            <Table>
                <TableHeader>
                    <TableRow><TableHead>Col</TableHead></TableRow>
                </TableHeader>
                <TableBody>
                    <TableRow><TableCell>Val</TableCell></TableRow>
                </TableBody>
            </Table>,
        );

        const unlabeledContainer = container.querySelector('[data-slot="table-container"]');
        expect(unlabeledContainer).toHaveAttribute('tabindex', '0');
        expect(unlabeledContainer).not.toHaveAttribute('role');

        rerender(
            <Table containerLabel="Summary metrics">
                <TableHeader>
                    <TableRow><TableHead>Col</TableHead></TableRow>
                </TableHeader>
                <TableBody>
                    <TableRow><TableCell>Val</TableCell></TableRow>
                </TableBody>
            </Table>,
        );

        const labeledRegion = screen.getByRole('region', { name: 'Summary metrics' });
        expect(labeledRegion).toHaveAttribute('data-slot', 'table-container');
        expect(labeledRegion).toHaveAttribute('tabindex', '0');
    });
});
