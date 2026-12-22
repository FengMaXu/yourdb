import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../context/LanguageContext';

const getConfigViaRuntimeMock = vi.fn();
let settingsShouldThrow = false;
let pluginsShouldThrow = false;
let toolPanelShouldThrow = false;

vi.mock('../api/runtime-client', () => ({
    getConfigViaRuntime: (...args: unknown[]) => getConfigViaRuntimeMock(...args),
}));

vi.mock('../hooks/useAuth', () => ({
    AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    useAuth: () => ({ status: 'authenticated', user: { id: 'u1', username: 'admin' } }),
}));

vi.mock('../hooks/useReadiness', () => ({
    ReadinessProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    useReadiness: () => ({ ready: true, remaining: 0, model: 'ready', database: 'ready', recheck: vi.fn(), openSettings: vi.fn() }),
}));

vi.mock('../hooks/useSession', () => ({
    SessionProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    useSession: () => ({ currentTask: null, currentSession: null, currentTranscript: [] }),
}));

vi.mock('../components/Sidebar', () => ({
    default: ({ onNavigate }: { onNavigate: (view: { kind: string; section?: string; tab?: string }) => void }) => (
        <nav aria-label="Sidebar">
            <button type="button" onClick={() => onNavigate({ kind: 'chat' })}>Nav Chat</button>
            <button type="button" onClick={() => onNavigate({ kind: 'settings', section: 'model' })}>Nav Settings</button>
            <button type="button" onClick={() => onNavigate({ kind: 'plugins', tab: 'mcp' })}>Nav Plugins</button>
        </nav>
    ),
}));

vi.mock('../components/ChatArea', () => ({
    default: ({ onOpenToolPanel }: { onOpenToolPanel: () => void }) => (
        <div data-testid="chat-area">
            <span>Chat Area Active</span>
            <button type="button" onClick={() => onOpenToolPanel()}>Open Tool Panel</button>
        </div>
    ),
}));

vi.mock('../components/ToolPanel', () => ({
    default: () => {
        if (toolPanelShouldThrow) throw new Error('ToolPanel crashed');
        return <div>Tool Panel Healthy</div>;
    },
}));

vi.mock('../components/SettingsPanel', () => ({
    default: () => {
        if (settingsShouldThrow) throw new Error('SettingsPanel crashed');
        return <div>Settings Panel Healthy</div>;
    },
}));

vi.mock('../components/PluginsPanel', () => ({
    default: () => {
        if (pluginsShouldThrow) throw new Error('PluginsPanel crashed');
        return <div>Plugins Panel Healthy</div>;
    },
}));

vi.mock('../components/common/GlobalPreviewModal', () => ({
    default: () => null,
}));

const { default: AppRoot } = await import('../App');

describe('App startup error recovery and panel isolation', () => {
    let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        localStorage.setItem('app_language', 'en');
        getConfigViaRuntimeMock.mockReset();
        settingsShouldThrow = false;
        pluginsShouldThrow = false;
        toolPanelShouldThrow = false;
    });

    afterEach(() => {
        consoleErrorSpy.mockRestore();
    });

    it('renders a single centered startup error card with failure reason and styled Try again button', async () => {
        getConfigViaRuntimeMock
            .mockRejectedValueOnce(new Error('IPC runtime timeout'))
            .mockResolvedValueOnce({ ok: true });

        const { container } = render(
            <LanguageProvider>
                <AppRoot />
            </LanguageProvider>,
        );

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('Unable to start yourdb');
        expect(alert).toHaveTextContent('IPC runtime timeout');

        // Ensure APP_LOADING has a single child wrapper instead of two split grid rows.
        const loadingWrapper = container.firstElementChild;
        expect(loadingWrapper?.children).toHaveLength(1);

        const retryButton = screen.getByRole('button', { name: 'Try again' });
        expect(retryButton).toHaveAttribute('data-slot', 'button');

        fireEvent.click(retryButton);

        await waitFor(() => expect(getConfigViaRuntimeMock).toHaveBeenCalledTimes(2));
        expect(await screen.findByText('Chat Area Active')).toBeInTheDocument();
    });

    it('isolates panel crashes and clears them when switching views or retrying', async () => {
        getConfigViaRuntimeMock.mockResolvedValue({ ok: true });
        settingsShouldThrow = true;
        toolPanelShouldThrow = true;

        render(
            <LanguageProvider>
                <AppRoot />
            </LanguageProvider>,
        );

        expect(await screen.findByText('Chat Area Active')).toBeInTheDocument();

        // Trigger ToolPanel crash; ChatArea stays usable.
        fireEvent.click(screen.getByRole('button', { name: 'Open Tool Panel' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('ToolPanel crashed');
        expect(screen.getByText('Chat Area Active')).toBeInTheDocument();

        // Switch to SettingsPanel which also crashes; sidebar stays usable.
        fireEvent.click(screen.getByRole('button', { name: 'Nav Settings' }));
        expect(await screen.findByText('SettingsPanel crashed')).toBeInTheDocument();

        // Switch to PluginsPanel (healthy); SettingsPanel error clears.
        fireEvent.click(screen.getByRole('button', { name: 'Nav Plugins' }));
        expect(await screen.findByText('Plugins Panel Healthy')).toBeInTheDocument();

        // Fix SettingsPanel and switch back; boundary auto-reset via resetKeys.
        settingsShouldThrow = false;
        fireEvent.click(screen.getByRole('button', { name: 'Nav Settings' }));
        expect(await screen.findByText('Settings Panel Healthy')).toBeInTheDocument();
    });
});
