import React from 'react';
import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { APP_TITLE, formatDocumentTitle, useDocumentTitle } from '../useDocumentTitle';
import { getWorkspaceViewTitle } from '../../App';
import { LanguageProvider, useLanguage } from '../../context/LanguageContext';
import type { WorkspaceView } from '../../components/workspace-view';

const TitleHarness: React.FC<{ title?: string | null }> = ({ title }) => {
    useDocumentTitle(title);
    return <div>content</div>;
};

const WorkspaceTitleHarness: React.FC<{ view: WorkspaceView }> = ({ view }) => {
    const { t, toggleLanguage } = useLanguage();
    useDocumentTitle(getWorkspaceViewTitle(view, t));
    return <button type="button" onClick={toggleLanguage}>toggle</button>;
};

describe('useDocumentTitle', () => {
    beforeEach(() => {
        document.title = APP_TITLE;
        localStorage.clear();
    });

    it('formats non-empty titles with the app name and falls back to app name when empty', () => {
        expect(formatDocumentTitle('Settings')).toBe('Settings - yourdb');
        expect(formatDocumentTitle('  Chat  ')).toBe('Chat - yourdb');
        expect(formatDocumentTitle('')).toBe('yourdb');
        expect(formatDocumentTitle('   ')).toBe('yourdb');
        expect(formatDocumentTitle(undefined)).toBe('yourdb');
        expect(formatDocumentTitle(null)).toBe('yourdb');
    });

    it('sets document.title on mount, updates on rerender, and restores yourdb on unmount', () => {
        const { rerender, unmount } = render(<TitleHarness title="Chat" />);
        expect(document.title).toBe('Chat - yourdb');

        rerender(<TitleHarness title="Settings" />);
        expect(document.title).toBe('Settings - yourdb');

        rerender(<TitleHarness title={undefined} />);
        expect(document.title).toBe('yourdb');

        rerender(<TitleHarness title="Plugins" />);
        expect(document.title).toBe('Plugins - yourdb');

        unmount();
        expect(document.title).toBe('yourdb');
    });

    it('maps all WorkspaceView kinds and settings sections across Chinese and English locales', () => {
        const { rerender } = render(
            <LanguageProvider>
                <WorkspaceTitleHarness view={{ kind: 'chat' }} />
            </LanguageProvider>,
        );
        expect(document.title).toBe('对话 - yourdb');

        rerender(
            <LanguageProvider>
                <WorkspaceTitleHarness view={{ kind: 'settings', section: 'advanced' }} />
            </LanguageProvider>,
        );
        expect(document.title).toBe('高级 - 设置 - yourdb');

        rerender(
            <LanguageProvider>
                <WorkspaceTitleHarness view={{ kind: 'settings', section: 'model' }} />
            </LanguageProvider>,
        );
        expect(document.title).toBe('模型 - 设置 - yourdb');

        rerender(
            <LanguageProvider>
                <WorkspaceTitleHarness view={{ kind: 'settings', section: 'channels' }} />
            </LanguageProvider>,
        );
        expect(document.title).toBe('消息渠道 - 设置 - yourdb');

        fireEvent.click(screen.getByRole('button', { name: 'toggle' }));
        expect(document.title).toBe('Channels - Settings - yourdb');

        rerender(
            <LanguageProvider>
                <WorkspaceTitleHarness view={{ kind: 'settings', section: 'database' }} />
            </LanguageProvider>,
        );
        expect(document.title).toBe('Database - Settings - yourdb');

        rerender(
            <LanguageProvider>
                <WorkspaceTitleHarness view={{ kind: 'settings', section: 'advanced' }} />
            </LanguageProvider>,
        );
        expect(document.title).toBe('Advanced - Settings - yourdb');

        rerender(
            <LanguageProvider>
                <WorkspaceTitleHarness view={{ kind: 'chat' }} />
            </LanguageProvider>,
        );
        expect(document.title).toBe('Chat - yourdb');
    });
});
