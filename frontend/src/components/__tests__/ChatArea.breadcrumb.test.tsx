import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { useState } from 'react';

const sessionNames = vi.hoisted(() => ({
    taskName: '华东区销售额趋势',
    sessionName: '华东区销售额趋势',
}));

vi.mock('../../api/runtime-client', () => ({
    answerClarificationViaRuntime: vi.fn(),
    steerAgentViaRuntime: vi.fn(),
    stopAgentViaRuntime: vi.fn(),
    getTranscriptViaRuntime: vi.fn(async () => []),
    getSessionRunStateViaRuntime: vi.fn(async () => ({ inProgressRun: null, pendingClarification: null, eventSequence: 0 })),
    getSessionStateViaRuntime: vi.fn(async () => ({ messages: [], inProgressRun: null, pendingClarification: null, eventSequence: 0 })),
}));

vi.mock('../../api/chat-events', () => ({
    attachRunViaRuntime: vi.fn(),
    sendChatViaRuntime: vi.fn(),
}));

vi.mock('../../hooks/useSession', () => ({
    useSession: () => {
        const [attachedFiles, setAttachedFiles] = useState<string[]>([]);
        return {
            currentTask: { id: 'task-1', name: sessionNames.taskName },
            currentSession: { id: 'session-1', taskId: 'task-1', name: sessionNames.sessionName },
            currentTranscript: [],
            attachedFiles,
            setAttachedFiles,
            clearAttachedFiles: () => setAttachedFiles([]),
            setCurrentTranscript: vi.fn(),
            createSession: vi.fn(),
        };
    },
}));

import ChatArea from '../ChatArea';
import { LanguageProvider } from '../../context/LanguageContext';
import { PreviewProvider } from '../../context/PreviewContext';

describe('ChatArea breadcrumb deduplication', () => {
    beforeEach(() => {
        Element.prototype.scrollTo = vi.fn();
        Element.prototype.scrollIntoView = vi.fn();
    });

    it('renders the title once when task and session names match', () => {
        sessionNames.taskName = '华东区销售额趋势';
        sessionNames.sessionName = '华东区销售额趋势';

        render(<LanguageProvider><PreviewProvider><ChatArea /></PreviewProvider></LanguageProvider>);

        expect(screen.getAllByText('华东区销售额趋势')).toHaveLength(1);
    });

    it('renders both task and session titles when they differ', () => {
        sessionNames.taskName = '季度复盘';
        sessionNames.sessionName = '华南区收入分析';

        render(<LanguageProvider><PreviewProvider><ChatArea /></PreviewProvider></LanguageProvider>);

        expect(screen.getByText('季度复盘')).toBeInTheDocument();
        expect(screen.getByText('华南区收入分析')).toBeInTheDocument();
    });
});
