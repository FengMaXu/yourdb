import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { formatDatabaseLabel, ReadinessProvider, useReadiness } from '../../hooks/useReadiness';
import { LanguageProvider } from '../../context/LanguageContext';
import BasisDisclosureFooter from '../common/BasisDisclosureFooter';
import ToolPanel, { type ToolData } from '../ToolPanel';
import SettingsPanel from '../SettingsPanel';

const runtime = vi.hoisted(() => ({
    getConfigViaRuntime: vi.fn(),
    testDbViaRuntime: vi.fn(),
    testLlmViaRuntime: vi.fn(),
    createSampleDatabaseViaRuntime: vi.fn(),
    saveConfigViaRuntime: vi.fn(),
    getPythonRuntimeViaRuntime: vi.fn(),
    savePythonRuntimeViaRuntime: vi.fn(),
    testPythonRuntimeViaRuntime: vi.fn(),
    pickFileViaRuntime: vi.fn(),
    listModelsViaRuntime: vi.fn(),
    getMcpConfigViaRuntime: vi.fn().mockResolvedValue({ servers: [] }),
    getMcpServersViaRuntime: vi.fn().mockResolvedValue([]),
    listSkillsViaRuntime: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../api/runtime-client', () => runtime);

function setLocale(lang: 'en' | 'zh') {
    localStorage.setItem('app_language', lang);
}

describe('plain-language progressive disclosure', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        runtime.getConfigViaRuntime.mockResolvedValue({
            api_key: 'test-key',
            driver: 'postgres',
            host: 'analytics.internal',
            port: 5432,
            database: 'sales_prod',
        });
        runtime.testDbViaRuntime.mockResolvedValue({ success: true, message: 'ok' });
        runtime.getPythonRuntimeViaRuntime.mockResolvedValue({ mode: 'bundled', label: 'Bundled' });
    });

    it('formats plain-language database labels without protocol prefixes', () => {
        expect(formatDatabaseLabel({ driver: 'sqlite', database: '/data/sample-sales.sqlite' })).toBe('Sample sales data');
        expect(formatDatabaseLabel({ driver: 'sqlite', database: 'sqlite:///C:\\data\\quarterly-sales.sqlite' })).toBe('quarterly-sales');
        expect(formatDatabaseLabel({ driver: 'postgres', database: 'postgresql://warehouse', host: 'db.local' })).toBe('warehouse');
        expect(formatDatabaseLabel({ driver: 'mysql', database: '', host: 'mysql://10.0.0.2' })).toBe('10.0.0.2');
    });

    it('exposes databaseLabel on Readiness and opens database settings from the header badge', async () => {
        const openSettings = vi.fn();
        const Probe = () => {
            const readiness = useReadiness();
            return (
                <button type="button" onClick={() => readiness.openSettings('database')}>
                    {readiness.databaseLabel ?? 'none'}
                </button>
            );
        };
        render(
            <ReadinessProvider onOpenSettings={openSettings}>
                <Probe />
            </ReadinessProvider>,
        );
        const btn = await screen.findByRole('button', { name: 'sales_prod' });
        fireEvent.click(btn);
        expect(openSettings).toHaveBeenCalledWith('database');
    });

    it('renders plain-language BasisDisclosureFooter labels and assumption pills in English and Chinese', () => {
        setLocale('en');
        const { unmount } = render(
            <LanguageProvider>
                <BasisDisclosureFooter
                    basis="Completed orders only"
                    declaredFields={['net_revenue']}
                    assumedClauses={['Time range']}
                    assumedCount={2}
                    onOpenAudit={() => undefined}
                    verified={false}
                />
            </LanguageProvider>,
        );
        expect(screen.getByText('Data basis')).toBeInTheDocument();
        expect(screen.getByText('Checks & assumptions')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'View sources & SQL ->' })).toBeInTheDocument();
        expect(screen.getByText('Time range')).toBeInTheDocument();
        expect(screen.getByText('net_revenue')).toBeInTheDocument();
        expect(screen.queryByText('-- BASIS')).not.toBeInTheDocument();
        expect(screen.queryByText(/-- DISCLOSURE/)).not.toBeInTheDocument();
        unmount();

        setLocale('zh');
        render(
            <LanguageProvider>
                <BasisDisclosureFooter
                    basis="仅统计已完成订单"
                    declaredFields={['净销售额']}
                    assumedClauses={['统计时间范围']}
                    assumedCount={2}
                    onOpenAudit={() => undefined}
                    verified={false}
                />
            </LanguageProvider>,
        );
        expect(screen.getByText('数据口径')).toBeInTheDocument();
        expect(screen.getByText('校验与假设')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '查看来源与 SQL →' })).toBeInTheDocument();
        expect(screen.getByText('统计时间范围')).toBeInTheDocument();
        expect(screen.getByText('净销售额')).toBeInTheDocument();
    });

    it('shows Metric definitions in English ToolPanel and hides dot-paths until Technical details is toggled', () => {
        setLocale('en');
        const tools: ToolData[] = [
            {
                toolCallId: 'spec-en',
                messageId: 'm1',
                turnKey: 'turn-1',
                name: 'set_answer_spec',
                args: { fields: { 'population.entity': { value: 'orders', basis: 'request' } } },
                details: {
                    fields: [{ path: 'population.entity', status: 'request', value: 'orders' }],
                    open: [],
                    undeclared: [],
                    unverified: [],
                },
                status: 'done',
            },
        ];
        render(
            <LanguageProvider>
                <ToolPanel tools={tools} />
            </LanguageProvider>,
        );
        expect(screen.getByText('Metric definitions')).toBeInTheDocument();
        expect(screen.queryByText('Answer Spec Tree')).not.toBeInTheDocument();
        expect(screen.queryByText('population.entity')).not.toBeInTheDocument();
        const toggle = screen.getByRole('switch', { name: 'Technical details' });
        fireEvent.click(toggle);
        expect(screen.getByText('population.entity')).toBeInTheDocument();
    });

    it('omits static limits and uses plain language for database summary and Python placeholder in English', async () => {
        setLocale('en');
        const { rerender } = render(
            <LanguageProvider>
                <SettingsPanel section="model" />
            </LanguageProvider>,
        );
        expect(screen.queryByText('Memory limit')).not.toBeInTheDocument();
        expect(screen.queryByText('Max History Tokens')).not.toBeInTheDocument();

        rerender(
            <LanguageProvider>
                <SettingsPanel section="database" />
            </LanguageProvider>,
        );
        expect(await screen.findByText('PostgreSQL · sales_prod on analytics.internal')).toBeInTheDocument();
        expect(screen.queryByText(/postgresql:\/\//)).not.toBeInTheDocument();

        rerender(
            <LanguageProvider>
                <SettingsPanel section="advanced" />
            </LanguageProvider>,
        );
        fireEvent.click(await screen.findByRole('tab', { name: 'Environment' }));
        const pythonInput = await screen.findByLabelText('Python executable');
        expect(pythonInput).toHaveAttribute('placeholder', 'e.g. /path/to/python');
        expect(pythonInput.getAttribute('placeholder')).not.toContain('.venv');
    });
});
