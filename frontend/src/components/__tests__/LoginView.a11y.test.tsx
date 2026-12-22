import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { LanguageProvider } from '../../context/LanguageContext';

const authState = vi.hoisted(() => ({
    login: vi.fn(),
    register: vi.fn(),
    registrationOpen: false,
}));

vi.mock('../../hooks/useAuth', () => ({
    useAuth: () => authState,
}));

import LoginView from '../LoginView';

describe('LoginView document title', () => {
    beforeEach(() => {
        localStorage.clear();
        document.title = 'yourdb';
        authState.registrationOpen = false;
    });

    it('sets localized login title in zh and en locales', () => {
        const { unmount } = render(
            <LanguageProvider>
                <LoginView />
            </LanguageProvider>,
        );
        expect(document.title).toBe('登录 - yourdb');
        unmount();
        expect(document.title).toBe('yourdb');

        localStorage.setItem('app_language', 'en');
        render(
            <LanguageProvider>
                <LoginView />
            </LanguageProvider>,
        );
        expect(document.title).toBe('Sign in - yourdb');
    });

    it('distinguishes registration mode from login mode', () => {
        authState.registrationOpen = true;
        localStorage.setItem('app_language', 'en');
        render(
            <LanguageProvider>
                <LoginView />
            </LanguageProvider>,
        );

        expect(document.title).toBe('Create account - yourdb');

        fireEvent.click(screen.getByRole('button', { name: 'Use an existing account' }));
        expect(document.title).toBe('Sign in - yourdb');
    });
});
