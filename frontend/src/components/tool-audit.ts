import type { WidgetSpec } from '../api/client';
import { formatTemplate, translate } from '../context/LanguageContext';

const tr = (isEn: boolean, key: string): string => translate(isEn ? 'en' : 'zh', key);

export interface ToolData {
    toolCallId: string;
    messageId: string;
    turnKey?: string;
    name: string;
    args: any;
    result?: string;
    details?: any;
    status: 'calling' | 'running' | 'done' | 'error';
    widgetId?: string | null;
    widget?: WidgetSpec;
    skill?: {
        name: string;
        description?: string;
        when_to_use?: string;
        location?: string;
        source_scope?: string;
        granted_permissions?: string[];
        model_override?: string | null;
        ui_message?: string;
    };
}

export type AuditStatus = 'verified' | 'assumed';

export interface AuditSpecRow {
    path: string;
    label: string;
    value: string;
    status: AuditStatus;
    badge: string;
    citation?: string;
    /** Business-language disclosure notes about this clause (from the publication receipt). */
    notes?: string[];
}

export interface KnowledgeEvidence {
    toolName: string;
    source: string;
    excerpt: string;
}

/** One structured disclosure item from a publication receipt (runtime `DisclosureItem`). */
export interface DisclosureNote {
    kind: string;
    paths: string[];
    detail?: string;
    periods?: string[];
}

export interface PublicationReceiptSummary {
    receiptId: string;
    format: 'inline' | 'csv';
    /** The receipt carries a disclosure at all. */
    disclosed: boolean;
    notes: DisclosureNote[];
    unverifiedPaths: string[];
    fanoutStatus?: string;
}

export interface BasisAuditData {
    specItems: AuditSpecRow[];
    knowledgeEvidence: KnowledgeEvidence[];
    sqlText?: string;
    tabularDetails?: { columns: string[]; rows: unknown[][] };
    rowCountText?: string;
    publicationReceipt?: PublicationReceiptSummary;
    fanoutFinding?: string;
    /** Disclosure notes that concern no clause shown in the Spec tree. */
    generalNotes: string[];
}

export function asRecord(value: unknown): Record<string, any> | undefined {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, any>
        : undefined;
}

export function parseArgsRecord(args: unknown): Record<string, any> | null {
    if (typeof args === 'string') {
        try {
            const parsed = JSON.parse(args);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
        } catch {
            return null;
        }
    }
    return args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, any> : null;
}

/** Extract clean `{ columns, rows }` from either direct `{ columns, rows }` or `QueryExecutionView.preview`. */
export function extractTabularDetails(details: unknown): { columns: string[]; rows: unknown[][] } | undefined {
    const record = asRecord(details);
    if (!record) return undefined;
    const candidate = asRecord(record.preview) ?? record;
    if (
        Array.isArray(candidate.columns)
        && candidate.columns.every((col) => typeof col === 'string')
        && Array.isArray(candidate.rows)
        && candidate.rows.every((row) => Array.isArray(row))
    ) {
        return { columns: candidate.columns as string[], rows: candidate.rows as unknown[][] };
    }
    return undefined;
}

/** Fallback parser for pipe-delimited `[RESULT_CANDIDATE]` preview text when structured `details` is absent. */
function parseResultCandidateTable(resultText: string | undefined): { columns: string[]; rows: unknown[][] } | undefined {
    if (!resultText || !resultText.includes('[RESULT_CANDIDATE]')) return undefined;
    const lines = resultText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const bodyLines = lines.filter((line) => !line.startsWith('[') && line !== '(truncated preview)');
    if (bodyLines.length < 2) return undefined;
    const header = bodyLines[0];
    if (!header.includes(' | ')) return undefined;
    const columns = header.split(' | ').map((col) => col.trim());
    const rows = bodyLines
        .slice(1)
        .filter((line) => line.includes(' | ') || columns.length === 1)
        // Keep cells verbatim: the audit snapshot must not turn '00123' into 123 or years into grouped numbers.
        .map((line) => line.split(' | ').map((cell) => {
            const trimmed = cell.trim();
            return trimmed === 'NULL' ? null : trimmed;
        }));
    return rows.length > 0 ? { columns, rows } : undefined;
}

/** Extract clean row count from structured tool output or legacy `"N rows"` strings; never returns raw protocol headers. */
export function extractQueryRowCount(tool: Pick<ToolData, 'result' | 'details'>): { count: number; truncated?: boolean } | undefined {
    const preview = asRecord(asRecord(tool.details)?.preview);
    if (preview) {
        const count = typeof preview.rowCount === 'number'
            ? preview.rowCount
            : Array.isArray(preview.rows)
                ? preview.rows.length
                : undefined;
        if (count !== undefined) {
            return { count, truncated: Boolean(preview.truncated) };
        }
    }
    const direct = asRecord(tool.details);
    if (Array.isArray(direct?.rows)) {
        return { count: direct.rows.length };
    }
    const trimmed = tool.result?.trim() ?? '';
    const legacyMatch = /^(\d+)\s+rows?$/i.exec(trimmed);
    if (legacyMatch) {
        return { count: Number(legacyMatch[1]) };
    }
    const probeMatch = /\[PROBE\][^\n]*\brows=(\d+)/.exec(trimmed);
    if (probeMatch) {
        return { count: Number(probeMatch[1]) };
    }
    const parsedCandidate = parseResultCandidateTable(trimmed);
    if (parsedCandidate) {
        return {
            count: parsedCandidate.rows.length,
            truncated: trimmed.includes('(truncated preview)'),
        };
    }
    return undefined;
}

const SPEC_PATH_ORDER: readonly string[] = [
    'population.entity',
    'population.eligibility',
    'population.conditions',
    'population.source',
    'population.time',
    'population.timeField',
    'population.missing',
    'population.joinMultiplicity',
    'measure.formula',
    'measure.countGrain',
    'measure.denominator',
    'measure.window',
    'grouping',
    'selection',
    'selection.ties',
    'output',
];

const SPEC_PATH_LABEL_KEYS: Record<string, string> = {
    'population.entity': 'audit.specPath.population.entity',
    'population.eligibility': 'audit.specPath.population.eligibility',
    'population.conditions': 'audit.specPath.population.conditions',
    'population.source': 'audit.specPath.population.source',
    'population.time': 'audit.specPath.population.time',
    'population.timeField': 'audit.specPath.population.timeField',
    'population.missing': 'audit.specPath.population.missing',
    'population.joinMultiplicity': 'audit.specPath.population.joinMultiplicity',
    'measure.formula': 'audit.specPath.measure.formula',
    'measure.countGrain': 'audit.specPath.measure.countGrain',
    'measure.denominator': 'audit.specPath.measure.denominator',
    'measure.window': 'audit.specPath.measure.window',
    grouping: 'audit.specPath.grouping',
    selection: 'audit.specPath.selection',
    'selection.ties': 'audit.specPath.selection.ties',
    output: 'audit.specPath.output',
};

export function specPathLabel(path: string, isEn: boolean): string {
    const key = SPEC_PATH_LABEL_KEYS[path];
    if (key) return tr(isEn, key);
    if (path.startsWith('measures.')) {
        return tr(isEn, 'audit.specPath.measurePrefix').replace('{name}', () => path.slice('measures.'.length));
    }
    return path;
}

function formatMeasureFormula(formula: unknown): string {
    if (formula === null || formula === undefined) return '';
    if (typeof formula === 'string' || typeof formula === 'number') return String(formula);
    const rec = asRecord(formula);
    if (!rec) return JSON.stringify(formula);
    if (typeof rec.ref === 'string') return `ref:${rec.ref}`;

    const op = typeof rec.op === 'string' ? rec.op : '';
    const perSuffix = typeof rec.per === 'string' && rec.per ? ` [per ${rec.per}]` : '';
    if (op === 'ratio' || op === 'percentage') {
        const num = formatMeasureFormula(rec.numerator);
        const den = formatMeasureFormula(rec.denominator);
        return `${op === 'percentage' ? '100% · ' : ''}(${num}) / (${den})${perSuffix}`;
    }
    if (op === 'difference' || op === 'change_rate' || op === 'pp_difference') {
        const from = formatMeasureFormula(rec.from);
        const to = formatMeasureFormula(rec.to);
        return `${op}(${from} -> ${to})${perSuffix}`;
    }
    if (op === 'custom' && typeof rec.description === 'string') {
        return `${rec.description}${rec.of !== undefined ? ` (${formatMeasureFormula(rec.of)})` : ''}${perSuffix}`;
    }
    if (op && rec.of !== undefined) {
        return `${op.toUpperCase()}(${formatMeasureFormula(rec.of)})${perSuffix}`;
    }
    return JSON.stringify(rec);
}

function formatSpecFieldValue(path: string, value: unknown): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        return String(value);
    }
    if (path === 'measure.formula' || path.startsWith('measures.')) {
        const rec = asRecord(value);
        if (rec && 'formula' in rec && path.startsWith('measures.')) {
            return formatMeasureFormula(rec.formula);
        }
        return formatMeasureFormula(value);
    }
    if (Array.isArray(value)) {
        return value
            .map((item) => {
                const rec = asRecord(item);
                if (!rec) return String(item);
                if (typeof rec.condition === 'string') {
                    return rec.stage ? `[${rec.stage}] ${rec.condition}` : rec.condition;
                }
                if (typeof rec.key === 'string') {
                    return rec.grain ? `${rec.key} (${rec.grain})` : rec.key;
                }
                return formatSpecFieldValue(path, item);
            })
            .filter(Boolean)
            .join(' · ');
    }
    const rec = asRecord(value);
    if (rec) {
        if (path === 'population.entity' && typeof rec.name === 'string') {
            const keys = Array.isArray(rec.keyColumns) && rec.keyColumns.length > 0
                ? ` (${rec.keyColumns.join(', ')})`
                : '';
            return `${rec.name}${keys}`;
        }
        if (path === 'population.source' && Array.isArray(rec.tables)) {
            return `${rec.tables.join(' ⋈ ')}${typeof rec.note === 'string' && rec.note ? ` · ${rec.note}` : ''}`;
        }
        if (path === 'population.time' && typeof rec.expression === 'string') {
            return rec.boundary ? `${rec.expression} (${rec.boundary})` : rec.expression;
        }
        if (path === 'selection' && rec.n !== undefined) {
            return `Top ${rec.n}${rec.orderBy ? ` · ${typeof rec.orderBy === 'string' ? rec.orderBy : JSON.stringify(rec.orderBy)}` : ''}`;
        }
        if (path === 'output') {
            const parts: string[] = [];
            if (rec.rowMode) parts.push(String(rec.rowMode));
            if (rec.rowCount !== undefined) parts.push(`${rec.rowCount} rows`);
            if (Array.isArray(rec.columns)) parts.push(rec.columns.join(', '));
            return parts.join(' · ') || JSON.stringify(rec);
        }
        if ('value' in rec) {
            return formatSpecFieldValue(path, rec.value);
        }
    }
    return JSON.stringify(value);
}

function formatCitationSource(source: string, isEn: boolean): string {
    if (source.startsWith('knowledge:')) return source.slice('knowledge:'.length);
    if (source.startsWith('schema:')) return tr(isEn, 'audit.cite.schema').replace('{name}', () => source.slice('schema:'.length));
    if (source.startsWith('clarification:')) return tr(isEn, 'audit.cite.clarification');
    if (source === 'message') return tr(isEn, 'audit.cite.conversation');
    return source;
}

function badgeFromEvidenceSource(source: string | undefined, isEn: boolean): string {
    if (!source) return tr(isEn, 'audit.badge.verifiedEvidence');
    if (source.startsWith('knowledge:')) return tr(isEn, 'audit.badge.verifiedDoc');
    if (source.startsWith('clarification:') || source === 'message') return tr(isEn, 'audit.badge.verifiedUser');
    if (source.startsWith('schema:')) return tr(isEn, 'audit.badge.verifiedSchema');
    return tr(isEn, 'audit.badge.verifiedEvidence');
}

function splitTopLevelComma(input: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let inSingleQuote = false;
    let start = 0;

    for (let i = 0; i < input.length; i += 1) {
        const ch = input[i];
        if (ch === "'" && input[i - 1] !== '\\') {
            inSingleQuote = !inSingleQuote;
            continue;
        }
        if (inSingleQuote) continue;
        if (ch === '(') depth += 1;
        else if (ch === ')' && depth > 0) depth -= 1;
        else if (ch === ',' && depth === 0) {
            const item = input.slice(start, i).trim();
            if (item) parts.push(item);
            start = i + 1;
        }
    }
    const tail = input.slice(start).trim();
    if (tail) parts.push(tail);
    return parts;
}

function splitTopLevelAnd(input: string): string[] {
    const tokens: string[] = [];
    let depth = 0;
    let inSingleQuote = false;
    let start = 0;
    // `x BETWEEN a AND b` owns the next top-level AND; it is not a conjunction.
    let pendingBetween = false;

    for (let i = 0; i < input.length; i += 1) {
        const ch = input[i];
        if (ch === "'" && input[i - 1] !== '\\') {
            inSingleQuote = !inSingleQuote;
            continue;
        }
        if (inSingleQuote) continue;
        if (ch === '(') depth += 1;
        else if (ch === ')' && depth > 0) depth -= 1;
        else if (depth === 0 && /^\s+BETWEEN\s+/i.test(input.slice(i))) {
            pendingBetween = true;
        }
        else if (depth === 0 && /^\s+AND\s+/i.test(input.slice(i))) {
            const match = /^\s+AND\s+/i.exec(input.slice(i));
            if (match && pendingBetween) {
                pendingBetween = false;
                i += match[0].length - 1;
            } else if (match) {
                const segment = input.slice(start, i).trim();
                if (segment) tokens.push(segment);
                i += match[0].length - 1;
                start = i + 1;
            }
        }
    }
    const tail = input.slice(start).trim();
    if (tail) tokens.push(tail);
    return tokens;
}

function parseSqlAudit(sql: string) {
    const compact = sql.replace(/\s+/g, ' ').trim();
    const tables: string[] = [];
    // A FROM whose operand closes a paren is a function argument (EXTRACT(YEAR FROM col)), not a table.
    const tablePattern = /\b(?:FROM|JOIN)\s+([a-zA-Z_][\w.]*)\b(?!\s*\))/gi;
    let tableMatch = tablePattern.exec(compact);
    while (tableMatch) {
        if (!tables.includes(tableMatch[1])) {
            tables.push(tableMatch[1]);
        }
        tableMatch = tablePattern.exec(compact);
    }

    const selectMatch = /^\s*SELECT\b(?:\s+DISTINCT\b)?\s+([\s\S]*?)\s+\bFROM\b/i.exec(compact);
    const selectExpressions = selectMatch ? splitTopLevelComma(selectMatch[1]) : [];
    const measureExpressions = selectExpressions.filter((expr) => (
        /\b(?:SUM|COUNT|AVG|MIN|MAX|ROUND|COALESCE|CASE)\s*\(/i.test(expr) || /[+\-*/]/.test(expr)
    ));

    const whereMatch = /\bWHERE\b\s+([\s\S]*?)(?=\b(?:GROUP\s+BY|ORDER\s+BY|HAVING|LIMIT)\b|;|$)/i.exec(compact);
    const whereConditions = whereMatch ? splitTopLevelAnd(whereMatch[1]) : [];
    const timeFilters = whereConditions.filter((cond) => /\b\w*(?:month|date|time|year|quarter|day|snapshot|period)\w*\b/i.test(cond));
    const entityFilters = whereConditions.filter((cond) => !timeFilters.includes(cond));

    const groupByMatch = /\bGROUP\s+BY\b\s+([\s\S]*?)(?=\b(?:ORDER\s+BY|HAVING|LIMIT)\b|;|$)/i.exec(compact);
    const groupBy = groupByMatch ? groupByMatch[1].trim() : undefined;

    return {
        tables,
        measureExpressions: measureExpressions.length > 0 ? measureExpressions : selectExpressions,
        timeFilters,
        entityFilters,
        groupBy,
    };
}

function extractRevisionSpecRows(
    revisionFields: readonly Record<string, any>[],
    submittedByPath: Record<string, unknown>,
    isEn: boolean,
): AuditSpecRow[] {
    const byPath = new Map<string, Record<string, any>>();
    for (const field of revisionFields) {
        if (typeof field?.path === 'string') {
            byPath.set(field.path, field);
        }
    }
    const orderedPaths = [
        ...SPEC_PATH_ORDER.filter((path) => byPath.has(path)),
        ...[...byPath.keys()].filter((path) => !SPEC_PATH_ORDER.includes(path)),
    ];

    const rows: AuditSpecRow[] = [];
    for (const path of orderedPaths) {
        const field = byPath.get(path)!;
        if (field.status === 'not_applicable') continue;

        const submitted = asRecord(submittedByPath[path]);
        const cites = Array.isArray(submitted?.cite) ? submitted.cite : [];
        const firstCite = asRecord(cites[0]);
        const citeSource = typeof firstCite?.source === 'string' ? firstCite.source : undefined;
        const citeQuote = typeof firstCite?.quote === 'string' ? firstCite.quote : undefined;
        const requestQuote = typeof submitted?.quote === 'string' ? submitted.quote : undefined;

        let value = formatSpecFieldValue(path, field.value);
        if (!value && Array.isArray(field.alternatives) && field.alternatives.length > 0) {
            value = field.alternatives
                .map((alt: any) => `${alt.id}: ${formatSpecFieldValue(path, alt.value)}`)
                .join(' / ');
        }
        if (!value) continue;

        let status: AuditStatus = 'assumed';
        let badge = tr(isEn, 'audit.badge.assumed');
        if (field.status === 'request') {
            status = 'verified';
            badge = tr(isEn, 'audit.badge.verifiedRequest');
        } else if (field.status === 'evidence') {
            status = 'verified';
            badge = badgeFromEvidenceSource(citeSource, isEn);
        } else if (field.status === 'equivalent') {
            status = 'verified';
            badge = tr(isEn, 'audit.badge.verifiedEquivalent');
        } else if (field.status === 'decided') {
            if (field.verified === true) {
                status = 'verified';
                badge = citeSource
                    ? badgeFromEvidenceSource(citeSource, isEn)
                    : tr(isEn, 'audit.badge.verified');
            } else {
                status = 'assumed';
                badge = tr(isEn, 'audit.badge.assumedDecision');
            }
        } else if (field.status === 'open') {
            status = 'assumed';
            badge = tr(isEn, 'audit.badge.pending');
        }

        const citation = citeSource
            ? (citeQuote
                ? formatTemplate(tr(isEn, 'audit.cite.sourceQuote'), {
                    source: formatCitationSource(citeSource, isEn),
                    quote: citeQuote,
                })
                : formatCitationSource(citeSource, isEn))
            : requestQuote
                ? tr(isEn, 'audit.cite.requestQuote').replace('{quote}', () => requestQuote)
                : typeof field.rationale === 'string' && field.rationale.trim()
                    ? field.rationale.trim()
                    : undefined;

        rows.push({
            path,
            label: specPathLabel(path, isEn),
            value,
            status,
            badge,
            ...(citation ? { citation } : {}),
        });
    }
    return rows;
}

function extractFlatSubmittedSpecRows(
    submittedByPath: Record<string, unknown>,
    isEn: boolean,
): AuditSpecRow[] {
    const entries = Object.entries(submittedByPath);
    const rows: AuditSpecRow[] = [];
    for (const [path, raw] of entries) {
        if (raw === null || raw === undefined || raw === 'n/a') continue;
        const rec = asRecord(raw);
        if (!rec) {
            rows.push({
                path,
                label: specPathLabel(path, isEn),
                value: formatSpecFieldValue(path, raw),
                status: 'assumed',
                badge: tr(isEn, 'audit.badge.assumed'),
            });
            continue;
        }
        const cites = Array.isArray(rec.cite) ? rec.cite : [];
        const firstCite = asRecord(cites[0]);
        const citeSource = typeof firstCite?.source === 'string' ? firstCite.source : undefined;
        const citeQuote = typeof firstCite?.quote === 'string' ? firstCite.quote : undefined;
        const hasEvidence = cites.length > 0
            || rec.basis === 'request'
            || (Array.isArray(rec.evidenceIds) && rec.evidenceIds.length > 0);
        const value = formatSpecFieldValue(path, 'value' in rec ? rec.value : rec);
        if (!value) continue;

        const status: AuditStatus = hasEvidence ? 'verified' : 'assumed';
        const badge = hasEvidence
            ? (rec.basis === 'request' ? tr(isEn, 'audit.badge.verifiedRequest') : badgeFromEvidenceSource(citeSource, isEn))
            : tr(isEn, 'audit.badge.assumed');
        const citation = citeSource
            ? (citeQuote
                ? formatTemplate(tr(isEn, 'audit.cite.sourceQuote'), {
                    source: formatCitationSource(citeSource, isEn),
                    quote: citeQuote,
                })
                : formatCitationSource(citeSource, isEn))
            : typeof rec.quote === 'string'
                ? tr(isEn, 'audit.cite.quote').replace('{quote}', () => rec.quote as string)
                : typeof rec.rationale === 'string'
                    ? rec.rationale
                    : undefined;

        rows.push({
            path,
            label: specPathLabel(path, isEn),
            value,
            status,
            badge,
            ...(citation ? { citation } : {}),
        });
    }
    return rows;
}

function summarizeSubagentReport(markdown: string): string {
    const lines = markdown
        .split(/\r?\n/)
        .map((line) => line.replace(/^#+\s*/, '').trim())
        .filter((line) => Boolean(line) && !line.startsWith('---') && !line.startsWith('>'));
    return lines.slice(0, 3).join(' · ').slice(0, 240);
}

export function extractBasisAudit(tools: ToolData[], isEn: boolean): BasisAuditData {
    const knowledgeEvidence: KnowledgeEvidence[] = [];
    const submittedByPath: Record<string, any> = {};
    let latestRevisionFields: readonly Record<string, any>[] | undefined;

    for (const tool of tools) {
        if (tool.status === 'error') continue;
        const argsObj = parseArgsRecord(tool.args);

        if (tool.name === 'search_knowledge' && tool.status === 'done' && tool.result?.trim()) {
            knowledgeEvidence.push({
                toolName: tool.name,
                source: typeof argsObj?.query === 'string' ? argsObj.query.trim() : tool.name,
                excerpt: tool.result.trim(),
            });
        } else if (tool.name === 'read_knowledge' && tool.status === 'done') {
            knowledgeEvidence.push({
                toolName: tool.name,
                source: typeof argsObj?.path === 'string' ? argsObj.path.trim() : tool.name,
                excerpt: tool.result?.trim() ?? '',
            });
        } else if (tool.name === 'subagent' && tool.status === 'done') {
            const outcomes = Array.isArray(tool.details) ? tool.details : [];
            for (const outcome of outcomes) {
                const rec = asRecord(outcome);
                const markdown = asRecord(rec?.report)?.markdown;
                if (typeof markdown === 'string' && markdown.trim()) {
                    knowledgeEvidence.push({
                        toolName: 'subagent',
                        source: `${String(rec?.key ?? 'explorer')}${rec?.role ? ` (${String(rec.role)})` : ''}`,
                        excerpt: summarizeSubagentReport(markdown),
                    });
                }
            }
        } else if (tool.name === 'set_answer_spec' || tool.name === 'inspect_answer') {
            const fieldsArgs = asRecord(argsObj?.fields);
            if (fieldsArgs) {
                for (const [path, val] of Object.entries(fieldsArgs)) {
                    submittedByPath[path] = val;
                }
            }
            const detailsRec = asRecord(tool.details);
            const revisionCandidate = Array.isArray(detailsRec?.fields)
                ? detailsRec.fields
                : Array.isArray(asRecord(detailsRec?.currentRevision)?.fields)
                    ? asRecord(detailsRec?.currentRevision)?.fields
                    : undefined;
            if (Array.isArray(revisionCandidate)) {
                latestRevisionFields = revisionCandidate as readonly Record<string, any>[];
            }
        }
    }

    const queryTools = tools.filter((item) => item.name === 'query_database');
    const queryTool = [...queryTools].reverse().find((item) => parseArgsRecord(item.args)?.kind === 'result' && item.status !== 'error')
        ?? [...queryTools].reverse().find((item) => item.status !== 'error')
        ?? queryTools[queryTools.length - 1];
    const queryArgs = queryTool ? parseArgsRecord(queryTool.args) : null;
    const rawSql = queryArgs?.sql ?? queryArgs?.query;
    const sqlText = typeof rawSql === 'string' && rawSql.trim() ? rawSql.trim() : undefined;

    const tabularDetails = (queryTool ? extractTabularDetails(queryTool.details) : undefined)
        ?? parseResultCandidateTable(queryTool?.result);
    const rowCountInfo = queryTool ? extractQueryRowCount(queryTool) : undefined;
    const rowCountText = rowCountInfo
        ? tr(isEn, 'audit.rows').replace('{count}', () => `${rowCountInfo.count}${rowCountInfo.truncated ? '+' : ''}`)
        : undefined;

    const publishTool = [...tools].reverse().find((item) => (
        (item.name === 'publish_query_result' || item.name === 'export_query') && item.status !== 'error'
    ));
    const publishDetails = publishTool ? asRecord(publishTool.details) : undefined;
    const publicationReceipt: PublicationReceiptSummary | undefined = publishDetails && typeof publishDetails.receiptId === 'string'
        ? {
            receiptId: publishDetails.receiptId,
            format: publishDetails.format === 'csv' || publishTool?.name === 'export_query' ? 'csv' : 'inline',
            disclosed: Boolean(asRecord(publishDetails.disclosure)),
            notes: parseDisclosureNotes(asRecord(publishDetails.disclosure)?.items),
            unverifiedPaths: Array.isArray(asRecord(publishDetails.disclosure)?.unverifiedFields)
                ? (asRecord(publishDetails.disclosure)!.unverifiedFields as any[])
                    .map((item) => String(item?.path ?? ''))
                    .filter(Boolean)
                : [],
            ...(typeof asRecord(publishDetails.fanout)?.status === 'string'
                ? { fanoutStatus: asRecord(publishDetails.fanout)!.status as string }
                : {}),
        }
        : undefined;

    const queryFanout = asRecord(asRecord(queryTool?.details)?.fanout);
    const queryCandidateId = asRecord(asRecord(queryTool?.details)?.artifact)?.candidateId;
    const publishedCandidateId = parseArgsRecord(publishTool?.args)?.candidateId;
    // The receipt reports fanout among its own notes — but only for the candidate it published.
    // Without ids to compare, a receipt is taken to cover the latest query.
    const queryPublished = Boolean(publicationReceipt) && (
        typeof queryCandidateId !== 'string' || typeof publishedCandidateId !== 'string' || queryCandidateId === publishedCandidateId
    );
    const fanoutFinding = !queryPublished && queryFanout?.status === 'finding'
        ? tr(isEn, 'audit.fanoutFinding')
        : undefined;

    let specItems: AuditSpecRow[] = [];
    if (latestRevisionFields && latestRevisionFields.length > 0) {
        specItems = extractRevisionSpecRows(latestRevisionFields, submittedByPath, isEn);
    } else if (Object.keys(submittedByPath).length > 0) {
        specItems = extractFlatSubmittedSpecRows(submittedByPath, isEn);
    } else if (sqlText) {
        const sqlAudit = parseSqlAudit(sqlText);
        const searchDoc = knowledgeEvidence.find((item) => item.toolName === 'search_knowledge' || item.toolName === 'subagent');
        const schemaDoc = knowledgeEvidence.find((item) => item.toolName === 'read_knowledge');

        const popParts: string[] = [];
        if (sqlAudit.tables.length > 0) {
            popParts.push(tr(isEn, 'audit.sql.source').replace('{tables}', () => sqlAudit.tables.join(' ⋈ ')));
        }
        if (sqlAudit.entityFilters.length > 0) {
            popParts.push(tr(isEn, 'audit.sql.filter').replace('{filters}', () => sqlAudit.entityFilters.join(' AND ')));
        }
        if (popParts.length > 0) {
            specItems.push({
                path: 'population.source',
                label: tr(isEn, 'audit.sql.population'),
                value: popParts.join('\n'),
                status: searchDoc ? 'verified' : 'assumed',
                badge: searchDoc
                    ? tr(isEn, 'audit.badge.verifiedDoc')
                    : tr(isEn, 'audit.badge.assumed'),
                citation: searchDoc?.excerpt,
            });
        }

        if (sqlAudit.timeFilters.length > 0) {
            specItems.push({
                path: 'population.time',
                label: tr(isEn, 'audit.sql.timeWindow'),
                value: sqlAudit.timeFilters.join(' AND '),
                // Read off model-written SQL only — nothing checked it against the request.
                status: 'assumed',
                badge: tr(isEn, 'audit.badge.assumedFromSql'),
            });
        }

        if (sqlAudit.measureExpressions.length > 0) {
            specItems.push({
                path: 'measure.formula',
                label: tr(isEn, 'audit.sql.measure'),
                value: sqlAudit.measureExpressions.join('\n'),
                status: schemaDoc ? 'verified' : 'assumed',
                badge: schemaDoc
                    ? tr(isEn, 'audit.badge.verifiedSchema')
                    : tr(isEn, 'audit.badge.assumed'),
                citation: schemaDoc ? `${schemaDoc.source}${schemaDoc.excerpt ? ` · ${schemaDoc.excerpt}` : ''}` : undefined,
            });
        }

        if (sqlAudit.groupBy) {
            specItems.push({
                path: 'grouping',
                label: tr(isEn, 'audit.sql.grouping'),
                value: sqlAudit.groupBy,
                status: searchDoc ? 'verified' : 'assumed',
                badge: searchDoc
                    ? tr(isEn, 'audit.badge.verifiedDoc')
                    : tr(isEn, 'audit.badge.assumedFromSql'),
            });
        }
    }

    const generalNotes: string[] = [];
    const rowsByPath = new Map(specItems.map((item) => [item.path, item]));
    for (const note of publicationReceipt?.notes ?? []) {
        const rows = note.paths.map((path) => rowsByPath.get(path)).filter((row): row is AuditSpecRow => Boolean(row));
        if (rows.length < note.paths.length || note.paths.length === 0) {
            // Some fields (or the answer as a whole) are not in the tree: say it once, naming the fields.
            const missing = { ...note, paths: note.paths.filter((path) => !rowsByPath.has(path)) };
            const text = disclosureNoteText(missing, isEn, true);
            if (text) generalNotes.push(text);
        }
        const text = disclosureNoteText(note, isEn, false);
        if (!text) continue;
        for (const row of rows) row.notes = [...(row.notes ?? []), text];
    }

    return {
        specItems,
        knowledgeEvidence,
        sqlText,
        tabularDetails,
        rowCountText,
        publicationReceipt,
        fanoutFinding,
        generalNotes,
    };
}

function parseDisclosureNotes(value: unknown): DisclosureNote[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap((raw) => {
        const item = asRecord(raw);
        if (!item || typeof item.kind !== 'string') return [];
        return [{
            kind: item.kind,
            paths: Array.isArray(item.paths) ? item.paths.filter((path: unknown): path is string => typeof path === 'string') : [],
            ...(typeof item.detail === 'string' ? { detail: item.detail } : {}),
            ...(Array.isArray(item.periods) ? { periods: item.periods.map(String) } : {}),
        }];
    });
}

function listPeriods(periods: readonly string[], isEn: boolean): string {
    const shown = periods.slice(0, 3).join(tr(isEn, 'audit.listSep'));
    return periods.length > 3
        ? `${shown}${tr(isEn, 'audit.periodMore').replace('{count}', () => String(isEn ? periods.length - 3 : periods.length))}`
        : shown;
}

/**
 * The business-language sentence for one disclosure note. `withFields` names the
 * clauses it concerns (used where the note is not shown beside them).
 * Returns undefined for a note the Spec tree already shows as a badge.
 */
export function disclosureNoteText(note: DisclosureNote, isEn: boolean, withFields: boolean): string | undefined {
    const fields = note.paths.map((path) => specPathLabel(path, isEn)).join(tr(isEn, 'audit.listSep'));
    const on = (text: string) => (withFields && fields
        ? formatTemplate(tr(isEn, 'audit.note.withFields'), { fields, text })
        : text);
    switch (note.kind) {
        case 'assumed':
            return withFields ? on(tr(isEn, 'audit.note.assumed')) : undefined;
        case 'decided':
            return on(tr(isEn, 'audit.note.decided'));
        case 'deviation':
            return on(tr(isEn, 'audit.note.deviation').replace(
                '{detail}',
                () => (note.detail ? tr(isEn, 'audit.note.deviationDetail').replace('{detail}', () => note.detail!) : ''),
            ));
        case 'parent_superseded':
            return tr(isEn, 'audit.note.parentSuperseded');
        case 'join_fanout':
            return on(tr(isEn, 'audit.note.joinFanout'));
        case 'join_fanout_unknown':
            return on(tr(isEn, 'audit.note.joinFanoutUnknown'));
        case 'realization_conflict':
            return note.paths.length > 0
                ? on(tr(isEn, 'audit.note.realizationConflict'))
                : tr(isEn, 'audit.note.realizationConflictGeneral');
        case 'entity_identity':
            return on(tr(isEn, 'audit.note.entityIdentity'));
        case 'calendar_coverage':
            return on(note.periods && note.periods.length > 0
                ? tr(isEn, 'audit.note.calendarCoveragePeriods').replace('{periods}', () => listPeriods(note.periods!, isEn))
                : tr(isEn, 'audit.note.calendarCoverageSome'));
        case 'result_domain':
            return on(tr(isEn, 'audit.note.resultDomain'));
        case 'physical_candidates':
            return on(tr(isEn, 'audit.note.physicalCandidates'));
        case 'data_falsification':
            return tr(isEn, 'audit.note.dataFalsification');
        default:
            return undefined;
    }
}

/**
 * One line for the answer footer: what a reader should know beyond the assumption count,
 * which the basis summary already states. Undefined when there is nothing more.
 */
export function formatDisclosureHeadline(audit: BasisAuditData, isEn: boolean): string | undefined {
    return formatNotesHeadline(audit.publicationReceipt?.notes ?? [], isEn, audit.fanoutFinding ? [audit.fanoutFinding] : []);
}

/**
 * The same one line from raw notes (a chart carries its source receipts' notes):
 * assumptions are left to the badge count; at most two items, then "N more".
 */
export function formatNotesHeadline(notes: readonly DisclosureNote[], isEn: boolean, extra: readonly string[] = [], max = 2): string | undefined {
    const lines = [...new Set([
        ...notes
            .filter((note) => note.kind !== 'assumed')
            .map((note) => disclosureNoteText(note, isEn, true))
            .filter((text): text is string => Boolean(text)),
        ...extra,
    ])];
    if (lines.length === 0) return undefined;
    const shown = lines.slice(0, max).join(tr(isEn, 'audit.headlineSep'));
    return lines.length > max
        ? `${shown}${tr(isEn, 'audit.headlineMore').replace('{count}', () => String(lines.length - max))}`
        : shown;
}

/** How many clauses the notes say were assumed by the model. */
export function countAssumedPaths(notes: readonly DisclosureNote[]): number {
    return new Set(notes.filter((note) => note.kind === 'assumed').flatMap((note) => note.paths)).size;
}

/**
 * Returns true when a turn's extracted Answer Spec / publication has no assumed or unverified items.
 * Turns without any tool calls (e.g., plain text answers) default to true.
 */
export function isTurnAuditVerified(tools: ToolData[], isEn = false): boolean {
    if (tools.length === 0) return true;
    return isBasisAuditVerified(extractBasisAudit(tools, isEn));
}

/** The one verification rule: no disclosure, no unverified publication fields, no assumed spec items. */
export function isBasisAuditVerified(audit: BasisAuditData): boolean {
    if (audit.publicationReceipt?.disclosed || (audit.publicationReceipt?.unverifiedPaths.length ?? 0) > 0) {
        return false;
    }
    if (audit.specItems.length === 0) return true;
    return audit.specItems.every((item) => item.status === 'verified');
}
