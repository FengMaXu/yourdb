import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../context/LanguageContext';
import { PreviewProvider } from '../../context/PreviewContext';

let failMarkdown = false;

vi.mock('../AgentMarkdown', () => ({
    default: ({ children }: { children: string }) => {
        if (failMarkdown && children.includes('BROKEN_MD')) {
            throw new Error('Markdown parse crash');
        }
        return <div>{children}</div>;
    },
}));

import type { TurnAgentMessage } from '../AgentTurn';

const { default: AgentTurn } = await import('../AgentTurn');

describe('AgentTurn error isolation', () => {
    let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        localStorage.setItem('app_language', 'en');
        failMarkdown = false;
    });

    afterEach(() => {
        consoleErrorSpy.mockRestore();
    });

    it('isolates a thrown AgentMarkdown error with inline Retry while keeping sibling widgets usable', () => {
        failMarkdown = true;

        const agents: TurnAgentMessage[] = [
            {
                role: 'agent',
                id: 'a1',
                messageId: 'm1',
                content: 'BROKEN_MD content',
                transientContent: '',
                reasoningContent: '',
                toolCallsById: {},
                widgetsById: {
                    w1: {
                        widget_id: 'w1',
                        kind: 'kpi',
                        title: 'Total Revenue',
                        value: 4200,
                        label: 'USD',
                    },
                },
                skillActivations: [],
                terminalReason: null,
            },
        ];

        render(
            <LanguageProvider>
                <PreviewProvider>
                    <AgentTurn
                        turnKey="turn-err"
                        agents={agents}
                        running={false}
                        startedAt={0}
                        currentSessionId="s1"
                        toolLabel={(tool) => tool.name}
                        skillLabel={(skill) => skill.name}
                    />
                </PreviewProvider>
            </LanguageProvider>,
        );

        const alert = screen.getByRole('alert');
        expect(alert).toHaveTextContent('Unable to display this block');
        expect(alert).toHaveTextContent('Markdown parse crash');

        // Sibling widget in the same turn remains mounted and readable.
        expect(screen.getByText('Total Revenue')).toBeInTheDocument();
        expect(screen.getByText('4200')).toBeInTheDocument();

        // Recover via inline Retry button.
        failMarkdown = false;
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        expect(screen.getByText('BROKEN_MD content')).toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
});
