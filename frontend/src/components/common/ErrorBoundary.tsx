import React from 'react';
import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useLanguage } from '../../context/LanguageContext';

export type ErrorBoundaryLevel = 'page' | 'panel' | 'widget' | 'modal';

export interface ErrorBoundaryProps {
    children: React.ReactNode;
    level?: ErrorBoundaryLevel;
    resetKeys?: readonly unknown[];
    onReset?: () => void;
    onError?: (error: Error, errorInfo: React.ErrorInfo) => void;
    title?: string;
    description?: string;
    showReload?: boolean;
    className?: string;
}

interface ErrorBoundaryInnerProps extends ErrorBoundaryProps {
    t: (key: string) => string;
}

interface ErrorBoundaryState {
    hasError: boolean;
    error: Error | null;
}

function areResetKeysChanged(
    prevKeys: readonly unknown[] | undefined,
    nextKeys: readonly unknown[] | undefined,
): boolean {
    if (prevKeys === nextKeys) return false;
    if (!prevKeys || !nextKeys) return prevKeys !== nextKeys;
    if (prevKeys.length !== nextKeys.length) return true;
    for (let i = 0; i < prevKeys.length; i += 1) {
        if (!Object.is(prevKeys[i], nextKeys[i])) return true;
    }
    return false;
}

const LEVEL_COPY_KEYS: Record<ErrorBoundaryLevel, { title: string; description: string }> = {
    page: {
        title: 'errorBoundary.pageTitle',
        description: 'errorBoundary.pageDescription',
    },
    panel: {
        title: 'errorBoundary.panelTitle',
        description: 'errorBoundary.panelDescription',
    },
    widget: {
        title: 'errorBoundary.widgetTitle',
        description: 'errorBoundary.widgetDescription',
    },
    modal: {
        title: 'errorBoundary.modalTitle',
        description: 'errorBoundary.modalDescription',
    },
};

class ErrorBoundaryInner extends React.Component<ErrorBoundaryInnerProps, ErrorBoundaryState> {
    state: ErrorBoundaryState = {
        hasError: false,
        error: null,
    };

    static getDerivedStateFromError(error: Error): ErrorBoundaryState {
        return { hasError: true, error };
    }

    componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
        console.error(`[ErrorBoundary:${this.props.level ?? 'widget'}]`, error, errorInfo);
        this.props.onError?.(error, errorInfo);
    }

    componentDidUpdate(prevProps: ErrorBoundaryInnerProps): void {
        if (this.state.hasError && areResetKeysChanged(prevProps.resetKeys, this.props.resetKeys)) {
            this.resetErrorBoundary();
        }
    }

    resetErrorBoundary = (): void => {
        this.props.onReset?.();
        this.setState({ hasError: false, error: null });
    };

    handleReload = (): void => {
        if (typeof window !== 'undefined') {
            window.location.reload();
        }
    };

    render(): React.ReactNode {
        const { hasError, error } = this.state;
        if (!hasError) {
            return this.props.children;
        }

        const {
            level = 'widget',
            title,
            description,
            showReload = level === 'page',
            className,
            t,
        } = this.props;

        const copyKeys = LEVEL_COPY_KEYS[level];
        const heading = title ?? t(copyKeys.title);
        const body = description ?? t(copyKeys.description);
        const detail = error?.message?.trim() || '';

        const alertContent = (
            <Alert
                variant="destructive"
                className={cn(
                    level === 'widget'
                        ? 'p-3'
                        : 'w-full max-w-md border-destructive/30 bg-background p-5 shadow-sm',
                    className,
                )}
            >
                <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
                <AlertTitle className={cn(level !== 'widget' && 'text-[15px] font-semibold')}>
                    {heading}
                </AlertTitle>
                <AlertDescription className="mt-1 space-y-2.5 text-body">
                    <p className="m-0 text-[13px] leading-relaxed">{body}</p>
                    {detail && (
                        <p
                            className="m-0 rounded-md bg-muted/60 px-2.5 py-1.5 font-mono text-[12px] break-words text-destructive"
                            aria-label={t('errorBoundary.details')}
                        >
                            {detail}
                        </p>
                    )}
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={this.resetErrorBoundary}
                        >
                            <RotateCcw className="size-3.5" aria-hidden="true" />
                            <span>{t('errorBoundary.retry')}</span>
                        </Button>
                        {showReload && (
                            <Button
                                type="button"
                                variant="default"
                                size="sm"
                                onClick={this.handleReload}
                            >
                                <RefreshCw className="size-3.5" aria-hidden="true" />
                                <span>{t('errorBoundary.reload')}</span>
                            </Button>
                        )}
                    </div>
                </AlertDescription>
            </Alert>
        );

        if (level === 'page') {
            return (
                <div className="grid min-h-screen w-full place-items-center bg-paper p-6">
                    {alertContent}
                </div>
            );
        }

        if (level === 'panel') {
            return (
                <div className="flex h-full min-h-[240px] w-full flex-1 items-center justify-center p-6">
                    {alertContent}
                </div>
            );
        }

        if (level === 'modal') {
            return (
                <div className="grid min-h-full w-full place-items-center p-6">
                    {alertContent}
                </div>
            );
        }

        return alertContent;
    }
}

export const ErrorBoundary: React.FC<ErrorBoundaryProps> = (props) => {
    const { t } = useLanguage();
    return <ErrorBoundaryInner {...props} t={t} />;
};

export default ErrorBoundary;
