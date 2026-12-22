import { describe, expect, it } from 'vitest';
import { disclosureNoteText, extractBasisAudit, formatDisclosureHeadline, formatNotesHeadline, type ToolData } from '../tool-audit';

const publish = (items: unknown[]): ToolData => ({
    toolCallId: 'pub-1',
    messageId: 'm1',
    name: 'publish_query_result',
    args: {},
    status: 'done',
    details: { receiptId: 'pub_1', format: 'inline', disclosure: { required: true, unverifiedFields: [], summary: 'model-facing text', items } },
});

describe('disclosure headline for the answer footer', () => {
    it('states what goes beyond the assumption count, in business language, at most two items', () => {
        const audit = extractBasisAudit([publish([
            { kind: 'assumed', paths: ['population.entity', 'measure.formula'] },
            { kind: 'realization_conflict', paths: ['population.source'], detail: 'declares x, but the SQL never reads it.' },
            { kind: 'calendar_coverage', paths: ['population.time'], periods: ['2016-11'] },
            { kind: 'join_fanout_unknown', paths: ['measure.formula'], detail: 'unsupported_shape' },
        ])], false);
        expect(formatDisclosureHeadline(audit, false)).toBe('数据来源：SQL 可能没有按这条口径执行；时间范围：2016-11 没有数据；另有 1 项');
    });

    it('says nothing more when the only disclosure is assumptions', () => {
        const audit = extractBasisAudit([publish([{ kind: 'assumed', paths: ['population.entity'] }])], false);
        expect(formatDisclosureHeadline(audit, false)).toBeUndefined();
    });
});

describe('review fixes', () => {
    const query = (candidateId: string, fanout?: string): ToolData => ({
        toolCallId: `q-${candidateId}`,
        messageId: 'm1',
        name: 'query_database',
        args: { kind: 'result', sql: 'SELECT 1' },
        status: 'done',
        details: { artifact: { kind: 'candidate', candidateId }, ...(fanout ? { fanout: { status: fanout } } : {}) },
    });
    const publishOf = (candidateId: string): ToolData => ({ ...publish([]), args: { candidateId } });

    it('keeps the fanout warning of a later query whose candidate was never published', () => {
        const audit = extractBasisAudit([query('A'), publishOf('A'), query('B', 'finding')], false);
        expect(audit.fanoutFinding).toBeDefined();
        expect(extractBasisAudit([query('A', 'finding'), publishOf('A')], false).fanoutFinding).toBeUndefined();
    });

    it('can show every note, and says a repeated note once', () => {
        const note = { kind: 'calendar_coverage', paths: ['population.time'], periods: ['2016-11'] };
        expect(formatNotesHeadline([note, note, { kind: 'join_fanout', paths: ['measure.formula'] }], false, ['x', 'y'], Number.POSITIVE_INFINITY))
            .toBe('时间范围：2016-11 没有数据；度量公式：表连接后可能重复计数；x；y');
    });

    it('preserves $$ and $& verbatim in disclosure text', () => {
        expect(
            disclosureNoteText(
                { kind: 'deviation', paths: ['measures.rev_$$_$&'], detail: 'Price in $$ and $&' },
                true,
                true,
            ),
        ).toBe("Measure · rev_$$_$&: differs from the report's shared definition (Price in $$ and $&)");

        expect(
            disclosureNoteText(
                { kind: 'deviation', paths: ['measure.formula'], detail: 'Price in $$ and $&' },
                false,
                true,
            ),
        ).toBe('度量公式：与报告的共享口径不同（Price in $$ and $&）');
    });

    it('preserves $$ and $& verbatim in citation text for revision and flat specs', () => {
        const revisionSpec: ToolData = {
            toolCallId: 'spec-rev',
            messageId: 'm1',
            name: 'set_answer_spec',
            args: {
                fields: {
                    'measure.formula': {
                        value: 'SUM(price)',
                        cite: [{ source: 'schema:tbl_$$_$&', quote: 'Price in $$ and $&' }],
                    },
                    'population.entity': {
                        value: 'order',
                        quote: 'Total $$ & $& orders',
                    },
                },
            },
            status: 'done',
            details: {
                fields: [
                    { path: 'measure.formula', value: 'SUM(price)', status: 'evidence' },
                    { path: 'population.entity', value: 'order', status: 'request' },
                ],
            },
        };

        const revisionAuditEn = extractBasisAudit([revisionSpec], true);
        expect(revisionAuditEn.specItems.find((r) => r.path === 'measure.formula')?.citation)
            .toBe('schema tbl_$$_$&: Price in $$ and $&');
        expect(revisionAuditEn.specItems.find((r) => r.path === 'population.entity')?.citation)
            .toBe('Request: "Total $$ & $& orders"');

        const flatSpec: ToolData = {
            toolCallId: 'spec-flat',
            messageId: 'm1',
            name: 'set_answer_spec',
            args: {
                fields: {
                    'measure.formula': {
                        value: 'SUM(price)',
                        cite: [{ source: 'schema:tbl_$$_$&', quote: 'Price in $$ and $&' }],
                    },
                    'population.entity': {
                        value: 'order',
                        basis: 'request',
                        quote: 'Total $$ & $& orders',
                    },
                },
            },
            status: 'done',
        };

        const flatAuditZh = extractBasisAudit([flatSpec], false);
        expect(flatAuditZh.specItems.find((r) => r.path === 'measure.formula')?.citation)
            .toBe('表结构 tbl_$$_$&：Price in $$ and $&');
        expect(flatAuditZh.specItems.find((r) => r.path === 'population.entity')?.citation)
            .toBe('“Total $$ & $& orders”');
    });

    it('preserves literal placeholder tokens in disclosure paths without re-scanning replacements', () => {
        expect(
            disclosureNoteText(
                { kind: 'deviation', paths: ['measures.rev_{text}'], detail: 'Price' },
                true,
                true,
            ),
        ).toBe("Measure · rev_{text}: differs from the report's shared definition (Price)");

        expect(
            disclosureNoteText(
                { kind: 'result_domain', paths: ['measures.rev_{text}'] },
                false,
                true,
            ),
        ).toBe('指标定义 · rev_{text}：结果数值可能与度量口径的取值范围不符');
    });

    it('preserves literal placeholder tokens in citation sources for revision and flat specs', () => {
        const revisionSpec: ToolData = {
            toolCallId: 'spec-rev-placeholder',
            messageId: 'm1',
            name: 'set_answer_spec',
            args: {
                fields: {
                    'measure.formula': {
                        value: 'SUM(price)',
                        cite: [{ source: 'schema:tbl_{quote}', quote: 'Price' }],
                    },
                },
            },
            status: 'done',
            details: {
                fields: [
                    { path: 'measure.formula', value: 'SUM(price)', status: 'evidence' },
                ],
            },
        };

        const revisionAuditEn = extractBasisAudit([revisionSpec], true);
        expect(revisionAuditEn.specItems.find((r) => r.path === 'measure.formula')?.citation)
            .toBe('schema tbl_{quote}: Price');

        const flatSpec: ToolData = {
            toolCallId: 'spec-flat-placeholder',
            messageId: 'm1',
            name: 'set_answer_spec',
            args: {
                fields: {
                    'measure.formula': {
                        value: 'SUM(price)',
                        cite: [{ source: 'schema:tbl_{quote}', quote: 'Price' }],
                    },
                },
            },
            status: 'done',
        };

        const flatAuditEn = extractBasisAudit([flatSpec], true);
        expect(flatAuditEn.specItems.find((r) => r.path === 'measure.formula')?.citation)
            .toBe('schema tbl_{quote}: Price');
    });

    it('renders result_domain, physical_candidates, and data_falsification disclosures in en and zh', () => {
        expect(disclosureNoteText({ kind: 'result_domain', paths: ['measure.formula'] }, true, true))
            .toBe('Formula: the values may not fit this measure (e.g. a fraction where a percentage is defined)');
        expect(disclosureNoteText({ kind: 'result_domain', paths: ['measure.formula'] }, false, true))
            .toBe('度量公式：结果数值可能与度量口径的取值范围不符');

        expect(disclosureNoteText({ kind: 'physical_candidates', paths: ['population.source'] }, true, true))
            .toBe('Source: the table has several candidate columns; the one used was assumed');
        expect(disclosureNoteText({ kind: 'physical_candidates', paths: ['population.source'] }, false, true))
            .toBe('数据来源：来源表有多个同类候选列，所用的一列为假定');

        expect(disclosureNoteText({ kind: 'data_falsification', paths: [] }, true, true))
            .toBe('A check against the data found the SQL may not answer as intended.');
        expect(disclosureNoteText({ kind: 'data_falsification', paths: [] }, false, true))
            .toBe('与数据核对发现 SQL 可能没有按预期作答。');
    });
});
