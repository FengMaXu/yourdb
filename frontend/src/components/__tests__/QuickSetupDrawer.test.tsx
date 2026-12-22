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

        // Step 2 shows the prominent sample database button.
        const sampleBtn = await screen.findByRole('button', { name: '用示例销售数据先试试' });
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

    it('isolates API keys when switching providers so credentials never leak to test-connection or save paths', async () => {
        render(<DrawerHarness initialStep="model" />);

        const providerSelect = await screen.findByLabelText('模型提供商');
        const apiKeyInput = screen.getByLabelText('API 密钥');
        const testBtn = screen.getByRole('button', { name: '测试连接' });
        const saveBtn = screen.getByRole('button', { name: '保存并继续' });

        // Enter a key under DeepSeek.
        expect(providerSelect).toHaveValue('DeepSeek');
        fireEvent.change(apiKeyInput, { target: { value: 'sk-deepseek-secret' } });
        expect(apiKeyInput).toHaveValue('sk-deepseek-secret');
        expect(testBtn).toBeEnabled();
        expect(saveBtn).toBeEnabled();

        // Switch to OpenAI: key must clear and actions must disable.
        fireEvent.change(providerSelect, { target: { value: 'OpenAI' } });
        expect(apiKeyInput).toHaveValue('');
        expect(testBtn).toBeDisabled();
        expect(saveBtn).toBeDisabled();

        // Submitting the form while empty must not leak DeepSeek's key to save.
        fireEvent.submit(apiKeyInput.closest('form')!);
        expect(runtime.testLlmViaRuntime).not.toHaveBeenCalled();
        expect(runtime.saveConfigViaRuntime).not.toHaveBeenCalled();

        // Enter an OpenAI-specific key and verify test + save only send the OpenAI key.
        fireEvent.change(apiKeyInput, { target: { value: 'sk-openai-secret' } });
        fireEvent.click(testBtn);
        expect(await screen.findByRole('status')).toHaveTextContent('LLM OK');
        expect(runtime.testLlmViaRuntime).toHaveBeenCalledWith({
            provider: 'openai',
            base_url: 'https://api.openai.com/v1',
            model: 'gpt-4o',
            api_key: 'sk-openai-secret',
        });

        // Switching back to DeepSeek restores only DeepSeek's key (never OpenAI's).
        fireEvent.change(providerSelect, { target: { value: 'DeepSeek' } });
        expect(apiKeyInput).toHaveValue('sk-deepseek-secret');

        fireEvent.click(testBtn);
        await waitFor(() => {
            expect(runtime.testLlmViaRuntime).toHaveBeenLastCalledWith({
                provider: 'openai',
                base_url: 'https://api.deepseek.com',
                model: 'deepseek-chat',
                api_key: 'sk-deepseek-secret',
            });
        });

        fireEvent.click(saveBtn);
        await waitFor(() => {
            expect(runtime.saveConfigViaRuntime).toHaveBeenCalledWith({
                provider: 'openai',
                llm_enabled: true,
                api_key: 'sk-deepseek-secret',
                base_url: 'https://api.deepseek.com',
                model: 'deepseek-chat',
            });
        });
    });

    it('isolates API keys when changing the base URL endpoint within the same provider', async () => {
        render(<DrawerHarness initialStep="model" />);

        const apiKeyInput = await screen.findByLabelText('API 密钥');
        const testBtn = screen.getByRole('button', { name: '测试连接' });
        const saveBtn = screen.getByRole('button', { name: '保存并继续' });

        // Enter key for DeepSeek default endpoint.
        fireEvent.change(apiKeyInput, { target: { value: 'sk-deepseek-default' } });
        expect(apiKeyInput).toHaveValue('sk-deepseek-default');

        // Expand Model & Base URL and switch to a different endpoint.
        fireEvent.click(screen.getByRole('button', { name: '模型与接口地址' }));
        const baseUrlInput = screen.getByLabelText('API 基础地址');
        fireEvent.change(baseUrlInput, { target: { value: 'https://proxy.example.com/v1' } });

        // Key must be isolated from the default endpoint.
        expect(apiKeyInput).toHaveValue('');
        expect(testBtn).toBeDisabled();
        expect(saveBtn).toBeDisabled();
        fireEvent.submit(apiKeyInput.closest('form')!);
        expect(runtime.saveConfigViaRuntime).not.toHaveBeenCalled();

        // Enter endpoint-specific key and verify test + save send only that key.
        fireEvent.change(apiKeyInput, { target: { value: 'sk-proxy-only' } });
        fireEvent.click(testBtn);
        expect(await screen.findByRole('status')).toHaveTextContent('LLM OK');
        expect(runtime.testLlmViaRuntime).toHaveBeenCalledWith({
            provider: 'openai',
            base_url: 'https://proxy.example.com/v1',
            model: 'deepseek-chat',
            api_key: 'sk-proxy-only',
        });

        fireEvent.click(saveBtn);
        await waitFor(() => {
            expect(runtime.saveConfigViaRuntime).toHaveBeenCalledWith({
                provider: 'openai',
                llm_enabled: true,
                api_key: 'sk-proxy-only',
                base_url: 'https://proxy.example.com/v1',
                model: 'deepseek-chat',
            });
        });

        // Returning to the original endpoint restores only its key.
        fireEvent.click(screen.getByRole('button', { name: '1. 模型' }));
        fireEvent.change(screen.getByLabelText('API 基础地址'), { target: { value: 'https://api.deepseek.com/' } });
        expect(screen.getByLabelText('API 密钥')).toHaveValue('sk-deepseek-default');
    });

    it('does not leak preloaded saved credentials when switching to another provider', async () => {
        runtime.config = {
            provider: 'openai',
            base_url: 'https://api.deepseek.com',
            model: 'deepseek-chat',
            api_key: 'sk-saved-deepseek',
            llm_enabled: true,
        };
        render(<DrawerHarness initialStep="model" />);

        const apiKeyInput = await screen.findByLabelText('API 密钥');
        await waitFor(() => {
            expect(apiKeyInput).toHaveValue('sk-saved-deepseek');
        });

        const providerSelect = screen.getByLabelText('模型提供商');
        fireEvent.change(providerSelect, { target: { value: 'Anthropic' } });
        expect(apiKeyInput).toHaveValue('');
        expect(screen.getByRole('button', { name: '测试连接' })).toBeDisabled();
        expect(screen.getByRole('button', { name: '保存并继续' })).toBeDisabled();

        // Switching back restores the preloaded DeepSeek credential.
        fireEvent.change(providerSelect, { target: { value: 'DeepSeek' } });
        expect(apiKeyInput).toHaveValue('sk-saved-deepseek');
    });

    it('preserves path and query case while normalizing scheme and host across test and save paths', async () => {
        render(<DrawerHarness initialStep="model" />);

        const apiKeyInput = await screen.findByLabelText('API 密钥');
        const testBtn = screen.getByRole('button', { name: '测试连接' });
        const saveBtn = screen.getByRole('button', { name: '保存并继续' });

        // Expand Model & Base URL and configure a case-sensitive tenant path.
        fireEvent.click(screen.getByRole('button', { name: '模型与接口地址' }));
        const baseUrlInput = screen.getByLabelText('API 基础地址');
        fireEvent.change(baseUrlInput, { target: { value: 'https://proxy.example/TenantA' } });
        fireEvent.change(apiKeyInput, { target: { value: 'sk-tenant-upper' } });
        expect(apiKeyInput).toHaveValue('sk-tenant-upper');

        // Changing only path case (/TenantA -> /tenanta) must NOT reuse the old key.
        fireEvent.change(baseUrlInput, { target: { value: 'https://proxy.example/tenanta' } });
        expect(apiKeyInput).toHaveValue('');
        expect(testBtn).toBeDisabled();
        expect(saveBtn).toBeDisabled();
        fireEvent.click(testBtn);
        fireEvent.submit(apiKeyInput.closest('form')!);
        expect(runtime.testLlmViaRuntime).not.toHaveBeenCalled();
        expect(runtime.saveConfigViaRuntime).not.toHaveBeenCalled();

        // Enter a distinct key for /tenanta and verify both test and save use only the new key.
        fireEvent.change(apiKeyInput, { target: { value: 'sk-tenant-lower' } });
        fireEvent.click(testBtn);
        expect(await screen.findByRole('status')).toHaveTextContent('LLM OK');
        expect(runtime.testLlmViaRuntime).toHaveBeenLastCalledWith({
            provider: 'openai',
            base_url: 'https://proxy.example/tenanta',
            model: 'deepseek-chat',
            api_key: 'sk-tenant-lower',
        });

        fireEvent.click(saveBtn);
        await waitFor(() => {
            expect(runtime.saveConfigViaRuntime).toHaveBeenLastCalledWith({
                provider: 'openai',
                llm_enabled: true,
                api_key: 'sk-tenant-lower',
                base_url: 'https://proxy.example/tenanta',
                model: 'deepseek-chat',
            });
        });

        // Return to Step 1 and verify scheme/host case normalization still matches /TenantA.
        fireEvent.click(screen.getByRole('button', { name: '1. 模型' }));
        const baseUrlInputAfterReturn = screen.getByLabelText('API 基础地址');
        const apiKeyInputAfterReturn = screen.getByLabelText('API 密钥');
        fireEvent.change(baseUrlInputAfterReturn, { target: { value: 'HTTPS://PROXY.EXAMPLE/TenantA/' } });
        expect(apiKeyInputAfterReturn).toHaveValue('sk-tenant-upper');

        // Query parameter case must also be preserved (not folded).
        fireEvent.change(baseUrlInputAfterReturn, { target: { value: 'https://proxy.example/v1?tenant=TenantA' } });
        expect(apiKeyInputAfterReturn).toHaveValue('');
        fireEvent.change(apiKeyInputAfterReturn, { target: { value: 'sk-query-upper' } });

        fireEvent.change(baseUrlInputAfterReturn, { target: { value: 'https://proxy.example/v1?tenant=tenanta' } });
        expect(apiKeyInputAfterReturn).toHaveValue('');
        expect(screen.getByRole('button', { name: '测试连接' })).toBeDisabled();
        expect(screen.getByRole('button', { name: '保存并继续' })).toBeDisabled();

        const testCallsBefore = runtime.testLlmViaRuntime.mock.calls.length;
        const saveCallsBefore = runtime.saveConfigViaRuntime.mock.calls.length;
        fireEvent.click(screen.getByRole('button', { name: '测试连接' }));
        fireEvent.submit(apiKeyInputAfterReturn.closest('form')!);
        expect(runtime.testLlmViaRuntime).toHaveBeenCalledTimes(testCallsBefore);
        expect(runtime.saveConfigViaRuntime).toHaveBeenCalledTimes(saveCallsBefore);

        fireEvent.change(apiKeyInputAfterReturn, { target: { value: 'sk-query-lower' } });
        fireEvent.click(screen.getByRole('button', { name: '测试连接' }));
        await waitFor(() => {
            expect(runtime.testLlmViaRuntime).toHaveBeenLastCalledWith({
                provider: 'openai',
                base_url: 'https://proxy.example/v1?tenant=tenanta',
                model: 'deepseek-chat',
                api_key: 'sk-query-lower',
            });
        });

        fireEvent.click(screen.getByRole('button', { name: '保存并继续' }));
        await waitFor(() => {
            expect(runtime.saveConfigViaRuntime).toHaveBeenLastCalledWith({
                provider: 'openai',
                llm_enabled: true,
                api_key: 'sk-query-lower',
                base_url: 'https://proxy.example/v1?tenant=tenanta',
                model: 'deepseek-chat',
            });
        });

        // Scheme/host case change with identical query case restores the original query-scoped key.
        fireEvent.click(screen.getByRole('button', { name: '1. 模型' }));
        fireEvent.change(screen.getByLabelText('API 基础地址'), { target: { value: 'HTTPS://PROXY.EXAMPLE/v1?tenant=TenantA' } });
        expect(screen.getByLabelText('API 密钥')).toHaveValue('sk-query-upper');
    });
});
