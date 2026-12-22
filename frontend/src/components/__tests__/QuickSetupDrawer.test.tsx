import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';

const runtime = vi.hoisted(() => ({
    config: {} as Record<string, unknown>,
    getConfigViaRuntime: vi.fn(),
    saveConfigViaRuntime: vi.fn(),
    testDbViaRuntime: vi.fn(),
    testLlmViaRuntime: vi.fn(),
    createSampleDatabaseViaRuntime: vi.fn(),
}));

vi.mock('../../api/runtime-client', () => runtime);

import { QuickSetupDrawer, type SetupDrawerStep } from '../QuickSetupDrawer';
import { ReadinessProvider } from '../../hooks/useReadiness';
import { LanguageProvider } from '../../context/LanguageContext';

function DrawerHarness({ initialStep = 'model', onClose = vi.fn() }: { initialStep?: SetupDrawerStep; onClose?: () => void }) {
    const [step, setStep] = useState<SetupDrawerStep>(initialStep);
    return (
        <LanguageProvider>
            <ReadinessProvider onOpenSettings={vi.fn()}>
                <QuickSetupDrawer step={step} onStepChange={setStep} onClose={onClose} />
            </ReadinessProvider>
        </LanguageProvider>
    );
}

describe('QuickSetupDrawer', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        runtime.config = {};
        runtime.getConfigViaRuntime.mockImplementation(async () => runtime.config);
        runtime.saveConfigViaRuntime.mockImplementation(async (patch: Record<string, unknown>) => {
            runtime.config = { ...runtime.config, ...patch };
        });
        runtime.testLlmViaRuntime.mockResolvedValue({ success: true, message: 'LLM OK' });
        runtime.testDbViaRuntime.mockResolvedValue({ success: true, message: 'DB OK' });
        runtime.createSampleDatabaseViaRuntime.mockImplementation(async () => {
            runtime.config = {
                ...runtime.config,
                driver: 'sqlite',
                database: '/data/samples/sample-sales.sqlite',
            };
            return { success: true, message: 'Sample DB connected' };
        });
    });

    it('tests and saves a model in Step 1, refreshes readiness, advances to Step 2, and auto-closes after sample DB connects', async () => {
        const onClose = vi.fn();
        render(<DrawerHarness initialStep="model" onClose={onClose} />);

        const providerSelect = await screen.findByLabelText('模型提供商');
        fireEvent.change(providerSelect, { target: { value: 'OpenAI' } });

        const apiKeyInput = screen.getByLabelText('API 密钥');
        fireEvent.change(apiKeyInput, { target: { value: 'sk-test-1234' } });

        // Test connection calls testLlmViaRuntime with selected provider profile.
        fireEvent.click(screen.getByRole('button', { name: '测试连接' }));
        expect(await screen.findByRole('status')).toHaveTextContent('LLM OK');
        expect(runtime.testLlmViaRuntime).toHaveBeenCalledWith({
            provider: 'openai',
            base_url: 'https://api.openai.com/v1',
            model: 'gpt-4o',
            api_key: 'sk-test-1234',
        });

        // Save & Continue persists config, triggers recheck, and advances to Step 2.
        fireEvent.click(screen.getByRole('button', { name: '保存并继续' }));
        await waitFor(() => {
            expect(runtime.saveConfigViaRuntime).toHaveBeenCalledWith({
                provider: 'openai',
                llm_enabled: true,
                api_key: 'sk-test-1234',
                base_url: 'https://api.openai.com/v1',
                model: 'gpt-4o',
            });
        });

        // Step 2 shows the prominent sample SQLite button.
        const sampleBtn = await screen.findByRole('button', { name: '用示例 SQLite 先试试' });
        expect(onClose).not.toHaveBeenCalled();

        // Clicking sample SQLite connects it and auto-closes the drawer once readiness.ready becomes true.
        fireEvent.click(sampleBtn);
        await waitFor(() => {
            expect(runtime.createSampleDatabaseViaRuntime).toHaveBeenCalledTimes(1);
            expect(onClose).toHaveBeenCalled();
        });
    });

    it('supports testing and saving a custom database (MySQL, PostgreSQL, SQLite) in Step 2', async () => {
        runtime.config = { api_key: 'sk-existing', llm_enabled: true };
        const onClose = vi.fn();
        render(<DrawerHarness initialStep="database" onClose={onClose} />);

        // Expand collapsible custom database form.
        fireEvent.click(await screen.findByRole('button', { name: '或连接你自己的数据库' }));

        // Switch to PostgreSQL and verify default port/user update.
        const driverSelect = screen.getByLabelText('数据库类型');
        fireEvent.change(driverSelect, { target: { value: 'postgres' } });
        expect(screen.getByLabelText('端口')).toHaveValue(5432);
        expect(screen.getByLabelText('用户名')).toHaveValue('postgres');

        fireEvent.change(screen.getByLabelText('主机地址'), { target: { value: 'db.internal' } });
        fireEvent.change(screen.getByLabelText('数据库名称'), { target: { value: 'analytics' } });

        // Test connection.
        fireEvent.click(screen.getByRole('button', { name: '测试连接' }));
        expect(await screen.findByRole('status')).toHaveTextContent('DB OK');
        expect(runtime.testDbViaRuntime).toHaveBeenCalledWith(expect.objectContaining({
            driver: 'postgres',
            host: 'db.internal',
            port: 5432,
            user: 'postgres',
            database: 'analytics',
        }));

        // Save & Connect updates config and auto-closes once readiness becomes true.
        fireEvent.click(screen.getByRole('button', { name: '保存并连接' }));
        await waitFor(() => {
            expect(runtime.saveConfigViaRuntime).toHaveBeenCalledWith(expect.objectContaining({
                driver: 'postgres',
                host: 'db.internal',
                port: 5432,
                user: 'postgres',
                database: 'analytics',
            }));
            expect(onClose).toHaveBeenCalled();
        });
    });
});
