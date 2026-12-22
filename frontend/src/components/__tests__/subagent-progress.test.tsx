import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { SubagentChildProgress } from '@data-agent/contracts';
import { mapRuntimeEvent } from '../../api/chat-events';
import { formatSubagentLine } from '../subagent-progress';
import { subagentChildrenOf, mergeToolResultState, type ToolCallState } from '../tool-event-state';
import SubagentProgressLines from '../SubagentProgressLines';
import { LanguageProvider } from '../../context/LanguageContext';

const zh: Record<string, string> = {
    'chat.subagentLine': '{name} · {status} · {elapsed}',
    'chat.subagentOutputPending': '进行中',
    'chat.subagentOutputProduced': '已完成',
    'chat.subagentOutputNone': '{status}',
    'chat.subagentStatus.timed_out': '超时',
    'chat.subagentStatus.budget_exhausted': '已达步骤上限',
    'chat.subagentStatus.abort_unconfirmed': '提前中止',
    'chat.subagentStatus.invalid_output': '未能完成汇总',
};
const en: Record<string, string> = {
    'chat.subagentLine': '{name} · {status} · {elapsed}',
    'chat.subagentOutputPending': 'Working',
    'chat.subagentOutputProduced': 'Done',
    'chat.subagentOutputNone': '{status}',
    'chat.subagentStatus.timed_out': 'Timed out',
    'chat.subagentStatus.budget_exhausted': 'Reached step limit',
    'chat.subagentStatus.abort_unconfirmed': 'Stopped early',
    'chat.subagentStatus.invalid_output': 'Could not finish summary',
};
const tZh = (key: string) => zh[key] ?? key;
const tEn = (key: string) => en[key] ?? key;

const running: SubagentChildProgress = { key: 'schema', role: 'explorer', task: '列出 orders 的列', currentTool: 'describe_table', toolCalls: 3, startedAt: 10_000, status: 'running', output: 'pending' };

describe('subagent progress presentation', () => {
    it('formats one child in plain business language without raw telemetry, ticking while running and frozen once ended', () => {
        const activeLine = formatSubagentLine(running, 22_500, tZh);
        expect(activeLine).toBe('列出 orders 的列 · 进行中 · 12s');
        expect(activeLine).not.toContain('subagent');
        expect(activeLine).not.toContain('describe_table');
        expect(formatSubagentLine({ ...running, status: 'completed', output: 'produced', endedAt: 75_000 }, 999_999, tZh)).toBe('列出 orders 的列 · 已完成 · 1m05s');
        expect(formatSubagentLine({ ...running, status: 'timed_out', output: 'none', endedAt: 20_000 }, 30_000, tZh)).toBe('列出 orders 的列 · 超时 · 10s');
        expect(formatSubagentLine({ ...running, status: 'budget_exhausted', output: 'none', endedAt: 20_000 }, 30_000, tEn)).toBe('列出 orders 的列 · Reached step limit · 10s');
        expect(formatSubagentLine({ ...running, status: 'abort_unconfirmed', output: 'none', endedAt: 20_000 }, 30_000, tEn)).toBe('列出 orders 的列 · Stopped early · 10s');
        expect(formatSubagentLine({ ...running, status: 'invalid_output', output: 'none', endedAt: 20_000 }, 30_000, tEn)).toBe('列出 orders 的列 · Could not finish summary · 10s');
    });

    it('maps runtime tool progress to a subagent progress chat event', () => {
        const mapped = mapRuntimeEvent({ type: 'agent.tool_progress', toolCallId: 'call-1', toolName: 'subagent', progress: { kind: 'subagent', children: [running] } }, 'message-1');
        expect(mapped?.event).toEqual({ type: 'subagent_progress', message_id: 'message-1', tool_call_id: 'call-1', name: 'subagent', children: [running] });
    });

    it('prefers final progress stored with the outcomes, including after a restore', () => {
        const live: ToolCallState = { toolCallId: 'call-1', name: 'subagent', arguments: {}, status: 'running', subagentChildren: [running] };
        expect(subagentChildrenOf(live)).toEqual([running]);
        const final = { ...running, status: 'completed' as const, output: 'produced' as const, endedAt: 20_000 };
        const done = mergeToolResultState(live, { type: 'tool_result', message_id: 'message-1', tool_call_id: 'call-1', name: 'subagent', content: 'report', details: [{ key: 'schema', status: 'completed', progress: final }] });
        expect(subagentChildrenOf(done)).toEqual([final]);
        const restored: ToolCallState = { toolCallId: 'call-1', name: 'subagent', arguments: {}, status: 'done', details: [{ key: 'schema', status: 'completed', progress: final }] };
        expect(subagentChildrenOf(restored)).toEqual([final]);
        expect(subagentChildrenOf({ ...restored, details: [{ key: 'schema', status: 'completed' }] })).toEqual([]);
        expect(subagentChildrenOf({ ...live, name: 'query_database' })).toEqual([]);
    });

    it('renders one plain-language line per child without raw subagent prefix', () => {
        render(<LanguageProvider><SubagentProgressLines progress={[running, { ...running, key: 'values', task: '核查地区枚举值' }]} /></LanguageProvider>);
        expect(screen.getByText(/列出 orders 的列 · 进行中/)).toBeInTheDocument();
        expect(screen.getByText(/核查地区枚举值 · 进行中/)).toBeInTheDocument();
        expect(screen.queryByText(/subagent/i)).not.toBeInTheDocument();
    });
});
