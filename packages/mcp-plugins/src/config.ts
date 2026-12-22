import {
  assertOutboundUrlSyntaxAndLiteralAllowed,
  resolveWebHostOutboundPolicy,
  type OutboundTargetPolicy,
} from "@data-agent/database";
import { parseStringMap, type McpConnectionSpec, type McpPreset, type McpPresetValues } from "./presets.js";

/** Host policy governing whether and how custom stdio and outbound HTTP/SSE MCP plugins may be configured and connected. */
export interface McpTransportPolicy {
  /** Whether custom stdio plugins are allowed. Defaults to true when omitted. */
  readonly allowCustomStdio?: boolean;
  /**
   * Optional allowlist of executable commands permitted for custom stdio plugins (exact trimmed match).
   *
   * Trust boundary: this allowlist only constrains the executable name/path; custom plugin `script`
   * and `args` remain user-supplied. Never treat general-purpose interpreters, shells, or package
   * runners (e.g. `node`, `python`, `sh`, `npx`) as restricted plugins via this list on a shared
   * Web Host — use host-provided fixed startup configurations (`hostServers` or fixed `McpPreset`
   * definitions) instead.
   */
  readonly allowedStdioCommands?: readonly string[];
  /** Operator-configured outbound network target policy for HTTP/SSE plugins. */
  readonly outboundPolicy?: OutboundTargetPolicy;
}

export type McpConfigValidationOptions = McpTransportPolicy;

function assertPluginUrl(url: string, label: string, policy: OutboundTargetPolicy): string {
  const trimmed = url.trim();
  try {
    assertOutboundUrlSyntaxAndLiteralAllowed(trimmed, policy);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`MCP_CONFIG_INVALID: ${label} URL 不可用（${reason}）`);
  }
  return trimmed;
}

/**
 * General-purpose interpreters, shells, and package runners whose execution cannot be safely
 * constrained by command-name allowlisting alone when `script` and `args` are user-controlled.
 */
export const GENERAL_PURPOSE_STDIO_COMMANDS: ReadonlySet<string> = new Set([
  "node",
  "nodejs",
  "deno",
  "bun",
  "python",
  "python3",
  "py",
  "sh",
  "bash",
  "zsh",
  "dash",
  "fish",
  "cmd",
  "powershell",
  "pwsh",
  "npx",
  "npm",
  "pnpm",
  "yarn",
  "uvx",
  "uv",
  "ruby",
  "perl",
  "php",
  "env",
]);

/** Returns true when a command refers to a general-purpose interpreter, shell, or package runner. */
export function isGeneralPurposeStdioCommand(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed) return false;
  const base = trimmed.split(/[/\\]/).pop()?.toLowerCase() ?? "";
  const stem = base.replace(/\.(exe|cmd|bat|com|ps1)$/i, "");
  return GENERAL_PURPOSE_STDIO_COMMANDS.has(stem) || /^python\d+(\.\d+)?$/.test(stem);
}

/**
 * Environment variables that can alter dynamic linking, runtime injection, or executable resolution
 * and must not be overridden by user-configured stdio MCP plugins.
 */
export const BLOCKED_STDIO_ENV_KEYS: ReadonlySet<string> = new Set([
  "NODE_OPTIONS",
  "NODE_PATH",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "LD_AUDIT",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "DYLD_FRAMEWORK_PATH",
  "PYTHONPATH",
  "PYTHONHOME",
  "PYTHONSTARTUP",
  "PATH",
  "PATHEXT",
  "COMSPEC",
  "SHELL",
  "BASH_ENV",
  "ENV",
  "IFS",
  "PERL5OPT",
  "RUBYOPT",
  "ELECTRON_RUN_AS_NODE",
]);

function normalizeTransport(transport: unknown): string {
  return typeof transport === "string" && transport.trim() ? transport.trim().toLowerCase() : "stdio";
}

function normalizeAllowedCommands(commands: readonly string[] | undefined): ReadonlySet<string> | undefined {
  if (commands === undefined) return undefined;
  return new Set(commands.map((command) => command.trim()).filter(Boolean));
}

/**
 * Validates a custom stdio plugin configuration against host transport policy, command allowlist,
 * and blocked environment variable overrides.
 */
export function validateStdioPolicy(
  name: string,
  command: string | undefined,
  env: Readonly<Record<string, string>> | undefined,
  policy?: McpTransportPolicy,
): void {
  if (policy?.allowCustomStdio === false) {
    throw new Error(`MCP_CONFIG_INVALID: 当前主机策略已禁用自定义 stdio 插件（${name}），请改用 HTTP/SSE 或联系管理员配置允许列表`);
  }
  const allowed = normalizeAllowedCommands(policy?.allowedStdioCommands);
  if (allowed !== undefined) {
    const trimmedCommand = command?.trim() ?? "";
    if (!trimmedCommand || !allowed.has(trimmedCommand)) {
      throw new Error(`MCP_CONFIG_INVALID: 插件 "${name}" 的启动命令 "${trimmedCommand}" 不在主机允许列表中`);
    }
  }
  if (env) {
    for (const key of Object.keys(env)) {
      const normalized = key.trim().toUpperCase();
      if (BLOCKED_STDIO_ENV_KEYS.has(normalized)) {
        throw new Error(`MCP_CONFIG_INVALID: 插件 "${name}" 不允许覆盖受限环境变量 "${key}"`);
      }
    }
  }
}

/** Defense-in-depth validation of a resolved stdio connection spec before spawning a process. */
export function validateStdioConnectionSpec(spec: McpConnectionSpec, policy?: McpTransportPolicy): void {
  if (spec.transport !== "stdio") return;
  validateStdioPolicy(spec.id, spec.command, spec.env, policy);
}

/** One plugin as saved under the `mcp.config` metadata key. Secrets are stored as entered. */
export interface StoredMcpServer {
  readonly name: string;
  readonly enabled: boolean;
  /** Set for a preset plugin; its connection comes from the preset and `field_values`. */
  readonly preset?: string;
  readonly field_values?: McpPresetValues;
  readonly transport?: string;
  readonly command?: string;
  readonly script?: string;
  readonly args?: readonly string[];
  readonly url?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly headers?: Readonly<Record<string, string>>;
  readonly description?: string;
  readonly tool_prefix?: string;
  readonly server_type?: string;
  readonly tags?: readonly string[];
}

export interface StoredMcpConfig {
  readonly servers: readonly StoredMcpServer[];
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function stringMap(value: unknown, label: string): Record<string, string> | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value.trim() ? parseStringMap(value, label) : undefined;
  const map = record(value);
  if (!map || Object.values(map).some((item) => typeof item !== "string")) throw new Error(`MCP_CONFIG_INVALID: ${label} 必须是字符串键值对`);
  return map as Record<string, string>;
}

function fieldValues(value: unknown): Record<string, string | string[]> {
  const map = record(value) ?? {};
  const values: Record<string, string | string[]> = {};
  for (const [key, item] of Object.entries(map)) {
    if (typeof item === "string") values[key] = item;
    else if (Array.isArray(item) && item.every((entry) => typeof entry === "string")) values[key] = [...item];
  }
  return values;
}

/** The saved configuration, or an empty one; anything unreadable is dropped rather than connected. */
export function readStoredConfig(value: unknown): StoredMcpConfig {
  const servers = record(value)?.servers;
  if (!Array.isArray(servers)) return { servers: [] };
  return { servers: servers.flatMap((server) => {
    const item = record(server);
    return item && typeof item.name === "string" ? [item as unknown as StoredMcpServer] : [];
  }) };
}

/**
 * Applies a save from the settings page. The page never receives secrets, so a
 * header, env or secret field left out keeps what was stored for that plugin.
 */
export function mergeSavedConfig(
  previous: StoredMcpConfig,
  incoming: unknown,
  presets: readonly McpPreset[],
  policy?: McpTransportPolicy,
): StoredMcpConfig {
  const outboundPolicy = policy?.outboundPolicy ?? resolveWebHostOutboundPolicy();
  const servers = record(incoming)?.servers;
  if (!Array.isArray(servers)) throw new Error("MCP_CONFIG_INVALID: servers 必须是数组");
  const seen = new Set<string>();
  const merged = servers.map((raw): StoredMcpServer => {
    const server = record(raw);
    const name = typeof server?.name === "string" ? server.name.trim() : "";
    if (!server || !NAME.test(name)) throw new Error(`MCP_CONFIG_INVALID: 插件名称 "${name}" 只能包含字母、数字、- 和 _，最长 32 个字符`);
    if (seen.has(name)) throw new Error(`MCP_CONFIG_INVALID: 插件名称 "${name}" 重复`);
    seen.add(name);
    const before = previous.servers.find((item) => item.name === name);
    const preset = presets.find((item) => item.id === name);
    if (preset) {
      const incomingValues = fieldValues(server.field_values);
      const values: Record<string, string | readonly string[]> = {};
      for (const field of preset.fields) {
        const next = incomingValues[field.key];
        const kept = before?.field_values?.[field.key];
        const empty = next === undefined || (typeof next === "string" && next.trim() === "");
        const value = empty && field.kind === "secret" ? kept : next ?? kept;
        if (value !== undefined) values[field.key] = value;
      }
      return { name, preset: preset.id, enabled: server.enabled === true, field_values: values };
    }
    const args = Array.isArray(server.args) ? server.args : [];
    if (args.some((item) => typeof item !== "string")) throw new Error(`MCP_CONFIG_INVALID: ${name} 的参数必须是字符串数组`);
    const env = stringMap(server.env, `${name} 的环境变量`) ?? before?.env;
    const headers = stringMap(server.headers, `${name} 的请求头`) ?? before?.headers;
    const optional = (key: string) => typeof server[key] === "string" && (server[key] as string).trim() ? { [key]: (server[key] as string).trim() } : {};
    const transport = normalizeTransport(server.transport);
    const command = typeof server.command === "string" && server.command.trim() ? server.command.trim() : undefined;
    const rawUrl = typeof server.url === "string" ? server.url.trim() : "";
    if (transport === "stdio") {
      validateStdioPolicy(name, command, env, policy);
    } else if (rawUrl) {
      assertPluginUrl(rawUrl, name, outboundPolicy);
    }
    return {
      name,
      enabled: server.enabled === true,
      transport,
      ...optional("command"),
      ...optional("script"),
      args: args as string[],
      ...optional("url"),
      ...(env ? { env } : {}),
      ...(headers ? { headers } : {}),
      ...optional("description"),
      ...optional("tool_prefix"),
      ...optional("server_type"),
      tags: Array.isArray(server.tags) ? server.tags.filter((tag): tag is string => typeof tag === "string") : [],
    };
  });
  return { servers: merged };
}

/** Every preset appears, saved or not; a preset not yet saved is off. */
export function withPresets(config: StoredMcpConfig, presets: readonly McpPreset[]): readonly StoredMcpServer[] {
  const unsaved = presets.filter((preset) => !config.servers.some((server) => server.name === preset.id));
  return [...config.servers, ...unsaved.map((preset) => ({ name: preset.id, preset: preset.id, enabled: false, field_values: {} }))];
}

const masked = (map: Readonly<Record<string, string>> | undefined) => ({ configured: Boolean(map && Object.keys(map).length > 0), count: map ? Object.keys(map).length : 0 });

/** What the settings page may see: no header, env or secret field values. */
export function configView(config: StoredMcpConfig, presets: readonly McpPreset[]): { servers: unknown[] } {
  return {
    servers: withPresets(config, presets).map((server) => {
      const preset = presets.find((item) => item.id === server.preset);
      if (preset) {
        const values = server.field_values ?? {};
        return {
          name: server.name,
          enabled: server.enabled,
          transport: preset.connections({}).at(0)?.transport ?? "streamable-http",
          description: preset.description,
          server_type: "preset",
          preset: {
            id: preset.id,
            title: preset.title,
            description: preset.description,
            fields: preset.fields.map((field) => ({ ...field, configured: isFilled(values[field.key]) })),
          },
          field_values: Object.fromEntries(preset.fields.filter((field) => field.kind !== "secret" && values[field.key] !== undefined).map((field) => [field.key, values[field.key]])),
        };
      }
      const { env, headers, ...rest } = server;
      return { ...rest, env: masked(env), headers: masked(headers) };
    }),
  };
}

function isFilled(value: string | readonly string[] | undefined): boolean {
  return typeof value === "string" ? value.trim() !== "" : Array.isArray(value) && value.length > 0;
}

/** The required fields a preset plugin still lacks, by label. */
export function missingFields(server: StoredMcpServer, preset: McpPreset): string[] {
  return preset.fields.filter((field) => field.required && !isFilled(server.field_values?.[field.key] ?? field.defaultValue)).map((field) => field.label);
}

/**
 * Where an enabled plugin connects. A preset decides from its fields; a custom
 * plugin uses its own command or URL. An `http` transport is Streamable HTTP.
 */
export function connectionsOf(
  server: StoredMcpServer,
  presets: readonly McpPreset[],
  policy?: McpTransportPolicy,
): readonly McpConnectionSpec[] {
  const outboundPolicy = policy?.outboundPolicy ?? resolveWebHostOutboundPolicy();
  const preset = presets.find((item) => item.id === server.preset);
  if (preset) {
    const missing = missingFields(server, preset);
    if (missing.length > 0) throw new Error(`MCP_PLUGIN_INCOMPLETE: 请先填写 ${missing.join("、")}`);
    const specs = preset.connections(server.field_values ?? {});
    for (const spec of specs) {
      if (spec.transport !== "stdio") assertPluginUrl(spec.url, server.name, outboundPolicy);
    }
    return specs;
  }
  const id = server.tool_prefix?.trim() || server.name;
  const transport = normalizeTransport(server.transport);
  if (transport === "stdio") {
    if (policy?.allowCustomStdio === false) {
      validateStdioPolicy(server.name, server.command, server.env, policy);
    }
    if (!server.command?.trim()) throw new Error("MCP_PLUGIN_INCOMPLETE: 请先填写启动命令");
    validateStdioPolicy(server.name, server.command, server.env, policy);
    return [{ id, transport: "stdio", command: server.command.trim(), args: [...(server.script?.trim() ? [server.script.trim()] : []), ...(server.args ?? [])], env: { ...(server.env ?? {}) } }];
  }
  if (!server.url?.trim()) throw new Error("MCP_PLUGIN_INCOMPLETE: 请先填写 URL");
  const validatedUrl = assertPluginUrl(server.url, server.name, outboundPolicy);
  return [{ id, transport: transport === "sse" ? "sse" : "streamable-http", url: validatedUrl, headers: { ...(server.headers ?? {}) } }];
}
