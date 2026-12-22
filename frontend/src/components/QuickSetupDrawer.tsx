import React, { useEffect, useState } from 'react';
import { Check, ChevronDown, Database, Eye, EyeOff, LoaderCircle, X } from 'lucide-react';
import type { AIConfig, DatabaseDriver } from '../api/client';
import {
    getConfigViaRuntime,
    saveConfigViaRuntime,
    testDbViaRuntime,
    testLlmViaRuntime,
} from '../api/runtime-client';
import { useLanguage } from '../context/LanguageContext';
import { useReadiness, type ProbeResult } from '../hooks/useReadiness';
import { cn } from '@/lib/utils';
import {
    DB_DRIVER_DEFAULTS,
    DB_DRIVERS,
    PROVIDER_IDS,
    PROVIDER_REGISTRY,
    detectActiveProvider,
    type ServerDatabaseDriver,
} from './provider-registry';
import { UI } from './workspace-ui';

export type SetupDrawerStep = 'model' | 'database';

function normalizeEndpoint(url: string): string {
    const trimmed = url.trim();
    if (!trimmed) return '';
    try {
        const parsed = new URL(trimmed);
        if (parsed.host) {
            const auth = parsed.username || parsed.password
                ? `${parsed.username}${parsed.password ? `:${parsed.password}` : ''}@`
                : '';
            const pathname = parsed.pathname.replace(/\/+$/, '');
            return `${parsed.protocol.toLowerCase()}//${auth}${parsed.host.toLowerCase()}${pathname}${parsed.search}${parsed.hash}`;
        }
    } catch {
        // Preserve raw casing for incomplete/non-URL input without folding path or query.
    }
    return trimmed.replace(/\/+$/, '');
}

function getCredentialScopeKey(providerId: string, baseUrl: string): string {
    const reg = PROVIDER_REGISTRY[providerId] ?? PROVIDER_REGISTRY.DeepSeek;
    const resolvedBaseUrl = baseUrl.trim() || reg.baseUrl;
    return `${providerId}::${normalizeEndpoint(resolvedBaseUrl)}`;
}

export interface QuickSetupDrawerProps {
    step: SetupDrawerStep;
    onStepChange: (step: SetupDrawerStep) => void;
    onClose: () => void;
}

/**
 * Inline guided setup drawer docked to the right side of the chat canvas on desktop
 * and rendered as a full-height sheet overlay below 720px.
 */
export const QuickSetupDrawer: React.FC<QuickSetupDrawerProps> = ({
    step,
    onStepChange,
    onClose,
}) => {
    const { t } = useLanguage();
    const readiness = useReadiness();

    // Step 1: Model state
    const [providerId, setProviderId] = useState<string>('DeepSeek');
    const [apiKeysByScope, setApiKeysByScope] = useState<Record<string, string>>({});
    const [baseUrl, setBaseUrl] = useState(PROVIDER_REGISTRY.DeepSeek.baseUrl);
    const [modelName, setModelName] = useState<string>(PROVIDER_REGISTRY.DeepSeek.models[0]);
    const [showApiKey, setShowApiKey] = useState(false);
    const [showAdvancedModel, setShowAdvancedModel] = useState(false);
    const [isTestingModel, setIsTestingModel] = useState(false);
    const [isSavingModel, setIsSavingModel] = useState(false);
    const [modelFeedback, setModelFeedback] = useState<ProbeResult | null>(null);

    // Step 2: Database state
    const [isConnectingSample, setIsConnectingSample] = useState(false);
    const [sampleFeedback, setSampleFeedback] = useState<ProbeResult | null>(null);
    const [showCustomDb, setShowCustomDb] = useState(Boolean(readiness.databaseProblem));
    const [dbDriver, setDbDriver] = useState<DatabaseDriver>('mysql');
    const [serverDriver, setServerDriver] = useState<ServerDatabaseDriver>('mysql');
    const [dbHost, setDbHost] = useState('localhost');
    const [dbPort, setDbPort] = useState(DB_DRIVER_DEFAULTS.mysql.port);
    const [dbUser, setDbUser] = useState(DB_DRIVER_DEFAULTS.mysql.user);
    const [dbPassword, setDbPassword] = useState('');
    const [dbName, setDbName] = useState('');
    const [dbFile, setDbFile] = useState('');
    const [isTestingDb, setIsTestingDb] = useState(false);
    const [isSavingDb, setIsSavingDb] = useState(false);
    const [dbFeedback, setDbFeedback] = useState<ProbeResult | null>(null);

    // Automatically close once both model and database are ready.
    useEffect(() => {
        if (readiness.ready) {
            onClose();
        }
    }, [readiness.ready, onClose]);

    // Allow Escape to dismiss the drawer.
    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                onClose();
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [onClose]);

    // Pre-populate fields from the current runtime config when opened.
    useEffect(() => {
        let cancelled = false;
        const loadConfig = async () => {
            try {
                const cfg = (await getConfigViaRuntime()) as unknown as AIConfig;
                if (cancelled || !cfg) return;

                const detected = detectActiveProvider(cfg.base_url, cfg.provider) || 'DeepSeek';
                const reg = PROVIDER_REGISTRY[detected] ?? PROVIDER_REGISTRY.DeepSeek;
                const loadedBaseUrl = cfg.base_url || reg.baseUrl;
                const loadedScopeKey = getCredentialScopeKey(detected, loadedBaseUrl);
                setProviderId(detected);
                setBaseUrl(loadedBaseUrl);
                setModelName(cfg.model || reg.models[0]);

                const desktopSecrets = await window.dataAgent?.getStoredSecrets();
                if (cancelled) return;
                let loadedApiKey = '';
                if (cfg.api_key) {
                    loadedApiKey = cfg.api_key;
                } else if (
                    (detected === 'Anthropic' && desktopSecrets?.anthropic_api_key)
                    || (detected !== 'Anthropic' && desktopSecrets?.openai_api_key)
                ) {
                    loadedApiKey = '[configured_in_desktop]';
                }
                if (loadedApiKey) {
                    setApiKeysByScope((prev) => (
                        prev[loadedScopeKey] !== undefined
                            ? prev
                            : { ...prev, [loadedScopeKey]: loadedApiKey }
                    ));
                }

                const driver: DatabaseDriver = DB_DRIVERS.includes(cfg.driver as DatabaseDriver)
                    ? (cfg.driver as DatabaseDriver)
                    : 'mysql';
                const server: ServerDatabaseDriver = driver !== 'sqlite'
                    ? driver
                    : cfg.port === DB_DRIVER_DEFAULTS.postgres.port
                        ? 'postgres'
                        : 'mysql';
                setDbDriver(driver);
                setServerDriver(server);
                setDbHost(cfg.host || 'localhost');
                setDbPort(cfg.port || DB_DRIVER_DEFAULTS[server].port);
                setDbUser(cfg.user || DB_DRIVER_DEFAULTS[server].user);
                setDbPassword(cfg.password || '');
                if (driver === 'sqlite') setDbFile(cfg.database || '');
                else setDbName(cfg.database || '');
            } catch (error) {
                console.error('Failed to load config for QuickSetupDrawer:', error);
            }
        };
        void loadConfig();
        return () => {
            cancelled = true;
        };
    }, []);

    const selectedProvider = PROVIDER_REGISTRY[providerId] ?? PROVIDER_REGISTRY.DeepSeek;
    const resolvedBaseUrl = baseUrl.trim() || selectedProvider.baseUrl;
    const credentialScopeKey = getCredentialScopeKey(providerId, resolvedBaseUrl);
    const apiKey = apiKeysByScope[credentialScopeKey] ?? '';

    const setApiKeyForCurrentScope = (value: string) => {
        setApiKeysByScope((prev) => ({
            ...prev,
            [credentialScopeKey]: value,
        }));
    };

    const handleProviderChange = (nextId: string) => {
        const reg = PROVIDER_REGISTRY[nextId];
        setProviderId(nextId);
        if (reg) {
            setBaseUrl(reg.baseUrl);
            setModelName(reg.models[0]);
        }
        setShowApiKey(false);
        setModelFeedback(null);
    };

    const handleBaseUrlChange = (nextBaseUrl: string) => {
        setBaseUrl(nextBaseUrl);
        setModelFeedback(null);
    };

    const handleTestModel = async () => {
        const rawKey = apiKey.trim();
        if (!rawKey) return;
        setIsTestingModel(true);
        setModelFeedback(null);
        try {
            const keyToSend = !rawKey.startsWith('[') ? rawKey : '';
            const res = await testLlmViaRuntime({
                provider: providerId === 'Anthropic' ? 'anthropic' : 'openai',
                base_url: resolvedBaseUrl,
                model: modelName.trim() || selectedProvider.models[0],
                ...(keyToSend ? { api_key: keyToSend } : {}),
            });
            setModelFeedback({ success: res.success, message: res.message });
        } catch (error) {
            setModelFeedback({
                success: false,
                message: error instanceof Error ? error.message : t('settings.dbTestFailed'),
            });
        } finally {
            setIsTestingModel(false);
        }
    };

    const handleSaveModel = async (event: React.FormEvent) => {
        event.preventDefault();
        const rawKey = apiKey.trim();
        if (!rawKey) return;
        setIsSavingModel(true);
        setModelFeedback(null);
        try {
            const keyToSend = !rawKey.startsWith('[') ? rawKey : '';
            const provider = providerId === 'Anthropic' ? 'anthropic' : 'openai';
            const resolvedModel = modelName.trim() || selectedProvider.models[0];

            if (window.dataAgent && keyToSend) {
                const stored = await window.dataAgent.saveSecrets({
                    openai_api_key: provider === 'openai' ? keyToSend : undefined,
                    anthropic_api_key: provider === 'anthropic' ? keyToSend : undefined,
                    default_model: resolvedModel,
                    openai_base_url: provider === 'openai' ? resolvedBaseUrl : undefined,
                });
                if (!stored.ok) throw new Error(t('settings.saveFailed'));
            }

            await saveConfigViaRuntime({
                provider,
                llm_enabled: true,
                api_key: keyToSend,
                base_url: resolvedBaseUrl,
                model: resolvedModel,
            });
            readiness.recheck();
            if (readiness.database !== 'ready') {
                onStepChange('database');
            }
        } catch (error) {
            setModelFeedback({
                success: false,
                message: error instanceof Error ? error.message : t('settings.saveFailed'),
            });
        } finally {
            setIsSavingModel(false);
        }
    };

    const handleConnectSample = async () => {
        setIsConnectingSample(true);
        setSampleFeedback(null);
        try {
            const result = await readiness.connectSampleDatabase();
            if (!result.success) {
                setSampleFeedback(result);
            } else if (readiness.model === 'missing' && step === 'database') {
                onStepChange('model');
            }
        } finally {
            setIsConnectingSample(false);
        }
    };

    const handleDbDriverChange = (nextDriver: DatabaseDriver) => {
        if (nextDriver !== 'sqlite') {
            const previous = DB_DRIVER_DEFAULTS[serverDriver];
            if (dbPort === previous.port) setDbPort(DB_DRIVER_DEFAULTS[nextDriver].port);
            if (dbUser === previous.user) setDbUser(DB_DRIVER_DEFAULTS[nextDriver].user);
            setServerDriver(nextDriver);
        }
        setDbDriver(nextDriver);
        setDbFeedback(null);
    };

    const dbPayload = () => ({
        driver: dbDriver,
        host: dbHost,
        port: dbPort,
        user: dbUser,
        password: dbPassword,
        database: dbDriver === 'sqlite' ? dbFile : dbName,
    });

    const handleTestDb = async () => {
        setIsTestingDb(true);
        setDbFeedback(null);
        try {
            const res = await testDbViaRuntime(dbPayload());
            setDbFeedback({ success: res.success, message: res.message });
        } catch (error) {
            setDbFeedback({
                success: false,
                message: error instanceof Error ? error.message : t('settings.dbTestFailed'),
            });
        } finally {
            setIsTestingDb(false);
        }
    };

    const handleSaveDb = async (event: React.FormEvent) => {
        event.preventDefault();
        setIsSavingDb(true);
        setDbFeedback(null);
        try {
            await saveConfigViaRuntime(dbPayload());
            readiness.recheck();
            setDbFeedback({ success: true, message: t('settings.dbSaveSuccess') });
        } catch (error) {
            setDbFeedback({
                success: false,
                message: error instanceof Error ? error.message : t('settings.dbSaveFailed'),
            });
        } finally {
            setIsSavingDb(false);
        }
    };

    return (
        <aside
            aria-label={t('setup.drawer.title')}
            className="flex h-full w-[340px] shrink-0 flex-col border-l border-border bg-white max-[720px]:fixed max-[720px]:inset-0 max-[720px]:z-40 max-[720px]:w-full max-[720px]:border-l-0"
        >
            {/* Header */}
            <div className="flex h-14 shrink-0 items-center justify-between border-b border-border px-5">
                <h2 className="m-0 text-[0.95rem] font-semibold tracking-[-0.01em] text-foreground">
                    {t('setup.drawer.title')}
                </h2>
                <button
                    type="button"
                    onClick={onClose}
                    aria-label={t('setup.drawer.close')}
                    className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted-foreground transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                >
                    <X size={16} aria-hidden="true" />
                </button>
            </div>

            {/* Body */}
            <div className="scrollable-area flex min-h-0 flex-1 flex-col justify-between p-5">
                <div>
                    {/* Compact Two-Step Indicator */}
                    <nav
                        aria-label={t('setup.drawer.title')}
                        className="mb-5 flex items-center gap-2 border-b border-border pb-4"
                    >
                        <button
                            type="button"
                            onClick={() => onStepChange('model')}
                            aria-current={step === 'model' ? 'step' : undefined}
                            className={cn(
                                'inline-flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-[0.8rem] transition-colors focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
                                step === 'model'
                                    ? 'font-semibold text-brand'
                                    : readiness.model === 'ready'
                                        ? 'font-medium text-success'
                                        : 'font-medium text-faint hover:text-foreground',
                            )}
                        >
                            {readiness.model === 'ready' ? (
                                <Check size={13} strokeWidth={2.5} aria-hidden="true" />
                            ) : step === 'model' ? (
                                <span className="size-2 rounded-full bg-brand" aria-hidden="true" />
                            ) : null}
                            <span>{t('setup.drawer.stepModel')}</span>
                        </button>
                        <span className="text-[0.75rem] text-border-strong" aria-hidden="true">/</span>
                        <button
                            type="button"
                            onClick={() => onStepChange('database')}
                            aria-current={step === 'database' ? 'step' : undefined}
                            className={cn(
                                'inline-flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-[0.8rem] transition-colors focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
                                step === 'database'
                                    ? 'font-semibold text-brand'
                                    : readiness.database === 'ready'
                                        ? 'font-medium text-success'
                                        : 'font-medium text-faint hover:text-foreground',
                            )}
                        >
                            {readiness.database === 'ready' ? (
                                <Check size={13} strokeWidth={2.5} aria-hidden="true" />
                            ) : step === 'database' ? (
                                <span className="size-2 rounded-full bg-brand" aria-hidden="true" />
                            ) : null}
                            <span>{t('setup.drawer.stepDatabase')}</span>
                        </button>
                    </nav>

                    {/* Step 1: Model */}
                    {step === 'model' && (
                        <form className="flex flex-col gap-4" onSubmit={(e) => void handleSaveModel(e)}>
                            <div className={UI.field}>
                                <label className="text-[0.8rem] font-medium text-foreground" htmlFor="quick-setup-provider">
                                    {t('setup.drawer.provider')}
                                </label>
                                <select
                                    id="quick-setup-provider"
                                    className={cn(UI.input, UI.select, 'h-9 text-[0.84rem]')}
                                    value={providerId}
                                    onChange={(e) => handleProviderChange(e.target.value)}
                                >
                                    {PROVIDER_IDS.map((id) => (
                                        <option key={id} value={id}>
                                            {PROVIDER_REGISTRY[id].label}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <div className={UI.field}>
                                <div className="flex items-center justify-between gap-2">
                                    <label className="text-[0.8rem] font-medium text-foreground" htmlFor="quick-setup-api-key">
                                        {t('setup.drawer.apiKey')}
                                    </label>
                                    <a
                                        href={selectedProvider.apiKeyUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="text-[0.76rem] font-medium text-brand no-underline hover:underline"
                                    >
                                        {t('setup.drawer.getApiKey')}
                                    </a>
                                </div>
                                <div className={UI.inputGroup}>
                                    <input
                                        id="quick-setup-api-key"
                                        type={showApiKey ? 'text' : 'password'}
                                        autoComplete="off"
                                        spellCheck={false}
                                        placeholder={t('setup.drawer.apiKeyPlaceholder')}
                                        value={apiKey}
                                        onChange={(e) => {
                                            setApiKeyForCurrentScope(e.target.value);
                                            setModelFeedback(null);
                                        }}
                                        className={cn(UI.input, UI.mono, 'h-9 text-[0.82rem]')}
                                    />
                                    <button
                                        type="button"
                                        data-adorn
                                        className={UI.inputAdorn}
                                        onClick={() => setShowApiKey((prev) => !prev)}
                                        aria-label={showApiKey ? t('settings.hidePassword') : t('settings.showPassword')}
                                        aria-pressed={showApiKey}
                                    >
                                        {showApiKey ? <EyeOff size={15} /> : <Eye size={15} />}
                                    </button>
                                </div>
                            </div>

                            {/* Optional Model & Base URL disclosure */}
                            <div>
                                <button
                                    type="button"
                                    onClick={() => setShowAdvancedModel((prev) => !prev)}
                                    aria-expanded={showAdvancedModel}
                                    className="inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-[0.76rem] font-medium text-muted-foreground hover:text-foreground"
                                >
                                    <ChevronDown
                                        size={14}
                                        className={cn('transition-transform', showAdvancedModel && 'rotate-180')}
                                        aria-hidden="true"
                                    />
                                    <span>{t('setup.drawer.advanced')}</span>
                                </button>
                                {showAdvancedModel && (
                                    <div className="mt-2.5 flex flex-col gap-3 rounded-lg border border-border bg-paper p-3">
                                        <div className={UI.field}>
                                            <label className="text-[0.76rem] font-medium text-foreground" htmlFor="quick-setup-model-name">
                                                {t('settings.modelName')}
                                            </label>
                                            <input
                                                id="quick-setup-model-name"
                                                list="quick-setup-provider-models"
                                                type="text"
                                                spellCheck={false}
                                                value={modelName}
                                                onChange={(e) => setModelName(e.target.value)}
                                                className={cn(UI.input, UI.mono, 'h-8 text-[0.8rem]')}
                                            />
                                            <datalist id="quick-setup-provider-models">
                                                {selectedProvider.models.map((m) => (
                                                    <option key={m} value={m} />
                                                ))}
                                            </datalist>
                                        </div>
                                        <div className={UI.field}>
                                            <label className="text-[0.76rem] font-medium text-foreground" htmlFor="quick-setup-base-url">
                                                {t('settings.apiBaseUrl')}
                                            </label>
                                            <input
                                                id="quick-setup-base-url"
                                                type="text"
                                                spellCheck={false}
                                                value={baseUrl}
                                                onChange={(e) => handleBaseUrlChange(e.target.value)}
                                                className={cn(UI.input, UI.mono, 'h-8 text-[0.8rem]')}
                                            />
                                        </div>
                                    </div>
                                )}
                            </div>

                            {modelFeedback && (
                                <div
                                    className={cn(UI.alert, 'py-2 text-[0.8rem]')}
                                    data-tone={modelFeedback.success ? 'ok' : 'error'}
                                    role={modelFeedback.success ? 'status' : 'alert'}
                                >
                                    <span>{modelFeedback.message}</span>
                                </div>
                            )}

                            <div className="flex items-center gap-2 pt-1">
                                <button
                                    type="button"
                                    onClick={() => void handleTestModel()}
                                    disabled={isTestingModel || isSavingModel || !apiKey.trim()}
                                    className={cn(UI.btn, 'flex-1 text-[0.82rem]')}
                                >
                                    {isTestingModel && <LoaderCircle size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                                    {isTestingModel ? t('settings.testing') : t('setup.model.test')}
                                </button>
                                <button
                                    type="submit"
                                    disabled={isSavingModel || isTestingModel || !apiKey.trim()}
                                    className={cn(UI.btn, UI.btnPrimary, 'flex-1 text-[0.82rem]')}
                                >
                                    {isSavingModel && <LoaderCircle size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                                    {t('setup.drawer.saveContinue')}
                                </button>
                            </div>
                        </form>
                    )}

                    {/* Step 2: Database */}
                    {step === 'database' && (
                        <div className="flex flex-col gap-4">
                            {/* Prominent Sample SQLite shortcut */}
                            <div className="rounded-xl border border-border bg-paper p-4">
                                <div className="flex items-center gap-2 text-[0.84rem] font-semibold text-foreground">
                                    <Database size={15} className="text-brand" aria-hidden="true" />
                                    <span>{t('setup.drawer.sampleCardTitle')}</span>
                                </div>
                                <p className="mt-1 mb-3 text-[0.78rem] leading-[1.55] text-muted-foreground">
                                    {t('setup.drawer.sampleDesc')}
                                </p>
                                <button
                                    type="button"
                                    onClick={() => void handleConnectSample()}
                                    disabled={isConnectingSample || isSavingDb}
                                    className={cn(UI.btn, UI.btnPrimary, 'w-full text-[0.82rem]')}
                                >
                                    {isConnectingSample && <LoaderCircle size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                                    {t('setup.database.sample')}
                                </button>
                                {sampleFeedback && (
                                    <p
                                        className={cn('mt-2 mb-0 text-[0.78rem]', sampleFeedback.success ? 'text-success' : 'text-destructive')}
                                        role={sampleFeedback.success ? 'status' : 'alert'}
                                    >
                                        {sampleFeedback.message}
                                    </p>
                                )}
                            </div>

                            {/* Collapsible Custom Database Form */}
                            <div className="border-t border-border pt-3">
                                <button
                                    type="button"
                                    onClick={() => setShowCustomDb((prev) => !prev)}
                                    aria-expanded={showCustomDb}
                                    className="flex w-full cursor-pointer items-center justify-between border-0 bg-transparent py-1 text-left text-[0.82rem] font-medium text-foreground hover:text-brand"
                                >
                                    <span>{t('setup.drawer.customDbToggle')}</span>
                                    <ChevronDown
                                        size={15}
                                        className={cn('text-muted-foreground transition-transform', showCustomDb && 'rotate-180')}
                                        aria-hidden="true"
                                    />
                                </button>

                                {showCustomDb && (
                                    <form className="mt-3 flex flex-col gap-3" onSubmit={(e) => void handleSaveDb(e)}>
                                        <div className={UI.field}>
                                            <label className="text-[0.78rem] font-medium text-foreground" htmlFor="quick-setup-db-driver">
                                                {t('settings.dbDriver')}
                                            </label>
                                            <select
                                                id="quick-setup-db-driver"
                                                className={cn(UI.input, UI.select, 'h-9 text-[0.82rem]')}
                                                value={dbDriver}
                                                onChange={(e) => handleDbDriverChange(e.target.value as DatabaseDriver)}
                                            >
                                                <option value="mysql">MySQL</option>
                                                <option value="postgres">PostgreSQL</option>
                                                <option value="sqlite">SQLite</option>
                                            </select>
                                        </div>

                                        {dbDriver !== 'sqlite' && (
                                            <>
                                                <div className="grid grid-cols-3 gap-2">
                                                    <div className={cn(UI.field, 'col-span-2')}>
                                                        <label className="text-[0.78rem] font-medium text-foreground" htmlFor="quick-setup-db-host">
                                                            {t('settings.dbHost')}
                                                        </label>
                                                        <input
                                                            id="quick-setup-db-host"
                                                            type="text"
                                                            spellCheck={false}
                                                            placeholder="localhost"
                                                            value={dbHost}
                                                            onChange={(e) => setDbHost(e.target.value)}
                                                            className={cn(UI.input, UI.mono, 'h-9 text-[0.8rem]')}
                                                        />
                                                    </div>
                                                    <div className={UI.field}>
                                                        <label className="text-[0.78rem] font-medium text-foreground" htmlFor="quick-setup-db-port">
                                                            {t('settings.dbPort')}
                                                        </label>
                                                        <input
                                                            id="quick-setup-db-port"
                                                            type="number"
                                                            placeholder={String(DB_DRIVER_DEFAULTS[serverDriver].port)}
                                                            value={dbPort}
                                                            onChange={(e) => setDbPort(parseInt(e.target.value, 10) || DB_DRIVER_DEFAULTS[serverDriver].port)}
                                                            className={cn(UI.input, UI.mono, 'h-9 text-[0.8rem]')}
                                                        />
                                                    </div>
                                                </div>

                                                <div className="grid grid-cols-2 gap-2">
                                                    <div className={UI.field}>
                                                        <label className="text-[0.78rem] font-medium text-foreground" htmlFor="quick-setup-db-user">
                                                            {t('settings.dbUser')}
                                                        </label>
                                                        <input
                                                            id="quick-setup-db-user"
                                                            type="text"
                                                            spellCheck={false}
                                                            placeholder={DB_DRIVER_DEFAULTS[serverDriver].user}
                                                            value={dbUser}
                                                            onChange={(e) => setDbUser(e.target.value)}
                                                            className={cn(UI.input, UI.mono, 'h-9 text-[0.8rem]')}
                                                        />
                                                    </div>
                                                    <div className={UI.field}>
                                                        <label className="text-[0.78rem] font-medium text-foreground" htmlFor="quick-setup-db-password">
                                                            {t('settings.dbPassword')}
                                                        </label>
                                                        <input
                                                            id="quick-setup-db-password"
                                                            type="password"
                                                            placeholder="••••••••"
                                                            value={dbPassword}
                                                            onChange={(e) => setDbPassword(e.target.value)}
                                                            className={cn(UI.input, UI.mono, 'h-9 text-[0.8rem]')}
                                                        />
                                                    </div>
                                                </div>
                                            </>
                                        )}

                                        <div className={UI.field}>
                                            <label className="text-[0.78rem] font-medium text-foreground" htmlFor="quick-setup-db-name">
                                                {t(dbDriver === 'sqlite' ? 'settings.dbFile' : 'settings.dbDatabase')}
                                            </label>
                                            <input
                                                id="quick-setup-db-name"
                                                type="text"
                                                spellCheck={false}
                                                placeholder={dbDriver === 'sqlite' ? '/path/to/sales.sqlite' : t('settings.dbDatabasePlaceholder')}
                                                value={dbDriver === 'sqlite' ? dbFile : dbName}
                                                onChange={(e) => (dbDriver === 'sqlite' ? setDbFile : setDbName)(e.target.value)}
                                                className={cn(UI.input, UI.mono, 'h-9 text-[0.8rem]')}
                                            />
                                        </div>

                                        {dbFeedback && (
                                            <div
                                                className={cn(UI.alert, 'py-2 text-[0.8rem]')}
                                                data-tone={dbFeedback.success ? 'ok' : 'error'}
                                                role={dbFeedback.success ? 'status' : 'alert'}
                                            >
                                                <span>{dbFeedback.message}</span>
                                            </div>
                                        )}

                                        <div className="flex items-center gap-2 pt-1">
                                            <button
                                                type="button"
                                                onClick={() => void handleTestDb()}
                                                disabled={isTestingDb || isSavingDb}
                                                className={cn(UI.btn, 'flex-1 text-[0.82rem]')}
                                            >
                                                {isTestingDb && <LoaderCircle size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                                                {isTestingDb ? t('settings.testing') : t('setup.model.test')}
                                            </button>
                                            <button
                                                type="submit"
                                                disabled={isSavingDb || isTestingDb}
                                                className={cn(UI.btn, UI.btnPrimary, 'flex-1 text-[0.82rem]')}
                                            >
                                                {isSavingDb && <LoaderCircle size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                                                {t('setup.drawer.saveConnect')}
                                            </button>
                                        </div>
                                    </form>
                                )}
                            </div>
                        </div>
                    )}
                </div>

                {/* Bottom Step 2 Preview Box on Step 1 (matches approved mockup) */}
                {step === 'model' && readiness.database !== 'ready' && (
                    <div className="mt-6 border-t border-border pt-5">
                        <div className="rounded-xl border border-border bg-paper p-4">
                            <p className="m-0 text-[0.82rem] font-medium text-foreground">
                                {t('setup.drawer.sampleHeading')}
                            </p>
                            <p className="mt-1 mb-3 text-[0.76rem] leading-[1.55] text-muted-foreground">
                                {t('setup.drawer.sampleDesc')}
                            </p>
                            <button
                                type="button"
                                onClick={() => void handleConnectSample()}
                                disabled={isConnectingSample}
                                className={cn(UI.btn, 'w-full text-[0.8rem]')}
                            >
                                {isConnectingSample && <LoaderCircle size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                                {t('setup.database.sample')}
                            </button>
                            {sampleFeedback && (
                                <p
                                    className={cn('mt-2 mb-0 text-[0.76rem]', sampleFeedback.success ? 'text-success' : 'text-destructive')}
                                    role={sampleFeedback.success ? 'status' : 'alert'}
                                >
                                    {sampleFeedback.message}
                                </p>
                            )}
                        </div>
                    </div>
                )}
            </div>
        </aside>
    );
};
