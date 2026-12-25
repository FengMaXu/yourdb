import React from 'react';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useLanguage } from '../../context/LanguageContext';

export interface BasisDisclosureNotice {
    code: string;
    field?: string;
    message: string;
}

export interface BasisDisclosureCheck {
    code: string;
    field: string;
    message: string;
}

export interface BasisDisclosureFooterProps {
    /** Primary basis content (plain text or rendered markdown from the caller). */
    basis?: React.ReactNode;
    /** Compiler presentation notices (e.g. null handling). */
    notices?: readonly BasisDisclosureNotice[];
    /** Semantic warning checks from ChartSpec compilation. */
    checks?: readonly BasisDisclosureCheck[];
    /** Model assumption disclosure text. */
    disclosure?: string;
    /** Fields whose semantics were declared by the model without business doc verification. */
    declaredFields?: readonly string[];
    /** Plain-language names of clauses assumed by the model. */
    assumedClauses?: readonly string[];
    /** Optional callback to open the right-hand Basis & Audit drawer (ToolPanel). */
    onOpenAudit?: () => void;
    /** Verified status label, defaults to true when no disclosures/declaredFields are present. */
    verified?: boolean;
    /** Clauses the model assumed; shown in the badge when known. */
    assumedCount?: number;
}

/**
 * Quiet, structured footnote bar for basis statements, semantic verification
 * status, and expandable compiler/assumption disclosures under answers and charts.
 */
const BasisDisclosureFooter: React.FC<BasisDisclosureFooterProps> = ({
    basis,
    notices = [],
    checks = [],
    disclosure,
    declaredFields = [],
    assumedClauses = [],
    onOpenAudit,
    verified = true,
    assumedCount,
}) => {
    const { t } = useLanguage();

    const assumptionPills = Array.from(new Set([...assumedClauses, ...declaredFields].map((item) => item.trim()).filter(Boolean)));
    const hasAssumptions = assumptionPills.length > 0 || (assumedCount ?? 0) > 0;
    // Missing data or a check finding is not an assumption; it still is not "verified".
    const needsAttention = !hasAssumptions && (!verified || Boolean(disclosure));
    const isVerified = verified && !hasAssumptions && !needsAttention;
    // A single disclosure line with nothing else to fold reads inline, beside the badge.
    const inlineDisclosure = !basis && notices.length === 0 && checks.length === 0 && declaredFields.length === 0 ? disclosure : undefined;
    const hasDetails = notices.length > 0 || checks.length > 0 || (Boolean(disclosure) && !inlineDisclosure) || declaredFields.length > 0;

    if (!basis && !hasDetails && !inlineDisclosure && assumptionPills.length === 0 && !onOpenAudit) {
        return null;
    }

    return (
        <div
            data-slot="basis-disclosure-footer"
            className="mt-3 rounded-xl border border-border bg-paper/85 px-3.5 py-2.5 text-xs leading-[1.6] text-body"
        >
            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1.5">
                <div className="order-1 flex shrink-0 items-center gap-2">
                    <span className="shrink-0 text-caption font-semibold tracking-[0.01em] text-muted-foreground">
                        {t('audit.footer.dataBasis')}
                    </span>
                    {hasAssumptions || needsAttention ? (
                        <span className="shrink-0 rounded-full border border-warning-border bg-warning-soft px-2 py-0.5 text-2xs font-medium text-warning">
                            {assumedCount
                                ? t('audit.footer.assumedCount').replace('{count}', String(assumedCount))
                                : hasAssumptions
                                    ? t('audit.footer.assumed')
                                    : t('audit.footer.check')}
                        </span>
                    ) : isVerified ? (
                        <span className="shrink-0 rounded-full border border-success-border bg-success-soft px-2 py-0.5 text-2xs font-medium text-success">
                            {t('audit.footer.verified')}
                        </span>
                    ) : null}
                </div>
                {inlineDisclosure && (
                    <div className="order-3 min-w-0 basis-full text-xs leading-[1.6] break-words text-warning min-[721px]:order-2 min-[721px]:basis-auto min-[721px]:flex-1">
                        {inlineDisclosure}
                    </div>
                )}
                {basis && (
                    <div className="order-3 min-w-0 basis-full text-xs leading-[1.6] break-words text-body min-[721px]:order-2 min-[721px]:basis-auto min-[721px]:flex-1 [&_code]:rounded [&_code]:border [&_code]:border-border [&_code]:bg-background [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-caption [&_code]:break-all [&_p]:m-0 [&_p]:inline">
                        {basis}
                    </div>
                )}
                {onOpenAudit && (
                    <Button
                        type="button"
                        variant="unstyled"
                        size="none"
                        onClick={onOpenAudit}
                        className="order-2 ml-auto shrink-0 cursor-pointer border-0 bg-transparent p-0 text-xs font-medium text-brand hover:underline focus-visible:rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand min-[721px]:order-3 min-[721px]:ml-0"
                    >
                        {t('audit.footer.openAudit')}
                    </Button>
                )}
            </div>

            {assumptionPills.length > 0 && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5" aria-label={t('audit.footer.assumedItems')}>
                    {assumptionPills.map((item) => (
                        <span
                            key={item}
                            className="inline-flex items-center rounded-full border border-warning-border bg-warning-soft px-2 py-0.5 text-caption font-medium text-warning"
                        >
                            {item}
                        </span>
                    ))}
                </div>
            )}

            {hasDetails && (
                <div className={basis || assumptionPills.length > 0 ? 'mt-2 border-t border-border/80 pt-2' : 'mt-1.5'}>
                    <details open className="group/disclosure">
                        <summary className="flex cursor-pointer list-none items-center gap-1.5 text-caption font-semibold text-muted-foreground select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
                            <ChevronDown className="size-3.5 transition-transform group-open/disclosure:rotate-0 -rotate-90" aria-hidden="true" />
                            <span>{t('audit.footer.disclosureHeading')}</span>
                        </summary>
                        <div className="mt-1.5 grid gap-1 pl-0.5">
                            {notices.map((notice) => (
                                <div key={`${notice.code}:${notice.field ?? ''}`} className="text-xs text-muted-foreground">
                                    {notice.message}
                                </div>
                            ))}
                            {checks.map((check) => (
                                <div key={`check:${check.code}:${check.field}`} className="text-xs text-warning">
                                    {check.message}
                                </div>
                            ))}
                            {disclosure && (
                                <div className="text-xs text-muted-foreground">
                                    {disclosure}
                                </div>
                            )}
                            {declaredFields.length > 0 && (
                                <div className="text-xs text-muted-foreground">
                                    {t('audit.declaredFieldsLong')}
                                </div>
                            )}
                        </div>
                    </details>
                </div>
            )}
        </div>
    );
};

export default BasisDisclosureFooter;
