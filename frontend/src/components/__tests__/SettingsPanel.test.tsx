import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LanguageProvider } from '../../context/LanguageContext';

const api = vi.hoisted(() => ({
    getConfigViaRuntime: vi.fn(),
    saveConfigViaRuntime: vi.fn(),
    testDbViaRuntime: vi.fn(),
    testLlmViaRuntime: vi.fn(),
    testPythonRuntimeViaRuntime: vi.fn(),
}));
vi.mock('../../api/runtime-client', () => api);

import SettingsPanel from '../SettingsPanel';

describe('SettingsPanel model provider live status feedback', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
    });

    it('announces saveFeedback in role=status when enabling a provider fails', async () => {
        api.getConfigViaRuntime.mockResolvedValue({
            provider: 'openai',
            model: 'deepseek-chat',
            base_url: 'https://api.deepseek.com',
            api_key: '',
            llm_enabled: false,
        });
        api.saveConfigViaRuntime.mockRejectedValueOnce(new Error('network error'));

        render(
            <LanguageProvider>
                <SettingsPanel section="model" />
            </LanguageProvider>,
        );

        fireEvent.click(await screen.findByRole('button', { name: 'DeepSeek' }));
        const toggle = await screen.findByRole('switch', { name: '启用提供商' });
        fireEvent.click(toggle);

        await waitFor(() => {
            const status = screen.getByRole('status');
            expect(status).toHaveTextContent(/✗/);
            expect(status).toHaveTextContent(/无法保存设置|Unable to save/);
        });
        expect(screen.getByRole('switch', { name: '启用提供商' })).toHaveAttribute('aria-checked', 'false');
    });

    it('announces saveFeedback in role=status when disabling an enabled provider succeeds', async () => {
        api.getConfigViaRuntime.mockResolvedValue({
            provider: 'openai',
            model: 'deepseek-chat',
            base_url: 'https://api.deepseek.com',
            api_key: '[configured]',
            llm_enabled: true,
        });
        api.saveConfigViaRuntime.mockResolvedValueOnce(undefined);

        render(
            <LanguageProvider>
                <SettingsPanel section="model" />
            </LanguageProvider>,
        );

        fireEvent.click(await screen.findByRole('button', { name: 'DeepSeek' }));
        const toggle = await screen.findByRole('switch', { name: '停用提供商' });
        expect(toggle).toHaveAttribute('aria-checked', 'true');

        fireEvent.click(toggle);

        await waitFor(() => {
            const status = screen.getByRole('status');
            expect(status).toHaveTextContent(/✓/);
            expect(status).toHaveTextContent(/已保存|Saved/);
        });
        expect(screen.getByRole('switch', { name: '启用提供商' })).toHaveAttribute('aria-checked', 'false');
    });
});
