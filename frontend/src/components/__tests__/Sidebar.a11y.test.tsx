import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { LanguageProvider } from '../../context/LanguageContext';
import { CHAT_VIEW } from '../workspace-view';

vi.mock('../../hooks/useSession', () => ({
    useSession: () => ({
        tasks: [],
        currentTaskId: null,
        currentSessionId: null,
        isLoadingTasks: false,
        selectSession: vi.fn(),
        createNewTask: vi.fn(),
        createNewSession: vi.fn(),
        renameTask: vi.fn(),
        renameSession: vi.fn(),
        deleteTask: vi.fn(),
        deleteSession: vi.fn(),
        setSessionPinned: vi.fn(),
    }),
}));

vi.mock('../../hooks/useAuth', () => ({
    useAuth: () => ({
        user: { username: 'alice', displayName: 'Alice' },
        logout: vi.fn(),
    }),
}));

vi.mock('../../api/runtime-client', () => ({
    listKnowledgeViaRuntime: vi.fn().mockResolvedValue([]),
    readKnowledgeViaRuntime: vi.fn().mockResolvedValue({ content: '' }),
    saveKnowledgeViaRuntime: vi.fn().mockResolvedValue(undefined),
}));

import Sidebar from '../Sidebar';

describe('Sidebar language toggle accessibility', () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it('starts its accessible name with the exact visible label in both zh and en locales', () => {
        render(
            <LanguageProvider>
                <Sidebar activeView={CHAT_VIEW} onNavigate={vi.fn()} />
            </LanguageProvider>,
        );

        const zhButton = screen.getByRole('button', { name: /^语言/ });
        const zhVisibleLabel = zhButton.textContent?.trim() ?? '';
        const zhAriaLabel = zhButton.getAttribute('aria-label') ?? '';
        expect(zhVisibleLabel).toBe('语言');
        expect(zhAriaLabel.startsWith(zhVisibleLabel)).toBe(true);
        expect(zhAriaLabel).toBe('语言：切换到英文');

        fireEvent.click(zhButton);

        const enButton = screen.getByRole('button', { name: /^Language/ });
        const enVisibleLabel = enButton.textContent?.trim() ?? '';
        const enAriaLabel = enButton.getAttribute('aria-label') ?? '';
        expect(enVisibleLabel).toBe('Language');
        expect(enAriaLabel.startsWith(enVisibleLabel)).toBe(true);
        expect(enAriaLabel).toBe('Language: Switch to Chinese');
    });
});
