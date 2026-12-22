import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DataAgentTransportError } from '@data-agent/transport';
import { AuthProvider, useAuth } from '../useAuth';

const clientMocks = vi.hoisted(() => ({
    getAuthStatus: vi.fn(),
    login: vi.fn(),
    register: vi.fn(),
    logout: vi.fn(),
    isDesktopMode: vi.fn(() => false),
}));

vi.mock('../../api/client', () => clientMocks);

const wrapper = ({ children }: { children: ReactNode }) => (
    <AuthProvider>{children}</AuthProvider>
);

describe('useAuth error handling', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        clientMocks.isDesktopMode.mockReturnValue(false);
    });

    it('enters error status on /auth/status failure instead of falling back to anonymous and recovers on retryAuth', async () => {
        clientMocks.getAuthStatus.mockRejectedValueOnce(new DataAgentTransportError({
            status: 503,
            code: 'HTTP_503',
            message: 'Service unavailable',
            retryable: true,
        }));

        const { result } = renderHook(() => useAuth(), { wrapper });

        await waitFor(() => expect(result.current.status).toBe('error'));
        expect(result.current.authError).toBe('Service unavailable');

        clientMocks.getAuthStatus.mockResolvedValueOnce({
            authenticated: true,
            registration_open: false,
            user: { id: 'user-1', username: 'admin', display_name: 'Admin' },
        });

        await act(async () => {
            result.current.retryAuth();
        });

        await waitFor(() => expect(result.current.status).toBe('authenticated'));
        expect(result.current.authError).toBeNull();
        expect(result.current.user?.username).toBe('admin');
    });
});
