import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { LanguageProvider } from '../../context/LanguageContext';
import { DataAgentTransportError } from '@data-agent/transport';
import { SetupPrompt, isModelNotConfiguredError } from '../ModelSetupPrompt';

describe('isModelNotConfiguredError', () => {
    it('recognizes structured LLM_NOT_CONFIGURED errors from transport or objects', () => {
        const transportErr = new DataAgentTransportError({
            status: 422,
            code: 'LLM_NOT_CONFIGURED',
            message: 'Model API key is not configured',
            retryable: false,
        });
        expect(isModelNotConfiguredError(transportErr)).toBe(true);
        expect(isModelNotConfiguredError({ code: 'LLM_NOT_CONFIGURED', message: 'missing key' })).toBe(true);
    });

    it('recognizes the runtime code inside an Electron IPC rejection', () => {
        const ipc = new Error("Error invoking remote method 'data-agent:command': Error: LLM_NOT_CONFIGURED: add a model API key in Settings → Model");
        expect(isModelNotConfiguredError(ipc)).toBe(true);
        expect(isModelNotConfiguredError(new Error('LLM_NOT_CONFIGURED'))).toBe(true);
    });

    it('ignores other failures', () => {
        expect(isModelNotConfiguredError(new Error('DataAgent HTTP command failed: 500'))).toBe(false);
        expect(isModelNotConfiguredError(new DataAgentTransportError({
            status: 500,
            code: 'INTERNAL_ERROR',
            message: 'Internal server error',
            retryable: true,
        }))).toBe(false);
        expect(isModelNotConfiguredError(undefined)).toBe(false);
    });
});

describe('SetupPrompt', () => {
    afterEach(() => {
        localStorage.removeItem('app_language');
    });

    it('counts the missing steps and sends the user to the first one', () => {
        const onConfigure = vi.fn();
        render(<SetupPrompt remaining={2} next="model" onConfigure={onConfigure} />);
        expect(screen.getByText('还差 2 步即可开始')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: '配置模型' }));
        expect(onConfigure).toHaveBeenCalledTimes(1);
    });

    it('names the database when only it is missing', () => {
        render(<SetupPrompt remaining={1} next="database" onConfigure={() => undefined} />);
        expect(screen.getByText('还差 1 步即可开始')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '连接数据库' })).toBeInTheDocument();
    });

    it('renders grammatical singular and plural copy in English', () => {
        localStorage.setItem('app_language', 'en');

        const { rerender } = render(
            <LanguageProvider>
                <SetupPrompt remaining={1} next="database" onConfigure={() => undefined} />
            </LanguageProvider>,
        );
        expect(screen.getByText('1 step left before you can start')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Connect database' })).toBeInTheDocument();

        rerender(
            <LanguageProvider>
                <SetupPrompt remaining={2} next="model" onConfigure={() => undefined} />
            </LanguageProvider>,
        );
        expect(screen.getByText('2 steps left before you can start')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Configure model' })).toBeInTheDocument();
    });

    it('renders the setup hint at full opacity without translucent opacity classes', () => {
        localStorage.setItem('app_language', 'en');
        render(
            <LanguageProvider>
                <SetupPrompt remaining={2} next="model" onConfigure={() => undefined} />
            </LanguageProvider>,
        );
        const hint = screen.getByText('Add a model API key first.');
        expect(hint.className).not.toMatch(/\bopacity-\d+/);
    });
});
