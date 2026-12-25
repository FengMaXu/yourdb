import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Database, Eye, EyeOff, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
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
    providerLabel,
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
    /** When true, renders body content inside WorkspaceInspector without its own aside or header chrome. */
    embedded?: boolean;
}

/**
 * Inline guided setup drawer docked to the right side of the chat canvas on desktop
 * and rendered as a full-height sheet overlay below 720px.
 */
export const QuickSetupDrawer: React.FC<QuickSetupDrawerProps> = ({
    step,
    onStepChange,
    onClose,
    embedded = false,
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

    const wasReadyOnMountRef = useRef(readiness.ready);

    // Automatically close once both model and database become ready.
    // In embedded mode, only auto-close when transitioning from unready -> ready so opening the Setup tab while already configured stays open.
    useEffect(() => {
        if (!readiness.ready) {
            wasReadyOnMountRef.current = false;
            return;
        }
        if (!embedded || !wasReadyOnMountRef.current) {
            onClose();
        }
    }, [embedded, readiness.ready, onClose]);

    // Allow Escape to dismiss the standalone drawer (WorkspaceInspector / AppShell owns Escape in embedded mode).
    useEffect(() => {
        if (embedded) return;
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                onClose();
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [embedded, onClose]);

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

    const bodyContent = (
            <div className={cn('scrollable-area flex min-h-0 flex-1 flex-col justify-between bg-[var(--frame-surface)]', embedded ? 'px-[22px] py-5' : 'p-5')}>
                <div>
                    {/* Compact Two-Step Indicator */}
                    <nav
                        aria-label={t('setup.drawer.title')}
                        className="mb-5 flex items-center gap-2 border-b border-border pb-4"
                    >
                        <Button
                            type="button"
                            variant="unstyled"
                            size="none"
                            onClick={() => onStepChange('model')}
                            aria-current={step === 'model' ? 'step' : undefined}
                            className={cn(
                                'inline-flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-ui-sm transition-colors focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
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
                        </Button>
                        <span className="text-xs text-border-strong" aria-hidden="true">/</span>
                        <Button
                            type="button"
                            variant="unstyled"
                            size="none"
                            onClick={() => onStepChange('database')}
                            aria-current={step === 'database' ? 'step' : undefined}
                            className={cn(
                                'inline-flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-ui-sm transition-colors focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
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
                        </Button>
                    </nav>

                    {/* Step 1: Model */}
                    {step === 'model' && (
                        <form className="flex flex-col gap-4" onSubmit={(e) => void handleSaveModel(e)}>
                            <div className={UI.field}>
                                <label className="text-ui-sm font-medium text-foreground" htmlFor="quick-setup-provider">
                                    {t('setup.drawer.provider')}
                                </label>
                                <NativeSelect
                                    id="quick-setup-provider"
                                    className={cn(UI.select, 'h-9 text-ui-base')}
                                    value={providerId}
                                    onChange={(e) => handleProviderChange(e.target.value)}
                                >
                                    {PROVIDER_IDS.map((id) => (
                                        <option key={id} value={id}>
                                            {providerLabel(id, t)}
                                        </option>
                                    ))}
                                </NativeSelect>
                            </div>

                            <div className={UI.field}>
                                <div className="flex items-center justify-between gap-2">
                                    <label className="text-ui-sm font-medium text-foreground" htmlFor="quick-setup-api-key">
                                        {t('setup.drawer.apiKey')}
                                    </label>
                                    <a
                                        href={selectedProvider.apiKeyUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="text-xs font-medium text-brand no-underline hover:underline"
                                    >
                                        {t('setup.drawer.getApiKey')}
                                    </a>
                                </div>
                                <div className={UI.inputGroup}>
                                    <Input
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
                                        className={cn(UI.mono, 'h-9 text-ui-sm')}
                                    />
                                    <Button
                                        type="button"
                                        variant="unstyled"
                                        size="none"
                                        data-adorn
                                        className={UI.inputAdorn}
                                        onClick={() => setShowApiKey((prev) => !prev)}
                                        aria-label={showApiKey ? t('settings.hidePassword') : t('settings.showPassword')}
                                        aria-pressed={showApiKey}
                                    >
                                        {showApiKey ? <EyeOff size={15} /> : <Eye size={15} />}
                                    </Button>
                                </div>
                            </div>

                            {/* Optional Model & Base URL disclosure */}
                            <div>
                                <Button
                                    type="button"
                                    variant="unstyled"
                                    size="none"
                                    onClick={() => setShowAdvancedModel((prev) => !prev)}
                                    aria-expanded={showAdvancedModel}
                                    className="inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-xs font-medium text-muted-foreground hover:text-foreground"
                                >
                                    <ChevronDown
                                        size={14}
                                        className={cn('transition-transform', showAdvancedModel && 'rotate-180')}
                                        aria-hidden="true"
                                    />
                                    <span>{t('setup.drawer.advanced')}</span>
                                </Button>
                                {showAdvancedModel && (
                                    <div className="mt-2.5 flex flex-col gap-3 rounded-lg border border-border bg-paper p-3">
                                        <div className={UI.field}>
                                            <label className="text-xs font-medium text-foreground" htmlFor="quick-setup-model-name">
                                                {t('settings.modelName')}
                                            </label>
                                            <Input
                                                id="quick-setup-model-name"
                                                list="quick-setup-provider-models"
                                                type="text"
                                                spellCheck={false}
                                                value={modelName}
                                                onChange={(e) => setModelName(e.target.value)}
                                                className={cn(UI.mono, 'h-8 text-ui-sm')}
                                            />
                                            <datalist id="quick-setup-provider-models">
                                                {selectedProvider.models.map((m) => (
                                                    <option key={m} value={m} />
                                                ))}
                                            </datalist>
                                        </div>
                                        <div className={UI.field}>
                                            <label className="text-xs font-medium text-foreground" htmlFor="quick-setup-base-url">
                                                {t('settings.apiBaseUrl')}
                                            </label>
                                            <Input
                                                id="quick-setup-base-url"
                                                type="text"
                                                spellCheck={false}
                                                value={baseUrl}
                                                onChange={(e) => handleBaseUrlChange(e.target.value)}
                                                className={cn(UI.mono, 'h-8 text-ui-sm')}
                                            />
                                        </div>
                                    </div>
                                )}
                            </div>

                            {modelFeedback && (
                                <div
                                    className={cn(UI.alert, 'py-2 text-ui-sm')}
                                    data-tone={modelFeedback.success ? 'ok' : 'error'}
                                    role={modelFeedback.success ? 'status' : 'alert'}
                                >
                                    <span>{modelFeedback.message}</span>
                                </div>
                            )}

                            <div className="flex items-center gap-2 pt-1">
                                <Button
                                    type="button"
                                    variant="outline"
                                    onClick={() => void handleTestModel()}
                                    disabled={isTestingModel || isSavingModel || !apiKey.trim()}
                                    busy={isTestingModel}
                                    className="flex-1 text-ui-sm"
                                >
                                    {isTestingModel ? t('settings.testing') : t('setup.model.test')}
                                </Button>
                                <Button
                                    type="submit"
                                    disabled={isSavingModel || isTestingModel || !apiKey.trim()}
                                    busy={isSavingModel}
                                    className="flex-1 text-ui-sm"
                                >
                                    {t('setup.drawer.saveContinue')}
                                </Button>
                            </div>
                        </form>
                    )}

                    {/* Step 2: Database */}
                    {step === 'database' && (
                        <div className="flex flex-col gap-4">
                            {/* Prominent Sample SQLite shortcut */}
                            <div className="rounded-xl border border-border bg-paper p-4">
                                <div className="flex items-center gap-2 text-ui-base font-semibold text-foreground">
                                    <Database size={15} className="text-brand" aria-hidden="true" />
                                    <span>{t('setup.drawer.sampleCardTitle')}</span>
                                </div>
                                <p className="mt-1 mb-3 text-ui-sm leading-[1.55] text-muted-foreground">
                                    {t('setup.drawer.sampleDesc')}
                                </p>
                                <Button
                                    type="button"
                                    onClick={() => void handleConnectSample()}
                                    disabled={isConnectingSample || isSavingDb}
                                    busy={isConnectingSample}
                                    className="w-full text-ui-sm"
                                >
                                    {t('setup.database.sample')}
                                </Button>
                                {sampleFeedback && (
                                    <p
                                        className={cn('mt-2 mb-0 text-ui-sm', sampleFeedback.success ? 'text-success' : 'text-destructive')}
                                        role={sampleFeedback.success ? 'status' : 'alert'}
                                    >
                                        {sampleFeedback.message}
                                    </p>
                                )}
                            </div>

                            {/* Collapsible Custom Database Form */}
                            <div className="border-t border-border pt-3">
                                <Button
                                    type="button"
                                    variant="unstyled"
                                    size="none"
                                    onClick={() => setShowCustomDb((prev) => !prev)}
                                    aria-expanded={showCustomDb}
                                    className="flex w-full cursor-pointer items-center justify-between border-0 bg-transparent py-1 text-left text-ui-sm font-medium text-foreground hover:text-brand"
                                >
                                    <span>{t('setup.drawer.customDbToggle')}</span>
                                    <ChevronDown
                                        size={15}
                                        className={cn('text-muted-foreground transition-transform', showCustomDb && 'rotate-180')}
                                        aria-hidden="true"
                                    />
                                </Button>

                                {showCustomDb && (
                                    <form className="mt-3 flex flex-col gap-3" onSubmit={(e) => void handleSaveDb(e)}>
                                        <div className={UI.field}>
                                            <label className="text-ui-sm font-medium text-foreground" htmlFor="quick-setup-db-driver">
                                                {t('settings.dbDriver')}
                                            </label>
                                            <NativeSelect
                                                id="quick-setup-db-driver"
                                                className={cn(UI.select, 'h-9 text-ui-sm')}
                                                value={dbDriver}
                                                onChange={(e) => handleDbDriverChange(e.target.value as DatabaseDriver)}
                                            >
                                                <option value="mysql">MySQL</option>
                                                <option value="postgres">PostgreSQL</option>
                                                <option value="sqlite">SQLite</option>
                                            </NativeSelect>
                                        </div>

                                        {dbDriver !== 'sqlite' && (
                                            <>
                                                <div className="grid grid-cols-3 gap-2">
                                                    <div className={cn(UI.field, 'col-span-2')}>
                                                        <label className="text-ui-sm font-medium text-foreground" htmlFor="quick-setup-db-host">
                                                            {t('settings.dbHost')}
                                                        </label>
                                                        <Input
                                                            id="quick-setup-db-host"
                                                            type="text"
                                                            spellCheck={false}
                                                            placeholder="localhost"
                                                            value={dbHost}
                                                            onChange={(e) => setDbHost(e.target.value)}
                                                            className={cn(UI.mono, 'h-9 text-ui-sm')}
                                                        />
                                                    </div>
                                                    <div className={UI.field}>
                                                        <label className="text-ui-sm font-medium text-foreground" htmlFor="quick-setup-db-port">
                                                            {t('settings.dbPort')}
                                                        </label>
                                                        <Input
                                                            id="quick-setup-db-port"
                                                            type="number"
                                                            placeholder={String(DB_DRIVER_DEFAULTS[serverDriver].port)}
                                                            value={dbPort}
                                                            onChange={(e) => setDbPort(parseInt(e.target.value, 10) || DB_DRIVER_DEFAULTS[serverDriver].port)}
                                                            className={cn(UI.mono, 'h-9 text-ui-sm')}
                                                        />
                                                    </div>
                                                </div>

                                                <div className="grid grid-cols-2 gap-2">
                                                    <div className={UI.field}>
                                                        <label className="text-ui-sm font-medium text-foreground" htmlFor="quick-setup-db-user">
                                                            {t('settings.dbUser')}
                                                        </label>
                                                        <Input
                                                            id="quick-setup-db-user"
                                                            type="text"
                                                            spellCheck={false}
                                                            placeholder={DB_DRIVER_DEFAULTS[serverDriver].user}
                                                            value={dbUser}
                                                            onChange={(e) => setDbUser(e.target.value)}
                                                            className={cn(UI.mono, 'h-9 text-ui-sm')}
                                                        />
                                                    </div>
                                                    <div className={UI.field}>
                                                        <label className="text-ui-sm font-medium text-foreground" htmlFor="quick-setup-db-password">
                                                            {t('settings.dbPassword')}
                                                        </label>
                                                        <Input
                                                            id="quick-setup-db-password"
                                                            type="password"
                                                            placeholder="••••••••"
                                                            value={dbPassword}
                                                            onChange={(e) => setDbPassword(e.target.value)}
                                                            className={cn(UI.mono, 'h-9 text-ui-sm')}
                                                        />
                                                    </div>
                                                </div>
                                            </>
                                        )}

                                        <div className={UI.field}>
                                            <label className="text-ui-sm font-medium text-foreground" htmlFor="quick-setup-db-name">
                                                {t(dbDriver === 'sqlite' ? 'settings.dbFile' : 'settings.dbDatabase')}
                                            </label>
                                            <Input
                                                id="quick-setup-db-name"
                                                type="text"
                                                spellCheck={false}
                                                placeholder={dbDriver === 'sqlite' ? '/path/to/sales.sqlite' : t('settings.dbDatabasePlaceholder')}
                                                value={dbDriver === 'sqlite' ? dbFile : dbName}
                                                onChange={(e) => (dbDriver === 'sqlite' ? setDbFile : setDbName)(e.target.value)}
                                                className={cn(UI.mono, 'h-9 text-ui-sm')}
                                            />
                                        </div>

                                        {dbFeedback && (
                                            <div
                                                className={cn(UI.alert, 'py-2 text-ui-sm')}
                                                data-tone={dbFeedback.success ? 'ok' : 'error'}
                                                role={dbFeedback.success ? 'status' : 'alert'}
                                            >
                                                <span>{dbFeedback.message}</span>
                                            </div>
                                        )}

                                        <div className="flex items-center gap-2 pt-1">
                                            <Button
                                                type="button"
                                                variant="outline"
                                                onClick={() => void handleTestDb()}
                                                disabled={isTestingDb || isSavingDb}
                                                busy={isTestingDb}
                                                className="flex-1 text-ui-sm"
                                            >
                                                {isTestingDb ? t('settings.testing') : t('setup.model.test')}
                                            </Button>
                                            <Button
                                                type="submit"
                                                disabled={isSavingDb || isTestingDb}
                                                busy={isSavingDb}
                                                className="flex-1 text-ui-sm"
                                            >
                                                {t('setup.drawer.saveConnect')}
                                            </Button>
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
                            <p className="m-0 text-ui-sm font-medium text-foreground">
                                {t('setup.drawer.sampleHeading')}
                            </p>
                            <p className="mt-1 mb-3 text-xs leading-[1.55] text-muted-foreground">
                                {t('setup.drawer.sampleDesc')}
                            </p>
                            <Button
                                type="button"
                                variant="outline"
                                onClick={() => void handleConnectSample()}
                                disabled={isConnectingSample}
                                busy={isConnectingSample}
                                className="w-full text-ui-sm"
                            >
                                {t('setup.database.sample')}
                            </Button>
                            {sampleFeedback && (
                                <p
                                    className={cn('mt-2 mb-0 text-xs', sampleFeedback.success ? 'text-success' : 'text-destructive')}
                                    role={sampleFeedback.success ? 'status' : 'alert'}
                                >
                                    {sampleFeedback.message}
                                </p>
                            )}
                        </div>
                    </div>
                )}
            </div>
    );

    if (embedded) {
        return bodyContent;
    }

    return (
        <aside
            aria-label={t('setup.drawer.title')}
            className="flex h-full w-[340px] shrink-0 flex-col border-l border-border bg-background max-[720px]:fixed max-[720px]:inset-0 max-[720px]:z-40 max-[720px]:w-full max-[720px]:border-l-0"
        >
            {/* Header */}
            <div className="flex h-14 shrink-0 items-center justify-between border-b border-border px-5">
                <h2 className="m-0 text-ui-md font-semibold tracking-[-0.01em] text-foreground">
                    {t('setup.drawer.title')}
                </h2>
                <Button
                    type="button"
                    variant="unstyled"
                    size="none"
                    onClick={onClose}
                    aria-label={t('setup.drawer.close')}
                    className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted-foreground transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                >
                    <X size={16} aria-hidden="true" />
                </Button>
            </div>

            {bodyContent}
        </aside>
    );
};
