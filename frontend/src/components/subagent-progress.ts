import type { SubagentChildProgress } from '@data-agent/contracts';

function formatElapsed(ms: number): string {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    return `${minutes}m${String(seconds % 60).padStart(2, '0')}s`;
}

/** Plain-language progress line for a delegated step, without raw subagent telemetry. */
export function formatSubagentLine(child: SubagentChildProgress, now: number, t: (key: string) => string): string {
    const elapsed = formatElapsed((child.endedAt ?? now) - child.startedAt);
    const name = child.task?.trim() || child.key;
    const statusKey = `chat.subagentStatus.${child.status}`;
    const resolvedStatus = t(statusKey);
    const statusLabel = resolvedStatus === statusKey ? t('chat.subagentStatus.failed') : resolvedStatus;
    const status = child.output === 'pending'
        ? t('chat.subagentOutputPending')
        : child.output === 'produced'
            ? t('chat.subagentOutputProduced')
            : t('chat.subagentOutputNone').replace('{status}', statusLabel);
    return t('chat.subagentLine')
        .replace('{name}', name)
        .replace('{status}', status)
        .replace('{elapsed}', elapsed);
}
