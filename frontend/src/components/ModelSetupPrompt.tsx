import React from 'react';
import { KeyRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useLanguage } from '../context/LanguageContext';

/** The runtime refuses to start an agent session without a model profile. */
export function isModelNotConfiguredError(error: unknown): boolean {
    if (error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'LLM_NOT_CONFIGURED') {
        return true;
    }
    const message = error instanceof Error ? error.message : String(error ?? '');
    return message.includes('LLM_NOT_CONFIGURED');
}

export interface SetupPromptProps {
    /** Steps still missing, model and database. */
    remaining: number;
    /** What the first missing step is, so the hint names it. */
    next: 'model' | 'database';
    onConfigure: () => void;
}

/** A thin amber strip above the workspace while setup is unfinished. */
export const SetupPrompt: React.FC<SetupPromptProps> = ({ remaining, next, onConfigure }) => {
    const { t } = useLanguage();
    return (
        <div className="flex min-h-[38px] flex-none items-center justify-between gap-3.5 border-b border-warning/15 bg-warning-soft/90 px-[18px] py-[7px] text-[0.8rem] text-warning max-[720px]:gap-2.5 max-[720px]:px-3" role="status">
            <div className="inline-flex min-w-0 flex-1 items-center gap-2 overflow-hidden max-[720px]:flex-wrap max-[720px]:gap-y-0.5 [&>span]:whitespace-nowrap">
                <KeyRound size={17} aria-hidden="true" />
                <strong>{t(remaining === 1 ? 'setup.remainingOne' : 'setup.remainingOther').replace('{count}', String(remaining))}</strong>
                <span className="truncate text-current opacity-72 max-[720px]:max-w-full max-[720px]:basis-full max-[720px]:pl-[25px] max-[720px]:whitespace-normal">{t(`setup.next.${next}`)}</span>
            </div>
            <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-auto border-current bg-transparent px-[9px] py-[5px] font-medium text-inherit shadow-none hover:border-current hover:bg-warning/10 hover:text-inherit"
                onClick={onConfigure}
            >
                <span>{t(`setup.action.${next}`)}</span>
            </Button>
        </div>
    );
};
