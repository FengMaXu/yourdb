import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AGENT_BODY, AGENT_ROW, MESSAGE_COLUMN } from './chat-styles';
import { MARKDOWN_ANSWER, MARKDOWN_DOCUMENT } from './markdown-styles';
import type { WidgetSpec } from '../api/client';
import { useLanguage } from '../context/LanguageContext';
import { formatDuration, formatMessageTime, splitTurn, type TraceStep, type TurnAgentLike } from '../utils/agent-turns';
import AgentMarkdown from './AgentMarkdown';
import BasisDisclosureFooter from './common/BasisDisclosureFooter';
import ErrorBoundary from './common/ErrorBoundary';
import WidgetRenderer from './widgets/WidgetRenderer';
import SubagentProgressLines from './SubagentProgressLines';
import { Check, ChevronRight, Copy, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceTitle } from '@/components/ui/trace';
import { cn } from '@/lib/utils';
import { subagentChildrenOf, type ToolCallState } from './tool-event-state';
import { type ToolPanelFocusTarget } from './ToolPanel';
import { countAssumedPaths, extractBasisAudit, formatDisclosureHeadline, isBasisAuditVerified, type ToolData } from './tool-audit';

export interface TurnAgentMessage extends TurnAgentLike {
    messageId: string;
    toolCallsById: Record<string, ToolCallState>;
    widgetsById: Record<string, WidgetSpec>;
    skillActivations: Array<{ name: string; source?: string; command_text?: string; location?: string }>;
}

interface AgentTurnProps<A extends TurnAgentMessage> {
    agents: A[];
    turnKey?: string;
    /** The run answering this turn is still going. */
    running: boolean;
    startedAt?: number;
    currentSessionId: string;
    /** Shown under the turn: the event stream is reconnecting or down, or the run was interrupted. */
    connectionNotice?: string;
    toolLabel: (tool: ToolCallState) => string;
    skillLabel: (skill: A['skillActivations'][number]) => string;
    onOpenToolPanel?: (target?: Omit<ToolPanelFocusTarget, 'seq'>) => void;
    onRetry?: () => void;
}

/** A step of the process: a small dot, a label, sometimes a chevron. */
const ROW = 'group/row flex w-fit max-w-full cursor-default list-none items-center gap-2 rounded-md border-0 bg-transparent px-2 py-[3px] text-left text-ui-base leading-[1.5] text-muted-foreground [font-family:inherit] transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand motion-reduce:transition-none [&::-webkit-details-marker]:hidden';
/** A step that opens something: a pointer and a hover ground. */
const ROW_ACTION = 'cursor-pointer hover:bg-muted hover:text-foreground';
const LABEL = 'min-w-0 truncate';
const ROW_CHEVRON = 'flex-none text-faint opacity-0 transition-[opacity,transform] group-hover/row:opacity-100 group-focus-visible/row:opacity-100 motion-reduce:transition-none';
const STEP = 'min-w-0 animate-trace-in motion-reduce:animate-none';
/** Live text: a light sweeps across it; plain under reduced motion. */
const SHIMMER = 'animate-trace-shimmer bg-[linear-gradient(90deg,var(--muted-foreground)_0%,var(--muted-foreground)_40%,var(--border-strong)_50%,var(--muted-foreground)_60%,var(--muted-foreground)_100%)] bg-[length:250%_100%] bg-clip-text text-transparent motion-reduce:animate-none motion-reduce:bg-none motion-reduce:text-muted-foreground';

/** A step's dot; a live one is accent and sends out a ring. */
function Dot({ live }: { live: boolean }) {
    return (
        <span
            className={cn(
                'relative size-[5px] flex-none rounded-full bg-current',
                live ? "bg-brand opacity-100 after:absolute after:inset-0 after:animate-trace-pulse after:rounded-[inherit] after:bg-inherit after:content-[''] motion-reduce:after:animate-none" : 'opacity-55',
            )}
            aria-hidden="true"
        />
    );
}

/** Quiet text actions under an answer (copy, retry): no frame until hovered. */
const TURN_ACTION = '-ml-1.5 inline-flex cursor-pointer items-center gap-1 rounded-md border border-transparent bg-transparent px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:border-border hover:bg-paper hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand motion-reduce:transition-none';

/** Live elapsed-time readout for a turn; keeps the 1-second timer isolated from the turn body. */
const TurnElapsedDuration: React.FC<{
    running: boolean;
    startedAt?: number;
    endedAt?: number;
    lang: 'zh' | 'en';
}> = ({ running, startedAt, endedAt, lang }) => {
    const [now, setNow] = useState(() => Date.now());

    useEffect(() => {
        if (!running) return undefined;
        setNow(Date.now());
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [running]);

    const effectiveEndedAt = running ? now : endedAt;
    const duration = startedAt !== undefined && effectiveEndedAt !== undefined && effectiveEndedAt >= startedAt
        ? formatDuration(effectiveEndedAt - startedAt, lang)
        : undefined;

    return duration ? <span>{duration}</span> : null;
};

/**
 * One answer from the agent: the process it went through (thoughts, tool calls,
 * remarks along the way), open while it runs and folded to one line when it is
 * done, followed by the result: its final text and every chart or table it made.
 */
function AgentTurn<A extends TurnAgentMessage>({ agents, turnKey, running, startedAt, currentSessionId, connectionNotice, toolLabel, skillLabel, onOpenToolPanel, onRetry }: AgentTurnProps<A>) {
    const { t, language } = useLanguage();
    const lang = language === 'en' ? 'en' : 'zh';
    const { steps, result, resultText } = useMemo(() => splitTurn(agents), [agents]);
    const widgets = useMemo(() => agents.flatMap((agent) => Object.values(agent.widgetsById)), [agents]);
    const lastAgent = agents[agents.length - 1];
    const [copiedAnswer, setCopiedAnswer] = useState(false);

    const turnTools = useMemo<ToolData[]>(() => agents.flatMap((agent) => (
        Object.values(agent.toolCallsById).map((tool) => ({
            toolCallId: tool.toolCallId,
            messageId: agent.messageId,
            turnKey,
            name: tool.name,
            args: tool.arguments,
            result: tool.result,
            details: tool.details,
            status: tool.status,
            widgetId: tool.widgetId,
            widget: tool.widgetId ? agent.widgetsById[tool.widgetId] : undefined,
        }))
    )), [agents, turnKey]);
    const turnAudit = useMemo(() => extractBasisAudit(turnTools, lang === 'en'), [turnTools, lang]);
    const turnVerified = isBasisAuditVerified(turnAudit);

    const visibleSteps = useMemo(() => steps.filter((step) => !(
        step.kind === 'tool'
        && step.tool.name === 'show_widget'
        && step.tool.status === 'done'
        && !step.tool.isError
    )), [steps]);

    // Open while running, folded once done; a click by the user wins from then on.
    const [userOpen, setUserOpen] = useState<boolean | null>(null);
    const open = userOpen ?? running;

    // Record the moment the turn finished so the headline freezes once done.
    const [finishedAt, setFinishedAt] = useState<number | undefined>();
    const wasRunning = useRef(running);
    useEffect(() => {
        if (wasRunning.current && !running) setFinishedAt(Date.now());
        wasRunning.current = running;
    }, [running]);

    const lastTimestamp = useMemo(() => agents.reduce<number | undefined>((latest, agent) => (
        agent.timestamp !== undefined && (latest === undefined || agent.timestamp > latest) ? agent.timestamp : latest
    ), undefined), [agents]);
    const endedAt = finishedAt ?? lastTimestamp;
    const footerTime = formatMessageTime(endedAt);

    const thoughts = visibleSteps.filter((step) => step.kind === 'thought').length;
    const tools = visibleSteps.filter((step) => step.kind === 'tool').length;
    const failed = steps.some((step) => step.kind === 'tool' && step.tool.status === 'error');
    const summaryParts = [
        thoughts > 0 ? t('trace.thoughtCount').replace('{n}', String(thoughts)) : '',
        tools > 0 ? t('trace.toolCount').replace('{n}', String(tools)) : '',
    ].filter(Boolean);
    const hasProcess = visibleSteps.length > 0 || (running && !resultText);
    const bodyId = `trace-${lastAgent?.id ?? 'pending'}`;
    const answerBody = resultText;
    // Three places, three questions: the answer says what the result is (and what could
    // mislead), the footer says whether to trust it, the Basis panel says how it was defined.
    // So the footer never restates the definition — only trust state and check findings.
    const hasAuditBasis = turnAudit.specItems.length > 0 || Boolean(turnAudit.publicationReceipt) || Boolean(turnAudit.sqlText);
    const showFooter = !running && Boolean(resultText) && hasAuditBasis;
    const footerDisclosure = formatDisclosureHeadline(turnAudit, lang === 'en');
    // Counted like the chart counts it: from the receipt when there is one.
    const assumedCount = turnAudit.publicationReceipt
        ? countAssumedPaths(turnAudit.publicationReceipt.notes)
        : turnAudit.specItems.filter((item) => item.status === 'assumed').length;
    const assumedClauses = turnAudit.specItems
        .filter((item) => item.status === 'assumed')
        .map((item) => item.label);

    const renderStep = (step: TraceStep<A>, index: number) => {
        const live = running && index === visibleSteps.length - 1;
        if (step.kind === 'thought') {
            return (
                <li key={step.key} className={STEP}>
                    <details className="group/thought" open={live || undefined}>
                        <summary className={cn(ROW, ROW_ACTION)}>
                            <Dot live={live} />
                            <span className={cn(LABEL, live && SHIMMER)}>{live ? t('trace.thinking') : t('trace.thought')}</span>
                            <ChevronRight size={13} className={cn(ROW_CHEVRON, 'group-open/thought:rotate-90 group-open/thought:opacity-100')} aria-hidden="true" />
                        </summary>
                        <div className="mt-0.5 mr-0 mb-1.5 ml-[21px] max-h-[260px] overflow-y-auto rounded-md bg-paper px-3 py-2 text-ui-sm leading-[1.65] wrap-anywhere whitespace-pre-wrap text-body">{step.text}</div>
                    </details>
                </li>
            );
        }
        if (step.kind === 'note') {
            return (
                <li key={step.key} className={STEP}>
                    {/* The note's own tight spacing outranks the document spacing ([&&…] doubles the class). */}
                    <div className={`py-0.5 pr-2 pl-[21px] text-ui-base leading-[1.65] text-body [&&_:is(ol,p,ul)]:mt-0 [&&_:is(ol,p,ul)]:mb-1 ${MARKDOWN_DOCUMENT}`}>
                        <ErrorBoundary level="widget" resetKeys={[step.key, step.text]}>
                            <AgentMarkdown currentSessionId={currentSessionId}>{step.text}</AgentMarkdown>
                        </ErrorBoundary>
                    </div>
                </li>
            );
        }
        if (step.kind === 'tool') {
            const label = toolLabel(step.tool);
            const toolLive = step.tool.status !== 'done' && step.tool.status !== 'error' && running;
            return (
                <li key={step.key} className={STEP}>
                    <Button
                        type="button"
                        variant="unstyled"
                        size="none"
                        className={cn(ROW, onOpenToolPanel && ROW_ACTION, step.tool.status === 'error' && 'text-destructive')}
                        onClick={() => onOpenToolPanel?.({ turnKey, messageId: step.agent.messageId, toolCallId: step.tool.toolCallId, tab: 'trace' })}
                        disabled={!onOpenToolPanel}
                        aria-label={label}
                    >
                        <Dot live={toolLive} />
                        <span className={cn(LABEL, toolLive && SHIMMER)}>{label}</span>
                        {onOpenToolPanel && <ChevronRight size={13} className={ROW_CHEVRON} aria-hidden="true" />}
                    </Button>
                    <SubagentProgressLines progress={subagentChildrenOf(step.tool)} />
                </li>
            );
        }
        return (
            <li key={step.key} className={STEP}>
                <div className={ROW}>
                    <Dot live={false} />
                    <span className={LABEL}>{skillLabel(step.skill)}</span>
                </div>
            </li>
        );
    };

    return (
        <div className={AGENT_ROW}>
            <div className={MESSAGE_COLUMN}>
                {hasProcess && (
                    <Trace className="mb-1.5 gap-0">
                        <TraceCollapsible open={open} onOpenChange={(next) => setUserOpen(next)}>
                            <TraceCollapsibleTrigger
                                trailing={<TurnElapsedDuration running={running} startedAt={startedAt} endedAt={endedAt} lang={lang} />}
                                className="rounded-md border-0 bg-transparent px-0 py-1.5 text-ui-sm leading-[1.4] text-muted-foreground [font-family:inherit] hover:text-foreground focus-visible:ring-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand motion-reduce:transition-none [&_[data-slot=trace-icon]]:ml-0 [&_[data-slot=trace-icon]]:size-3.5 [&_[data-slot=trace-icon]]:text-faint motion-reduce:[&_[data-slot=trace-icon]]:transition-none"
                            >
                                {running ? (
                                    <>
                                        <Dot live />
                                        <TraceTitle className={cn('shrink-0 overflow-visible font-[550] whitespace-nowrap', SHIMMER)}>
                                            {t('trace.working')}
                                        </TraceTitle>
                                        {summaryParts.length > 0 && (
                                            <span className={cn('truncate', failed ? 'text-destructive' : 'text-faint')}>
                                                {summaryParts.join(' · ')}
                                            </span>
                                        )}
                                    </>
                                ) : (
                                    <TraceTitle className={cn('font-medium', failed && 'text-destructive')}>
                                        {summaryParts.length > 0 ? summaryParts.join(' · ') : t('trace.process')}
                                    </TraceTitle>
                                )}
                            </TraceCollapsibleTrigger>
                            <TraceCollapsibleContent id={bodyId} className="m-0 border-l-0 p-0 leading-normal text-inherit motion-reduce:transition-none">
                                {visibleSteps.length > 0 ? (
                                    <ol className="mt-1 mr-0 mb-1.5 ml-[3px] grid list-none gap-px border-l border-border py-0 pr-0 pl-2.5">{visibleSteps.map(renderStep)}</ol>
                                ) : (
                                    <div className={ROW}><Dot live /><span className={cn(LABEL, SHIMMER)}>{t('trace.thinking')}</span></div>
                                )}
                            </TraceCollapsibleContent>
                        </TraceCollapsible>
                    </Trace>
                )}

                {answerBody && (
                    <div className={`${AGENT_BODY} animate-trace-in [animation-duration:320ms] motion-reduce:animate-none ${MARKDOWN_ANSWER}`}>
                        <ErrorBoundary level="widget" resetKeys={[turnKey, answerBody]}>
                            <AgentMarkdown currentSessionId={currentSessionId}>{answerBody}</AgentMarkdown>
                        </ErrorBoundary>
                    </div>
                )}

                {widgets.map((widget) => (
                    <WidgetRenderer key={widget.tool_call_id || widget.widget_id} widget={widget} currentSessionId={currentSessionId} />
                ))}

                {showFooter && (
                    <BasisDisclosureFooter
                        disclosure={footerDisclosure}
                        assumedCount={assumedCount}
                        assumedClauses={assumedClauses}
                        onOpenAudit={onOpenToolPanel ? () => onOpenToolPanel({ turnKey, messageId: lastAgent?.messageId, tab: 'basis' }) : undefined}
                        verified={turnVerified}
                    />
                )}

                <div
                    role="status"
                    aria-live="polite"
                    className={lastAgent?.retryNotice ? 'mt-1 inline-flex items-center gap-2 text-sm leading-[1.5] text-body' : 'sr-only'}
                >
                    {lastAgent?.retryNotice ? <span>{lastAgent.retryNotice}</span> : null}
                </div>
                <div
                    role="status"
                    aria-live="polite"
                    className={connectionNotice ? 'mt-1 inline-flex items-center gap-2 text-sm leading-[1.5] text-body' : 'sr-only'}
                >
                    {connectionNotice ? <span>{connectionNotice}</span> : null}
                </div>
                <div
                    role="status"
                    aria-live="polite"
                    className={result === undefined && !running && !hasProcess && lastAgent?.statusNotice ? 'mt-1 inline-flex items-center gap-2 text-sm leading-[1.5] text-body' : 'sr-only'}
                >
                    {result === undefined && !running && !hasProcess && lastAgent?.statusNotice ? <span>{lastAgent.statusNotice}</span> : null}
                </div>

                {!running && (resultText || failed || lastAgent?.terminalReason === 'error' || Boolean(connectionNotice)) && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                        {resultText && (
                            <>
                                <Button
                                    type="button"
                                    variant="unstyled"
                                    size="none"
                                    onClick={() => {
                                        void navigator.clipboard.writeText(resultText).then(() => {
                                            setCopiedAnswer(true);
                                            setTimeout(() => setCopiedAnswer(false), 2000);
                                        });
                                    }}
                                    className={TURN_ACTION}
                                    aria-label={copiedAnswer ? t('chat.copiedAnswer') : t('chat.copyAnswer')}
                                >
                                    {copiedAnswer ? <Check size={13} className="text-success" aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                                    <span>{copiedAnswer ? t('chat.copiedAnswer') : t('chat.copyAnswer')}</span>
                                </Button>
                                <span role="status" aria-live="polite" className="sr-only">
                                    {copiedAnswer ? t('chat.copiedAnswer') : ''}
                                </span>
                            </>
                        )}
                        {onRetry && (lastAgent?.terminalReason === 'error' || Boolean(connectionNotice) || (failed && !resultText)) && (
                            <Button
                                type="button"
                                variant="unstyled"
                                size="none"
                                onClick={onRetry}
                                className={TURN_ACTION}
                            >
                                <RotateCcw size={13} aria-hidden="true" />
                                <span>{t('chat.retryTurn')}</span>
                            </Button>
                        )}
                        {footerTime && (
                            <time
                                dateTime={new Date(endedAt!).toISOString()}
                                className="text-xs leading-none text-muted-foreground tabular-nums"
                            >
                                {footerTime}
                            </time>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}

export default React.memo(AgentTurn) as typeof AgentTurn;
