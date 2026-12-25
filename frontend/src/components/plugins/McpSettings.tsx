import React, { useId, useState } from 'react';
import { Check, ChevronRight, Code, ExternalLink, Plus, PlugZap, Server, Terminal, Trash2 } from 'lucide-react';
import type { MCPPreset, MCPPresetField, MCPServerConfig } from '../../api/client';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { MCP_CODE, McpBadge, McpDot, McpIconTile, McpStatus, REDUCED_MOTION, type McpStatusTone } from './parts';

export type McpFieldErrors = Partial<Record<'args_input' | 'env_input' | 'headers_input', string>>;

export interface McpStatusMeta {
    label: string;
    tone: McpStatusTone;
    /** Connected and serving tools; drawn with a soft pulse. */
    live?: boolean;
}

interface McpSettingsProps {
    servers: MCPServerConfig[];
    selected: number | null;
    onSelect: (index: number) => void;
    onAdd: () => void;
    statusOf: (server: MCPServerConfig) => McpStatusMeta | undefined;
    onField: (index: number, field: keyof MCPServerConfig, value: MCPServerConfig[keyof MCPServerConfig]) => void;
    onPresetValue: (index: number, key: string, value: string | string[], secret: boolean) => void;
    onRemove: (index: number) => void;
    onSave: () => void;
    onTest: () => void;
    saving: boolean;
    testing: boolean;
    testResult: { success: boolean; message: string } | null;
    fieldErrors?: McpFieldErrors;
    allowCustomStdio?: boolean;
    allowedStdioCommands?: string[];
    t: (key: string) => string;
}

const TRANSPORTS: Array<{ value: MCPServerConfig['transport']; labelKey: string; captionKey: string }> = [
    { value: 'stdio', labelKey: 'stdio', captionKey: 'plugins.transportStdio' },
    { value: 'http', labelKey: 'HTTP', captionKey: 'plugins.transportHttp' },
    { value: 'sse', labelKey: 'SSE', captionKey: 'plugins.transportSse' },
];

const BRAND_FOCUS = 'focus-visible:outline-2 focus-visible:outline-brand';
const FIELD = 'm-0 flex min-w-0 flex-col gap-2 border-0 p-0';
const FIELD_HEAD = 'flex w-full flex-wrap items-center gap-x-2 gap-y-1 p-0 text-ui-base font-semibold text-foreground';
const HELP = 'm-0 text-ui-sm leading-relaxed text-muted-foreground';
const GROUP = 'flex flex-col gap-[18px]';
const ROW = 'grid grid-cols-1 gap-3.5 min-[761px]:grid-cols-2';

function subtitle(server: MCPServerConfig, t: (key: string) => string): string {
    if (server.preset) return t('plugins.preset');
    return server.transport === 'stdio' ? t('plugins.transportStdio') : server.transport === 'sse' ? t('plugins.transportSse') : t('plugins.transportHttp');
}

function Required() {
    return <span className="ml-[3px] text-brand" aria-hidden="true">*</span>;
}

function Configured({ children }: { children: React.ReactNode }) {
    return (
        <span className="inline-flex h-5 items-center gap-[3px] rounded-full bg-success-soft pr-[7px] pl-[5px] text-caption font-[550] whitespace-nowrap text-success">
            <Check className="size-3" aria-hidden="true" />{children}
        </span>
    );
}

/** The MCP settings tab: plugins on the left, the selected one's form on the right. */
const McpSettings: React.FC<McpSettingsProps> = (props) => {
    const { servers, selected, onSelect, onAdd, statusOf, t } = props;
    const server = selected === null ? undefined : servers[selected];
    return (
        // overflow-clip, not hidden: the footer below must stick to the page's scroller.
        <div className={cn('grid min-h-0 flex-1 grid-cols-1 overflow-clip rounded-xl border border-border bg-card min-[761px]:grid-cols-[232px_minmax(0,1fr)]', REDUCED_MOTION)}>
            <aside className="flex min-h-0 flex-col gap-0.5 overflow-y-auto border-b border-border bg-paper px-2.5 py-3 min-[761px]:border-r min-[761px]:border-b-0" aria-label={t('plugins.listTitle')}>
                <div className="flex items-center justify-between pt-0.5 pr-1 pb-2 pl-2 text-xs font-semibold text-muted-foreground">
                    <span>{t('plugins.listTitle')}</span>
                    <Button
                        type="button"
                        variant="unstyled"
                        size="none"
                        className={cn('inline-grid size-[26px] place-items-center rounded-md text-muted-foreground transition-[background-color,color,transform] hover:bg-muted hover:text-foreground active:scale-[0.92] focus-visible:outline-offset-1', BRAND_FOCUS)}
                        onClick={onAdd}
                        aria-label={t('plugins.add')}
                        title={t('plugins.add')}
                    >
                        <Plus className="size-[15px]" aria-hidden="true" />
                    </Button>
                </div>
                {servers.length === 0 && <p className="m-2 text-ui-sm leading-[1.55] text-muted-foreground">{t('plugins.noSrvHint')}</p>}
                <ul className="m-0 grid list-none auto-cols-[minmax(160px,max-content)] grid-flow-col gap-0.5 overflow-x-auto p-0 pb-0.5 min-[761px]:auto-cols-auto min-[761px]:grid-flow-row min-[761px]:grid-cols-1 min-[761px]:overflow-x-visible min-[761px]:pb-0">
                    {servers.map((item, index) => {
                        const status = statusOf(item);
                        return (
                            <li key={`${item.name || 'new'}-${index}`}>
                                <Button
                                    type="button"
                                    variant="unstyled"
                                    size="none"
                                    className={cn(
                                        'relative flex w-full items-center gap-2.5 rounded-md px-2.5 py-[9px] text-left transition-[background-color,box-shadow] hover:bg-hover focus-visible:outline-offset-1',
                                        'aria-[current=true]:bg-card aria-[current=true]:shadow-card-active',
                                        BRAND_FOCUS,
                                    )}
                                    aria-current={selected === index ? 'true' : undefined}
                                    onClick={() => onSelect(index)}
                                >
                                    <McpDot tone={item.enabled ? (status?.tone ?? 'muted') : 'disabled'} live={item.enabled && status?.live} />
                                    <span className="grid min-w-0 gap-px">
                                        <span className="truncate text-sm font-semibold text-foreground">{item.preset?.title ?? (item.name || t('plugins.unnamedSrv'))}</span>
                                        <span className="text-xs text-muted-foreground">{subtitle(item, t)}</span>
                                    </span>
                                </Button>
                            </li>
                        );
                    })}
                </ul>
            </aside>

            <section className="flex min-h-0 min-w-0 flex-col">
                {!server || selected === null ? (
                    <div className="m-auto px-6 py-12 text-sm text-muted-foreground">{t('plugins.selectHint')}</div>
                ) : (
                    <Editor key={selected} {...props} server={server} index={selected} />
                )}
            </section>
        </div>
    );
};

const Editor: React.FC<McpSettingsProps & { server: MCPServerConfig; index: number }> = ({ server, index, statusOf, onField, onRemove, onSave, onTest, saving, testing, testResult, fieldErrors, allowCustomStdio = true, allowedStdioCommands, t, onPresetValue }) => {
    const status = statusOf(server);
    const Icon = server.preset ? PlugZap : server.transport === 'stdio' ? Terminal : Server;
    const switchId = `mcp-enabled-${index}`;
    return (
        <>
            <header className="flex animate-fade flex-wrap items-center gap-3.5 border-b border-border px-4 py-5 min-[761px]:flex-nowrap min-[761px]:px-7">
                <McpIconTile><Icon /></McpIconTile>
                <div className="min-w-0 flex-1">
                    <h4 className="mb-1.5 text-lg leading-tight font-[650] tracking-[-0.005em] text-foreground">{server.preset?.title ?? (server.name || t('plugins.unnamedSrv'))}</h4>
                    <div className="flex flex-wrap gap-1.5">
                        {server.preset && <McpBadge>{t('plugins.preset')}</McpBadge>}
                        {status && <McpStatus {...status} />}
                    </div>
                </div>
                <div className="flex basis-full items-center gap-2.5 min-[761px]:basis-auto">
                    <Switch
                        id={switchId}
                        checked={server.enabled}
                        onCheckedChange={(checked) => onField(index, 'enabled', checked)}
                    />
                    <label htmlFor={switchId} className="cursor-pointer text-ui-base text-foreground select-none">{t('plugins.enableServer')}</label>
                </div>
            </header>

            <div className="flex flex-1 animate-rise-sm flex-col gap-7 overflow-y-auto px-4 pt-6 pb-8 [animation-duration:320ms] min-[761px]:px-7 [&>*]:max-w-[680px]">
                {server.preset
                    ? <PresetForm preset={server.preset} server={server} index={index} onPresetValue={onPresetValue} t={t} />
                    : <CustomForm key={index} server={server} index={index} onField={onField} onRemove={onRemove} fieldErrors={fieldErrors} allowCustomStdio={allowCustomStdio} allowedStdioCommands={allowedStdioCommands} t={t} />}
            </div>

            <footer className="mt-auto flex flex-wrap items-center gap-2.5 border-t border-border bg-paper px-4 py-3.5 min-[761px]:flex-nowrap min-[761px]:px-7">
                <div className="min-w-0 flex-1 basis-full text-ui-sm min-[761px]:basis-auto" role={testResult ? (testResult.success ? 'status' : 'alert') : undefined} aria-live="polite">
                    {testResult && (
                        <span className={cn('inline-flex animate-rise-sm items-center gap-[5px] break-words [animation-duration:260ms]', testResult.success ? 'text-success' : 'text-destructive')}>
                            {testResult.success ? <Check className="size-3.5" aria-hidden="true" /> : null}
                            {testResult.message}
                        </span>
                    )}
                </div>
                <Button type="button" variant="outline" onClick={onTest} disabled={testing} busy={testing}>{t('plugins.test')}</Button>
                <Button type="button" onClick={onSave} disabled={saving} busy={saving}>{t('plugins.saveConfig')}</Button>
            </footer>
        </>
    );
};

const PresetForm: React.FC<{ preset: MCPPreset; server: MCPServerConfig; index: number; onPresetValue: McpSettingsProps['onPresetValue']; t: McpSettingsProps['t'] }> = ({ preset, server, index, onPresetValue, t }) => (
    <>
        <p className="m-0 text-sm leading-[1.7] text-body">{preset.description}</p>
        {preset.fields.map((field) => field.kind === 'choices'
            ? <ChoiceField key={field.key} field={field} server={server} index={index} onPresetValue={onPresetValue} />
            : <TextField key={field.key} presetId={preset.id} field={field} server={server} index={index} onPresetValue={onPresetValue} t={t} />)}
    </>
);

const TextField: React.FC<{ presetId: string; field: MCPPresetField; server: MCPServerConfig; index: number; onPresetValue: McpSettingsProps['onPresetValue']; t: McpSettingsProps['t'] }> = ({ presetId, field, server, index, onPresetValue, t }) => {
    const id = `mcp-preset-${presetId}-${field.key}`;
    const secret = field.kind === 'secret';
    const value = secret ? (server.field_inputs?.[field.key] ?? '') : String(server.field_values?.[field.key] ?? '');
    const labelAside = (
        <>
            {secret && field.configured && <Configured>{t('plugins.secretConfigured')}</Configured>}
            {field.link && (
                <a
                    className={cn('group/link ml-auto inline-flex items-center gap-1 rounded-sm text-ui-sm font-medium whitespace-nowrap text-brand no-underline hover:underline hover:underline-offset-[3px] focus-visible:outline-offset-2', BRAND_FOCUS)}
                    href={field.link.url}
                    target="_blank"
                    rel="noreferrer"
                >
                    {field.link.label}<ExternalLink className="size-3 transition-transform group-hover/link:translate-x-px group-hover/link:-translate-y-px" aria-hidden="true" />
                </a>
            )}
        </>
    );
    return (
        <FormField
            id={id}
            label={field.label}
            labelAside={labelAside}
            required={field.required}
            help={field.help}
            type={secret ? 'password' : 'text'}
            autoComplete="off"
            spellCheck={false}
            value={value}
            onChange={(e) => onPresetValue(index, field.key, e.target.value, secret)}
            placeholder={secret && field.configured ? t('plugins.secretKeep') : (field.placeholder || '')}
        />
    );
};

const ChoiceField: React.FC<{ field: MCPPresetField; server: MCPServerConfig; index: number; onPresetValue: McpSettingsProps['onPresetValue'] }> = ({ field, server, index, onPresetValue }) => {
    const generatedId = useId();
    const helpId = field.help ? `${generatedId}-help` : undefined;
    const saved = server.field_values?.[field.key];
    const chosen = Array.isArray(saved) ? saved : (field.defaultValue || []);
    return (
        <fieldset
            className={FIELD}
            aria-required={field.required ? 'true' : undefined}
            aria-describedby={helpId}
        >
            <legend className={cn(FIELD_HEAD, 'mb-2')}>
                <span>{field.label}{field.required && <Required />}</span>
                {field.choices && <span className="ml-auto text-xs font-medium text-muted-foreground tabular-nums">{field.choices.filter((choice) => chosen.includes(choice.value)).length} / {field.choices.length}</span>}
            </legend>
            <div className="grid auto-rows-fr grid-cols-[repeat(auto-fill,minmax(196px,1fr))] gap-2">
                {(field.choices || []).map((choice) => {
                    const on = chosen.includes(choice.value);
                    const labelId = `${generatedId}-${choice.value}-label`;
                    return (
                        <div
                            key={choice.value}
                            data-checked={on ? 'true' : undefined}
                            className={cn(
                                'group/choice relative flex cursor-pointer items-start gap-2.5 rounded-lg border border-input bg-card p-3 transition-[border-color,background-color,box-shadow,transform] hover:border-border-strong hover:bg-paper active:scale-[0.985]',
                                'data-[checked=true]:border-brand/50 data-[checked=true]:bg-brand-soft data-[checked=true]:ring-1 data-[checked=true]:ring-brand/50',
                            )}
                        >
                            <Checkbox
                                checked={on}
                                aria-labelledby={labelId}
                                onCheckedChange={(checked) => onPresetValue(index, field.key, checked ? [...chosen, choice.value] : chosen.filter((value) => value !== choice.value), false)}
                                className="mt-px border-[1.5px] border-border-strong bg-card after:inset-0 data-checked:animate-pop data-checked:border-brand data-checked:bg-brand data-checked:text-brand-foreground"
                            />
                            <span id={labelId} className="grid min-w-0 flex-1 content-start gap-[3px]">
                                <span className="text-ui-base font-semibold text-foreground">{choice.label}</span>
                                {choice.detail && <span className="text-xs leading-normal text-muted-foreground">{choice.detail}</span>}
                            </span>
                        </div>
                    );
                })}
            </div>
            {field.help && <p id={helpId} className={cn(HELP, 'mt-2')}>{field.help}</p>}
        </fieldset>
    );
};

interface ArgRow {
    value: string;
    isPlaceholder: boolean;
}

interface KeyValueRow {
    key: string;
    value: string;
}

function parseArgsRows(server: MCPServerConfig): { ok: true; rows: ArgRow[] } | { ok: false } {
    if (server.args_input?.trim()) {
        try {
            const parsed = JSON.parse(server.args_input);
            if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string')) return { ok: false };
            return { ok: true, rows: parsed.map((value) => ({ value, isPlaceholder: false })) };
        } catch {
            return { ok: false };
        }
    }
    return { ok: true, rows: (server.args || []).map((value) => ({ value, isPlaceholder: false })) };
}

function serializeArgsRows(rows: ArgRow[]): string {
    return JSON.stringify(rows.filter((row) => !row.isPlaceholder).map((row) => row.value));
}

function parseKeyValueRows(raw?: string): { ok: true; rows: KeyValueRow[] } | { ok: false } {
    if (!raw?.trim()) return { ok: true, rows: [] };
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false };
        return {
            ok: true,
            rows: Object.entries(parsed as Record<string, unknown>).map(([key, value]) => ({
                key,
                value: typeof value === 'string' ? value : String(value ?? ''),
            })),
        };
    } catch {
        return { ok: false };
    }
}

function serializeKeyValueRows(rows: KeyValueRow[]): string {
    const entries = rows.filter((row) => row.key.trim().length > 0);
    if (entries.length === 0) return '';
    const record: Record<string, string> = {};
    for (const row of entries) {
        record[row.key.trim()] = row.value;
    }
    return JSON.stringify(record, null, 2);
}

const CustomForm: React.FC<{ server: MCPServerConfig; index: number; onField: McpSettingsProps['onField']; onRemove: McpSettingsProps['onRemove']; fieldErrors?: McpFieldErrors; allowCustomStdio: boolean; allowedStdioCommands?: string[]; t: McpSettingsProps['t'] }> = ({ server, index, onField, onRemove, fieldErrors, allowCustomStdio, allowedStdioCommands, t }) => {
    const [advancedOpen, setAdvancedOpen] = useState(false);
    const [rawJsonMode, setRawJsonMode] = useState(() => (
        !parseArgsRows(server).ok
        || !parseKeyValueRows(server.env_input).ok
        || !parseKeyValueRows(server.headers_input).ok
    ));
    const [rawJsonError, setRawJsonError] = useState<string | null>(null);
    const [argRows, setArgRows] = useState<ArgRow[]>(() => {
        const parsed = parseArgsRows(server);
        return parsed.ok ? parsed.rows : [];
    });
    const [envRows, setEnvRows] = useState<KeyValueRow[]>(() => {
        const parsed = parseKeyValueRows(server.env_input);
        return parsed.ok ? parsed.rows : [];
    });
    const [headerRows, setHeaderRows] = useState<KeyValueRow[]>(() => {
        const parsed = parseKeyValueRows(server.headers_input);
        return parsed.ok ? parsed.rows : [];
    });

    const stdio = server.transport === 'stdio';
    const stdioBlocked = stdio && !allowCustomStdio;
    const transportValue: MCPServerConfig['transport'] =
        server.transport === 'streamable-http' ? 'http' : server.transport;

    const syncArgs = (nextRows: ArgRow[]) => {
        setArgRows(nextRows);
        onField(index, 'args_input', serializeArgsRows(nextRows));
    };

    const syncKeyValues = (field: 'env_input' | 'headers_input', nextRows: KeyValueRow[]) => {
        if (field === 'env_input') setEnvRows(nextRows);
        else setHeaderRows(nextRows);
        onField(index, field, serializeKeyValueRows(nextRows));
    };

    const handleToggleRawJson = () => {
        if (!rawJsonMode) {
            setRawJsonError(null);
            setRawJsonMode(true);
            return;
        }
        const parsedArgs = parseArgsRows(server);
        const parsedEnv = parseKeyValueRows(server.env_input);
        const parsedHeaders = parseKeyValueRows(server.headers_input);
        if (!parsedArgs.ok || !parsedEnv.ok || !parsedHeaders.ok) {
            setRawJsonError(t('plugins.rawJsonSwitchError'));
            return;
        }
        setArgRows(parsedArgs.rows);
        setEnvRows(parsedEnv.rows);
        setHeaderRows(parsedHeaders.rows);
        setRawJsonError(null);
        setRawJsonMode(false);
    };

    const text = (id: string, label: string, field: keyof MCPServerConfig, placeholder: string, required = false, help?: string) => (
        <FormField
            id={id}
            label={label}
            required={required}
            help={help}
            value={String(server[field] ?? '')}
            onChange={(e) => onField(index, field, e.target.value)}
            placeholder={placeholder}
            spellCheck={false}
        />
    );

    const mapping = (
        id: string,
        label: string,
        field: 'env_input' | 'headers_input',
        rows: KeyValueRow[],
        summary: MCPServerConfig['env'],
        placeholder: string,
        addLabel: string,
    ) => (
        rawJsonMode ? (
            <FormField
                id={id}
                label={label}
                multiline
                labelAside={summary?.configured ? <Configured>{t('plugins.configured').replace('{count}', String(summary.count))}</Configured> : undefined}
                error={fieldErrors?.[field]}
                controlClassName={cn(MCP_CODE, 'h-auto min-h-[76px] resize-y py-2.5 leading-[1.55]')}
                rows={3}
                value={server[field] ?? ''}
                onChange={(e) => { setRawJsonError(null); onField(index, field, e.target.value); }}
                placeholder={placeholder}
                spellCheck={false}
            />
        ) : (
            <div className={FIELD}>
                <div className={FIELD_HEAD}>
                    <span className="whitespace-nowrap">{label}</span>
                    {summary?.configured && <Configured>{t('plugins.configured').replace('{count}', String(summary.count))}</Configured>}
                </div>
                <div className="flex flex-col gap-2">
                    {rows.length === 0 ? (
                        <p className={HELP}>{t('plugins.noKeyValues')}</p>
                    ) : (
                        rows.map((row, rowIndex) => (
                            <div key={rowIndex} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_auto] items-center gap-2">
                                <Input
                                    aria-label={`${label} ${t('plugins.keyPlaceholder')} ${rowIndex + 1}`}
                                    className={MCP_CODE}
                                    value={row.key}
                                    onChange={(e) => {
                                        const next = rows.map((item, i) => i === rowIndex ? { ...item, key: e.target.value } : item);
                                        syncKeyValues(field, next);
                                    }}
                                    placeholder={t('plugins.keyPlaceholder')}
                                    spellCheck={false}
                                />
                                <Input
                                    aria-label={`${label} ${t('plugins.valuePlaceholder')} ${rowIndex + 1}`}
                                    className={MCP_CODE}
                                    value={row.value}
                                    onChange={(e) => {
                                        const next = rows.map((item, i) => i === rowIndex ? { ...item, value: e.target.value } : item);
                                        syncKeyValues(field, next);
                                    }}
                                    placeholder={t('plugins.valuePlaceholder')}
                                    spellCheck={false}
                                />
                                <Button
                                    type="button"
                                    variant="unstyled"
                                    size="none"
                                    aria-label={t('plugins.removeRow')}
                                    onClick={() => syncKeyValues(field, rows.filter((_, i) => i !== rowIndex))}
                                    className={cn('inline-grid size-9 place-items-center rounded-md border border-border bg-paper text-muted-foreground transition-colors hover:border-border-strong hover:bg-hover hover:text-destructive', BRAND_FOCUS)}
                                >
                                    <Trash2 className="size-3.5" aria-hidden="true" />
                                </Button>
                            </div>
                        ))
                    )}
                    <Button
                        type="button"
                        variant="unstyled"
                        size="none"
                        onClick={() => syncKeyValues(field, [...rows, { key: '', value: '' }])}
                        className={cn('inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-paper px-2.5 py-1.5 text-ui-sm font-medium text-body transition-colors hover:border-border-strong hover:bg-hover hover:text-foreground', BRAND_FOCUS)}
                    >
                        <Plus className="size-3.5" aria-hidden="true" />
                        <span>{addLabel}</span>
                    </Button>
                </div>
            </div>
        )
    );

    return (
        <>
            <div className={GROUP}>
                {text('mcp-server-name', t('plugins.name'), 'name', 'my-server', true)}
                <div className={FIELD}>
                    <div className={FIELD_HEAD}><span id="mcp-transport-label">{t('plugins.transport')}</span></div>
                    <RadioGroup
                        aria-labelledby="mcp-transport-label"
                        value={transportValue}
                        onValueChange={(value) => {
                            const nextTransport = value as MCPServerConfig['transport'];
                            if (nextTransport === 'stdio' && !allowCustomStdio) return;
                            onField(index, 'transport', nextTransport);
                        }}
                        className="grid grid-cols-3 gap-1 rounded-xl bg-muted p-1"
                    >
                        {TRANSPORTS.map((option) => {
                            const disabled = option.value === 'stdio' && !allowCustomStdio;
                            return (
                                <RadioGroupItem
                                    key={option.value}
                                    value={option.value}
                                    disabled={disabled}
                                    className={cn(
                                        'grid gap-0.5 rounded-md p-2 text-center transition-[background-color,box-shadow] focus-visible:ring-0 focus-visible:outline-offset-1',
                                        'not-aria-checked:enabled:hover:bg-card/55 aria-checked:bg-card aria-checked:shadow-control',
                                        'disabled:cursor-not-allowed disabled:opacity-50',
                                        BRAND_FOCUS,
                                    )}
                                >
                                    <span className="text-ui-base font-semibold text-foreground">{option.labelKey}</span>
                                    <small className="text-caption text-muted-foreground">{t(option.captionKey)}</small>
                                </RadioGroupItem>
                            );
                        })}
                    </RadioGroup>
                    {stdioBlocked && (
                        <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive-soft px-3 py-2 text-ui-sm leading-relaxed text-destructive">
                            {t('plugins.stdioDisabledByPolicy')}
                        </div>
                    )}
                    <p className={HELP}>{t('plugins.transportHelp')}</p>
                </div>
            </div>

            <div className={GROUP}>
                <div className="flex items-center justify-between gap-2">
                    <h5 className="m-0 text-xs font-semibold text-muted-foreground">{t('plugins.sectionConnection')}</h5>
                    <div className="inline-flex items-center gap-1.5">
                        <Switch
                            id="mcp-raw-json-switch"
                            size="sm"
                            checked={rawJsonMode}
                            aria-label={t('plugins.rawJson')}
                            onCheckedChange={() => handleToggleRawJson()}
                        />
                        <label
                            htmlFor="mcp-raw-json-switch"
                            className={cn(
                                'inline-flex cursor-pointer items-center gap-1 text-caption font-medium transition-colors select-none',
                                rawJsonMode ? 'text-brand' : 'text-muted-foreground hover:text-foreground',
                            )}
                        >
                            <Code className="size-3" aria-hidden="true" />
                            <span>{t('plugins.rawJson')}</span>
                        </label>
                    </div>
                </div>
                {rawJsonError && (
                    <p role="alert" className="m-0 text-ui-sm text-destructive">{rawJsonError}</p>
                )}
                {stdio ? (
                    <>
                        <div className={ROW}>
                            {text('mcp-server-command', t('plugins.command'), 'command', 'npx / python')}
                            {text('mcp-server-script', t('plugins.scriptArgs'), 'script', 'server.py')}
                        </div>
                        {allowCustomStdio && allowedStdioCommands && allowedStdioCommands.length > 0 && (
                            <p className={HELP}>
                                {t('plugins.stdioAllowedCommandsHint').replace('{commands}', allowedStdioCommands.join(', '))}
                            </p>
                        )}
                        {rawJsonMode ? (
                            <FormField
                                id="mcp-server-args"
                                label={t('plugins.arguments')}
                                error={fieldErrors?.args_input}
                                controlClassName={MCP_CODE}
                                value={server.args_input ?? JSON.stringify(server.args || [])}
                                onChange={(e) => { setRawJsonError(null); onField(index, 'args_input', e.target.value); }}
                                placeholder='["-y", "some-mcp-server"]'
                                spellCheck={false}
                            />
                        ) : (
                            <div className={FIELD}>
                                <div className={FIELD_HEAD}>
                                    <span className="whitespace-nowrap">{t('plugins.arguments')}</span>
                                </div>
                                <div className="flex flex-col gap-2">
                                    {argRows.length === 0 ? (
                                        <p className={HELP}>{t('plugins.noArguments')}</p>
                                    ) : (
                                        argRows.map((arg, rowIndex) => (
                                            <div key={rowIndex} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
                                                <Input
                                                    aria-label={`${t('plugins.arguments')} ${rowIndex + 1}`}
                                                    className={MCP_CODE}
                                                    value={arg.value}
                                                    onChange={(e) => {
                                                        const next = argRows.map((item, i) => i === rowIndex ? { value: e.target.value, isPlaceholder: false } : item);
                                                        syncArgs(next);
                                                    }}
                                                    placeholder={t('plugins.argumentPlaceholder')}
                                                    spellCheck={false}
                                                />
                                                <Button
                                                    type="button"
                                                    variant="unstyled"
                                                    size="none"
                                                    aria-label={t('plugins.removeRow')}
                                                    onClick={() => syncArgs(argRows.filter((_, i) => i !== rowIndex))}
                                                    className={cn('inline-grid size-9 place-items-center rounded-md border border-border bg-paper text-muted-foreground transition-colors hover:border-border-strong hover:bg-hover hover:text-destructive', BRAND_FOCUS)}
                                                >
                                                    <Trash2 className="size-3.5" aria-hidden="true" />
                                                </Button>
                                            </div>
                                        ))
                                    )}
                                    <Button
                                        type="button"
                                        variant="unstyled"
                                        size="none"
                                        onClick={() => syncArgs([...argRows, { value: '', isPlaceholder: true }])}
                                        className={cn('inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-paper px-2.5 py-1.5 text-ui-sm font-medium text-body transition-colors hover:border-border-strong hover:bg-hover hover:text-foreground', BRAND_FOCUS)}
                                    >
                                        <Plus className="size-3.5" aria-hidden="true" />
                                        <span>{t('plugins.addArgument')}</span>
                                    </Button>
                                </div>
                            </div>
                        )}
                        {mapping('mcp-server-env', t('plugins.environment'), 'env_input', envRows, server.env, '{"API_KEY": "..."}', t('plugins.addEnvVar'))}
                    </>
                ) : (
                    <>
                        {text('mcp-server-url', t('plugins.url'), 'url', 'https://example.com/mcp', true)}
                        {mapping('mcp-server-headers', t('plugins.headers'), 'headers_input', headerRows, server.headers, '{"Authorization": "Bearer ..."}', t('plugins.addHeader'))}
                    </>
                )}
            </div>

            <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen} className="border-t border-border pt-[18px]">
                <CollapsibleTrigger
                    className={cn('group/adv inline-flex w-fit items-center gap-1.5 rounded-sm text-ui-base font-semibold text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-offset-[3px]', BRAND_FOCUS)}
                >
                    <ChevronRight className="size-3.5 transition-transform group-data-panel-open/adv:rotate-90" aria-hidden="true" />
                    {t('plugins.sectionAdvanced')}
                </CollapsibleTrigger>
                <CollapsibleContent>
                    <div className={cn(GROUP, 'mt-[18px] animate-rise-sm [animation-duration:260ms]')}>
                        {text('mcp-server-description', t('plugins.description'), 'description', t('plugins.descriptionPlaceholder'))}
                        <div className={ROW}>
                            {text('mcp-server-tool-prefix', t('plugins.toolPrefix'), 'tool_prefix', 'db', false, t('plugins.toolPrefixHelp'))}
                            {text('mcp-server-type', t('plugins.serverType'), 'server_type', 'service', false, t('plugins.serverTypeHelp'))}
                        </div>
                        <Button
                            type="button"
                            variant="unstyled"
                            size="none"
                            className="self-start rounded-sm border-0 bg-transparent p-0 text-ui-sm font-medium text-destructive hover:underline hover:underline-offset-[3px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-destructive"
                            onClick={() => onRemove(index)}
                        >
                            {t('plugins.deleteConfig')}
                        </Button>
                    </div>
                </CollapsibleContent>
            </Collapsible>
        </>
    );
};

export default McpSettings;
