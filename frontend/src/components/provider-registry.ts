import type { DatabaseDriver } from '../api/client';

/** Server databases; SQLite is a file and has no host, port or user. */
export type ServerDatabaseDriver = Exclude<DatabaseDriver, 'sqlite'>;

export const DB_DRIVER_DEFAULTS: Record<ServerDatabaseDriver, { port: number; user: string }> = {
    mysql: { port: 3306, user: 'root' },
    postgres: { port: 5432, user: 'postgres' },
};

export const DB_DRIVERS: readonly DatabaseDriver[] = ['mysql', 'postgres', 'sqlite'];

export interface ProviderMeta {
    readonly label: string;
    readonly labelKey?: string;
    readonly letter: string;
    readonly baseUrl: string;
    readonly models: readonly string[];
    readonly apiKeyUrl: string;
}

export const PROVIDER_REGISTRY: Record<string, ProviderMeta> = {
    'DeepSeek':    { letter: 'D', label: 'DeepSeek',               baseUrl: 'https://api.deepseek.com',                         models: ['deepseek-chat', 'deepseek-reasoner'],                                            apiKeyUrl: 'https://platform.deepseek.com/api_keys' },
    'OpenAI':      { letter: 'O', label: 'OpenAI',                 baseUrl: 'https://api.openai.com/v1',                        models: ['gpt-4o', 'gpt-4o-mini', 'gpt-4-turbo', 'o1', 'o1-mini', 'o3-mini'],              apiKeyUrl: 'https://platform.openai.com/api-keys' },
    'Anthropic':   { letter: 'A', label: 'Anthropic',              baseUrl: 'https://api.anthropic.com/v1',                     models: ['claude-sonnet-4-20250514', 'claude-3-5-haiku-20241022', 'claude-3-opus-20240229'], apiKeyUrl: 'https://console.anthropic.com/settings/keys' },
    'Google':      { letter: 'G', label: 'Google',                 baseUrl: 'https://generativelanguage.googleapis.com/v1beta', models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'],                      apiKeyUrl: 'https://aistudio.google.com/apikey' },
    'Qwen':        { letter: 'Q', label: 'Qwen', labelKey: 'settings.provider.qwen',        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: ['qwen-max', 'qwen-plus', 'qwen-turbo', 'qwen-long'],                             apiKeyUrl: 'https://bailian.console.aliyun.com/' },
    'Z-AI':        { letter: 'Z', label: 'Z-AI / GLM', labelKey: 'settings.provider.zai',    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',             models: ['glm-4-plus', 'glm-4-flash', 'glm-4-long', 'glm-4'],                              apiKeyUrl: 'https://open.bigmodel.cn/usercenter/apikeys' },
    'Moonshot AI': { letter: 'M', label: 'Moonshot AI',            baseUrl: 'https://api.moonshot.cn/v1',                       models: ['moonshot-v1-128k', 'moonshot-v1-32k', 'moonshot-v1-8k'],                         apiKeyUrl: 'https://platform.moonshot.cn/console/api-keys' },
    'MiniMax':     { letter: 'M', label: 'MiniMax',                baseUrl: 'https://api.minimax.chat/v1',                      models: ['MiniMax-M1', 'abab6.5s-chat', 'abab5.5-chat'],                                   apiKeyUrl: 'https://platform.minimaxi.com/user-center/basic-information/interface-key' },
    'xAI':         { letter: 'X', label: 'xAI',                    baseUrl: 'https://api.x.ai/v1',                              models: ['grok-3', 'grok-3-mini', 'grok-2'],                                               apiKeyUrl: 'https://console.x.ai/' },
    'SiliconFlow': { letter: 'S', label: 'SiliconFlow', labelKey: 'settings.provider.siliconflow',  baseUrl: 'https://api.siliconflow.cn/v1',                    models: ['Qwen/Qwen3-235B-A22B', 'deepseek-ai/DeepSeek-V3', 'deepseek-ai/DeepSeek-R1'],    apiKeyUrl: 'https://cloud.siliconflow.cn/account/ak' },
};

export const PROVIDER_IDS: readonly string[] = Object.keys(PROVIDER_REGISTRY);

export function providerLabel(id: string, t: (key: string) => string): string {
    const provider = PROVIDER_REGISTRY[id];
    return provider.labelKey ? t(provider.labelKey) : provider.label;
}

export function detectActiveProvider(baseUrl: string | undefined, provider?: string): string | null {
    if (provider === 'anthropic') return 'Anthropic';
    if (baseUrl) {
        for (const [id, reg] of Object.entries(PROVIDER_REGISTRY)) {
            if (baseUrl.startsWith(reg.baseUrl) || reg.baseUrl.startsWith(baseUrl)) return id;
        }
    }
    if (provider === 'openai') return 'OpenAI';
    return null;
}
