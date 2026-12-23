export interface AgentMessageLike {
    content: string;
    transientContent: string;
    reasoningContent: string;
    toolCallsById: Record<string, unknown>;
    widgetsById: Record<string, unknown>;
    skillActivations: unknown[];
    terminalReason: 'completed' | 'stopped' | 'error' | null;
    retryNotice?: string;
    statusNotice?: string;
}

/**
 * Known backend runtime status prefixes that are stripped before rendering so
 * they never leak to the UI. Keep them in an annotated protocol list rather
 * than UI copy.
 */
const RUNTIME_IMMEDIATE_FEEDBACK_PREFIXES = [
    // eslint-disable-next-line no-restricted-syntax -- Backend runtime protocol prefix stripped before display, never rendered to UI.
    '收到，我正在分析请求并检索可用工具…',
] as const;

export const visibleAgentContent = (message: AgentMessageLike) => {
    const trimmed = message.content.trimStart();
    const matchedPrefix = RUNTIME_IMMEDIATE_FEEDBACK_PREFIXES.find((prefix) => trimmed.startsWith(prefix));
    const normalizedContent = matchedPrefix
        ? trimmed.slice(matchedPrefix.length).trimStart()
        : message.content;
    return normalizedContent || message.transientContent;
};

/**
 * An agent bubble is only empty when it has no user-visible or diagnostic
 * payload. In particular, tool-only turns must remain visible.
 */
export const isAgentMessageEmpty = (message: AgentMessageLike) => (
    visibleAgentContent(message).trim().length === 0 &&
    message.reasoningContent.trim().length === 0 &&
    Object.keys(message.toolCallsById).length === 0 &&
    Object.keys(message.widgetsById).length === 0 &&
    message.skillActivations.length === 0 &&
    message.terminalReason !== 'error' &&
    !message.retryNotice?.trim() &&
    !message.statusNotice?.trim()
);
