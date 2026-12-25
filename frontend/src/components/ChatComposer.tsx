import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Database, Loader2, Paperclip, Send, Sparkles, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { formatTemplate, useLanguage } from '../context/LanguageContext';

/** The send / stop button: grey while empty, ink when there is something to send, red while a run can be stopped. */
export function sendButton(state: 'idle' | 'ready' | 'stop', size = 'size-9 rounded-xl'): string {
    const tone = state === 'ready'
        ? 'bg-foreground text-primary-foreground shadow-composer pointer-fine:enabled:hover:-translate-y-px pointer-fine:enabled:hover:bg-foreground'
        : state === 'stop'
            ? 'bg-destructive-soft text-destructive pointer-fine:enabled:hover:bg-destructive-border'
            : 'bg-muted text-border-strong';
    return `inline-flex ${size} shrink-0 cursor-pointer items-center justify-center border-0 transition-[background-color,color,box-shadow,transform] disabled:cursor-not-allowed disabled:opacity-58 enabled:active:scale-[0.97] motion-reduce:transition-none motion-reduce:enabled:active:scale-100 ${tone}`;
}

export interface ChatComposerHandle {
    setDraft: (value: string, options?: { focus?: boolean }) => void;
    clear: () => void;
    focus: () => void;
}

interface ChatComposerProps {
    isStreaming: boolean;
    isUploading: boolean;
    clarificationLocked: boolean;
    setupLocked: boolean;
    onSend: (content: string) => void | Promise<void>;
    onStop: () => void | Promise<void>;
    onUploadFiles: (files: File[]) => void | Promise<void>;
    modelLabel?: string;
    databaseLabel?: string;
    sessionStatusLabel?: string;
    messageCount?: number;
    onOpenModelSettings?: () => void;
    onOpenDatabaseSettings?: () => void;
}

const ChatComposerInner = forwardRef<ChatComposerHandle, ChatComposerProps>(({
    isStreaming,
    isUploading,
    clarificationLocked,
    setupLocked,
    onSend,
    onStop,
    onUploadFiles,
    modelLabel,
    databaseLabel,
    sessionStatusLabel,
    messageCount,
    onOpenModelSettings,
    onOpenDatabaseSettings,
}, ref) => {
    const { t } = useLanguage();
    const [inputValue, setInputValue] = useState('');
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const mainComposerLocked = clarificationLocked || setupLocked;

    useImperativeHandle(ref, () => ({
        setDraft(value: string, options?: { focus?: boolean }) {
            setInputValue(value);
            if (options?.focus) {
                textareaRef.current?.focus();
            }
        },
        clear() {
            setInputValue('');
        },
        focus() {
            textareaRef.current?.focus();
        },
    }), []);

    useEffect(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        textarea.style.height = '0px';
        const nextHeight = Math.min(textarea.scrollHeight, 160);
        textarea.style.height = `${Math.max(nextHeight, 40)}px`;
    }, [inputValue]);

    const showStopButton = isStreaming && (mainComposerLocked || !inputValue.trim());

    const handleUploadClick = () => {
        fileInputRef.current?.click();
    };

    const handleUploadChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const files = event.target.files ? Array.from(event.target.files) : [];
        event.target.value = '';
        await onUploadFiles(files);
    };

    const handlePrimaryAction = async () => {
        if (showStopButton) {
            await onStop();
            return;
        }
        if (mainComposerLocked) return;
        if (!inputValue.trim()) return;
        const draft = inputValue;
        setInputValue('');
        await onSend(draft);
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (mainComposerLocked) return;
        // Enter that confirms an IME candidate (pinyin and the like) is not a send.
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (inputValue.trim()) {
                const draft = inputValue;
                setInputValue('');
                void onSend(draft);
            }
        }
    };

    const showFooter = Boolean(
        modelLabel
        || databaseLabel
        || sessionStatusLabel
        || typeof messageCount === 'number'
    );
    const formattedMessageCount = typeof messageCount === 'number'
        ? formatTemplate(
            messageCount === 1 ? t('chat.messageCountOne') : t('chat.messageCountOther'),
            { count: String(messageCount) },
        )
        : undefined;
    const footerStatusSummary = sessionStatusLabel && formattedMessageCount
        ? formatTemplate(t('chat.footerStatusSummary'), {
            status: sessionStatusLabel,
            messages: formattedMessageCount,
        })
        : sessionStatusLabel ?? formattedMessageCount;

    return (
        <div className="flex flex-col">
            <div className={`relative flex min-h-14 items-end gap-2 rounded-xl border border-border px-3 py-2 shadow-none transition-[border-color,box-shadow,transform] focus-within:border-brand/36 focus-within:shadow-[var(--shadow-ring)] motion-reduce:transition-none ${setupLocked ? 'cursor-not-allowed bg-muted/70' : 'bg-background'}`}>
                <Input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    hidden
                    onChange={handleUploadChange}
                />
                <Button
                    type="button"
                    variant="unstyled"
                    size="none"
                    className="inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-xl border-0 bg-transparent text-muted-foreground transition-[background-color,color,box-shadow,transform] disabled:cursor-not-allowed disabled:opacity-58 enabled:active:scale-[0.97] motion-reduce:transition-none motion-reduce:enabled:active:scale-100 pointer-fine:enabled:hover:bg-warm-tint-subtle pointer-fine:enabled:hover:text-foreground"
                    onClick={handleUploadClick}
                    disabled={isUploading || isStreaming || mainComposerLocked}
                    title={t('chat.uploadTooltip')}
                    aria-label={t('chat.uploadTooltip')}
                >
                    {isUploading ? <Loader2 size={18} className="animate-spin" /> : <Paperclip size={18} />}
                </Button>
                <Textarea
                    ref={textareaRef}
                    className="max-h-40 min-h-10 flex-1 resize-none overflow-y-auto rounded-none border-0 bg-transparent px-1 py-2 text-ui-md leading-normal wrap-anywhere whitespace-pre-wrap text-foreground shadow-none outline-none placeholder:text-muted-foreground focus-visible:border-transparent focus-visible:ring-0 disabled:cursor-not-allowed disabled:opacity-60"
                    aria-label={t('chat.composerLabel')}
                    placeholder={clarificationLocked ? t('chat.clarificationLockedPlaceholder') : setupLocked ? t('chat.setupLockedPlaceholder') : isStreaming ? t('chat.steerPlaceholder') : t('chat.placeholder')}
                    value={inputValue}
                    onChange={(e) => setInputValue(e.target.value)}
                    onKeyDown={handleKeyDown}
                    onPaste={(event) => {
                        // Only a pure file paste becomes an upload. Spreadsheet copies carry text plus a
                        // bitmap and must paste as text; while uploads are blocked, let the paste through.
                        const clipboard = event.clipboardData;
                        if (!clipboard?.files?.length || clipboard.getData('text/plain')) return;
                        if (isUploading || isStreaming || mainComposerLocked) return;
                        event.preventDefault();
                        void onUploadFiles(Array.from(clipboard.files));
                    }}
                    disabled={mainComposerLocked}
                    rows={1}
                />
                <Button
                    type="button"
                    variant="unstyled"
                    size="none"
                    className={sendButton(showStopButton ? 'stop' : !mainComposerLocked && inputValue.trim() ? 'ready' : 'idle')}
                    onClick={() => void handlePrimaryAction()}
                    disabled={isUploading || (mainComposerLocked ? !isStreaming : (!isStreaming && !inputValue.trim()))}
                    title={showStopButton ? t('chat.stop') : t('chat.send')}
                    aria-label={showStopButton ? t('chat.stop') : t('chat.send')}
                >
                    {showStopButton ? <Square size={18} /> : <Send size={18} />}
                </Button>
            </div>
            {showFooter && (
                <div
                    data-slot="composer-status-footer"
                    className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-1 text-xs text-muted-foreground"
                >
                    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
                        {modelLabel && (
                            <Button
                                type="button"
                                variant="unstyled"
                                size="none"
                                onClick={onOpenModelSettings}
                                aria-label={formatTemplate(t('chat.activeModelAria'), { name: modelLabel })}
                                title={modelLabel}
                                className="inline-flex max-w-[220px] min-w-0 cursor-pointer items-center gap-1.5 rounded-sm border-0 bg-transparent p-0 text-xs text-muted-foreground transition-colors hover:text-body-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand max-[480px]:max-w-[140px]"
                            >
                                <Sparkles size={13} className="shrink-0" aria-hidden="true" />
                                <span className="min-w-0 truncate">{modelLabel}</span>
                            </Button>
                        )}
                        {databaseLabel && (
                            <Button
                                type="button"
                                variant="unstyled"
                                size="none"
                                onClick={onOpenDatabaseSettings}
                                aria-label={formatTemplate(t('chat.activeDatabaseAria'), { name: databaseLabel })}
                                title={databaseLabel}
                                className="inline-flex max-w-[220px] min-w-0 cursor-pointer items-center gap-1.5 rounded-sm border-0 bg-transparent p-0 text-xs text-muted-foreground transition-colors hover:text-body-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand max-[480px]:max-w-[140px]"
                            >
                                <Database size={13} className="shrink-0" aria-hidden="true" />
                                <span className="min-w-0 truncate">{databaseLabel}</span>
                            </Button>
                        )}
                    </div>
                    {footerStatusSummary && (
                        <div className="shrink-0 text-muted-foreground">
                            {footerStatusSummary}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
});

ChatComposerInner.displayName = 'ChatComposer';

const ChatComposer = React.memo(ChatComposerInner);

export default ChatComposer;
