import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  assertOutboundUrlSyntaxAndLiteralAllowed,
  createValidatedFetch,
  resolveWebHostOutboundPolicy,
  validateOutboundUrl,
  type OutboundTargetPolicy,
} from "@data-agent/database";
import {
  configView,
  connectionsOf,
  mergeSavedConfig,
  missingFields,
  readStoredConfig,
  validateStdioConnectionSpec,
  withPresets,
  type McpTransportPolicy,
  type StoredMcpConfig,
} from "./config.js";
import { DEFAULT_MCP_PRESETS, type McpConnectionSpec, type McpHostServer, type McpPreset } from "./presets.js";

/** One tool of a connected plugin, under a name unique across plugins. */
export interface McpPluginTool {
  readonly plugin: string;
  readonly name: string;
  readonly originalName: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  call(args: Record<string, unknown>, options?: { readonly signal?: AbortSignal }): Promise<{ readonly text: string; readonly isError: boolean }>;
}

export interface McpPluginStatus {
  readonly name: string;
  readonly enabled: boolean;
  readonly connected: boolean;
  readonly toolCount: number;
  readonly hostManaged: boolean;
  readonly error?: string;
}

export interface McpPluginSupervisorOptions {
  readonly readConfig: () => Promise<unknown>;
  readonly writeConfig: (config: StoredMcpConfig) => Promise<void>;
  readonly presets?: readonly McpPreset[];
  /** Servers the host runs, such as the database; always listed first and always on. */
  readonly hostServers?: readonly McpHostServer[];
  /** Whether custom stdio plugins are allowed. Defaults to true when omitted. */
  readonly allowCustomStdio?: boolean;
  /** Optional allowlist of executable commands permitted for custom stdio plugins.
   * Note: only restricts the executable name/path, not user-supplied script/args; for interpreter-based
   * plugins on Web Host, register a host-provided fixed startup configuration via `presets` or `hostServers`.
   */
  readonly allowedStdioCommands?: readonly string[];
  readonly connectTimeoutMs?: number;
  readonly callTimeoutMs?: number;
  /** How long a failed connection waits before an ordinary reconcile tries it again; test and restart retry at once. */
  readonly retryAfterMs?: number;
  /** Longest tool result passed on to the model. */
  readonly maxResultChars?: number;
  /** Operator-configured outbound network target policy. Defaults to strict Web Host policy. */
  readonly outboundPolicy?: OutboundTargetPolicy;
  /** Tests replace the transports. */
  readonly createTransport?: (spec: McpConnectionSpec) => Transport;
}

interface Connection {
  /** `<plugin>/<connection id>`; it survives a change of key or headers, while the Connection object does not. */
  readonly id: string;
  readonly plugin: string;
  readonly isPreset: boolean;
  readonly spec: McpConnectionSpec;
  readonly key: string;
  client?: Client;
  tools: readonly McpPluginTool[];
  error?: string;
  failedAt?: number;
  closed: boolean;
}

const TOOL_NAME = /[^A-Za-z0-9_-]/g;
const MAX_TOOL_NAME = 64;

export function defaultTransport(spec: McpConnectionSpec, policy?: McpTransportPolicy): Transport {
  if (spec.transport === "stdio") {
    validateStdioConnectionSpec(spec, policy);
    return new StdioClientTransport({ command: spec.command, args: [...spec.args], env: { ...getDefaultEnvironment(), ...spec.env }, stderr: "ignore" });
  }
  const outboundPolicy = policy?.outboundPolicy ?? resolveWebHostOutboundPolicy();
  const url = assertOutboundUrlSyntaxAndLiteralAllowed(spec.url, outboundPolicy);
  const requestInit = { headers: { ...spec.headers } };
  const validatedFetch = createValidatedFetch(outboundPolicy);
  return spec.transport === "sse"
    ? new SSEClientTransport(url, { requestInit, fetch: validatedFetch })
    : new StreamableHTTPClientTransport(url, { requestInit, fetch: validatedFetch });
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string, displayMs = ms, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) return Promise.reject(new Error(`${label} 已取消`));
  if (ms <= 0) return Promise.reject(new Error(`${label} 超时（${Math.round(displayMs / 1000)} 秒）`));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} 超时（${Math.round(displayMs / 1000)} 秒）`)), ms);
      if (signal) {
        onAbort = () => reject(new Error(`${label} 已取消`));
        signal.addEventListener("abort", onAbort, { once: true });
      }
    }),
  ]).finally(() => {
    clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  });
}

/** Text the model can read from a tool result; images and other binary parts are named, not inlined. */
function resultText(result: Record<string, unknown>, maxChars: number): string {
  const parts = Array.isArray(result.content) ? result.content as Array<{ type?: string; text?: string }> : [];
  const texts = parts.map((part) => part.type === "text" && typeof part.text === "string" ? part.text : `[${part.type ?? "unknown"} 内容未展示]`);
  let text = texts.join("\n");
  if (!text && result.structuredContent !== undefined) text = JSON.stringify(result.structuredContent);
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n[结果过长，已截断，原长 ${text.length} 字符]` : text;
}

interface DesiredConnection {
  readonly id: string;
  readonly plugin: string;
  readonly isPreset: boolean;
  readonly spec: McpConnectionSpec;
  readonly key: string;
}

interface ConfigPlan {
  readonly version: number;
  readonly config: StoredMcpConfig;
  readonly desired: Map<string, DesiredConnection>;
  readonly desiredByPlugin: Map<string, DesiredConnection[]>;
  readonly errors: ReadonlyMap<string, string>;
}

/**
 * Connects the enabled MCP plugins saved in settings and serves their tools.
 * Each read of the configuration reconciles the connections: changed or
 * disabled plugins are closed, new or lost ones are connected again.
 */
export function createMcpPluginSupervisor(options: McpPluginSupervisorOptions) {
  const presets = options.presets ?? DEFAULT_MCP_PRESETS;
  const connectTimeoutMs = options.connectTimeoutMs ?? 20_000;
  const callTimeoutMs = options.callTimeoutMs ?? 60_000;
  const maxResultChars = options.maxResultChars ?? 20_000;
  const retryAfterMs = options.retryAfterMs ?? 60_000;
  const outboundPolicy = options.outboundPolicy ?? resolveWebHostOutboundPolicy();
  const policy: McpTransportPolicy = {
    ...(options.allowCustomStdio !== undefined ? { allowCustomStdio: options.allowCustomStdio } : {}),
    ...(options.allowedStdioCommands !== undefined ? { allowedStdioCommands: options.allowedStdioCommands } : {}),
    outboundPolicy,
  };
  const hostServers = options.hostServers ?? [];
  const connections = new Map<string, Connection>();
  const pluginQueues = new Map<string, Promise<unknown>>();
  const inFlightReconciles = new Map<string, { readonly key: string; readonly promise: Promise<void> }>();
  const inFlightClients = new Set<Client>();
  const closeController = new AbortController();
  let closed = false;
  let configVersion = 0;
  let activePlan: { readonly version: number; promise: Promise<ConfigPlan> } | undefined;
  let queuedPlan: Promise<ConfigPlan> | undefined;

  const withPluginLock = <T>(plugin: string, work: () => Promise<T>): Promise<T> => {
    const previous = pluginQueues.get(plugin) ?? Promise.resolve();
    const next = previous.then(work);
    const settled = next.catch(() => undefined);
    pluginQueues.set(plugin, settled);
    void settled.finally(() => {
      if (pluginQueues.get(plugin) === settled) pluginQueues.delete(plugin);
    });
    return next;
  };

  const buildPlan = (config: StoredMcpConfig, version: number): ConfigPlan => {
    const desired = new Map<string, DesiredConnection>();
    const desiredByPlugin = new Map<string, DesiredConnection[]>();
    const errors = new Map<string, string>();
    for (const server of config.servers) {
      if (!server.enabled) continue;
      try {
        const isPreset = Boolean(server.preset && presets.some((item) => item.id === server.preset));
        const list: DesiredConnection[] = [];
        for (const spec of connectionsOf(server, presets, policy)) {
          const id = `${server.name}/${spec.id}`;
          const connection: DesiredConnection = { id, plugin: server.name, isPreset, spec, key: JSON.stringify(spec) };
          desired.set(id, connection);
          list.push(connection);
        }
        desiredByPlugin.set(server.name, list);
      } catch (error) {
        errors.set(server.name, message(error));
      }
    }
    return { version, config, desired, desiredByPlugin, errors };
  };

  const runReadPlan = (version: number): Promise<ConfigPlan> => {
    const entry: { readonly version: number; promise: Promise<ConfigPlan> } = { version, promise: undefined! };
    const promise = (async () => {
      try {
        const config = readStoredConfig(await options.readConfig());
        return buildPlan(config, version);
      } finally {
        if (activePlan === entry) activePlan = undefined;
      }
    })();
    entry.promise = promise;
    activePlan = entry;
    return promise;
  };

  /** Single-flight config planning; shares an in-flight read and discards stale snapshots if config changed mid-flight. */
  const planConfig = async (): Promise<ConfigPlan> => {
    while (true) {
      let plan: ConfigPlan;
      if (activePlan) {
        if (activePlan.version === configVersion) {
          plan = await activePlan.promise;
        } else {
          if (!queuedPlan) {
            const waitFor = activePlan.promise;
            const startFollowUp = () => {
              queuedPlan = undefined;
              return runReadPlan(configVersion);
            };
            queuedPlan = waitFor.then(startFollowUp, startFollowUp);
          }
          plan = await queuedPlan;
        }
      } else if (queuedPlan) {
        plan = await queuedPlan;
      } else {
        plan = await runReadPlan(configVersion);
      }
      if (plan.version === configVersion || closed) return plan;
    }
  };

  const disconnect = async (connection: Connection) => {
    connection.closed = true;
    await connection.client?.close().catch(() => undefined);
  };

  const connect = async (connection: Connection, planVersion: number) => {
    const isStale = () => closed || connection.closed || planVersion !== configVersion;
    if (isStale()) return;
    const client = new Client({ name: "yourdb", version: "0.1.0" });
    inFlightClients.add(client);
    const deadline = Date.now() + connectTimeoutMs;
    try {
      if (connection.spec.transport !== "stdio") {
        await withTimeout(validateOutboundUrl(connection.spec.url, outboundPolicy), deadline - Date.now(), "连接", connectTimeoutMs, closeController.signal);
        if (isStale()) {
          if (connections.get(connection.id) === connection && !connection.client) connections.delete(connection.id);
          await client.close().catch(() => undefined);
          return;
        }
      }
      const transport = options.createTransport
        ? options.createTransport(connection.spec)
        : defaultTransport(connection.spec, connection.isPreset ? { outboundPolicy } : policy);
      await withTimeout(client.connect(transport), deadline - Date.now(), "连接", connectTimeoutMs, closeController.signal);
      if (isStale()) {
        if (connections.get(connection.id) === connection && !connection.client) connections.delete(connection.id);
        await client.close().catch(() => undefined);
        return;
      }
      const listed = await withTimeout(client.listTools(), deadline - Date.now(), "读取工具列表", connectTimeoutMs, closeController.signal);
      if (isStale()) {
        if (connections.get(connection.id) === connection && !connection.client) connections.delete(connection.id);
        await client.close().catch(() => undefined);
        return;
      }
      connection.client = client;
      connection.error = undefined;
      connection.failedAt = undefined;
      // A lost process or stream is connected again on the next reconcile.
      // Only this client's own loss counts: a late close of a replaced client must not drop its successor.
      client.onclose = () => {
        if (connection.client !== client) return;
        connection.client = undefined;
        if (!connection.closed) connection.error = "连接已断开";
      };
      connection.tools = listed.tools.map((tool) => ({
        plugin: connection.plugin,
        name: `${connection.spec.id}__${tool.name}`.replace(TOOL_NAME, "_").slice(0, MAX_TOOL_NAME),
        originalName: tool.name,
        description: tool.description ?? tool.title ?? tool.name,
        inputSchema: tool.inputSchema as Record<string, unknown>,
        // Sessions keep their tools for their whole life, so a call goes through whatever connection is current:
        // a new key, a restart or a lost stream must not leave a session holding a closed one.
        call: async (args, callOptions = {}) => {
          const attempt = async () => {
            const client = await liveClient(connection.id);
            try {
              return await client.callTool({ name: tool.name, arguments: args }, undefined, {
                timeout: callTimeoutMs,
                ...(callOptions.signal ? { signal: callOptions.signal } : {}),
              });
            } catch (error) {
              // Closed under us before anything was sent (a key saved just now): the new connection takes it.
              // Only then, since a plugin call may be billed or have effects, and a sent one is never repeated.
              const unsent = error instanceof Error && error.message === "Not connected";
              if (unsent && connections.get(connection.id)?.client !== client && !callOptions.signal?.aborted) return undefined;
              throw error;
            }
          };
          const result = await attempt() ?? await attempt();
          if (!result) throw new Error(`MCP_PLUGIN_DISCONNECTED: ${connection.plugin}（连接刚被替换，请重试）`);
          return { text: resultText(result, maxResultChars), isError: result.isError === true };
        },
      }));
    } catch (error) {
      await client.close().catch(() => undefined);
      if (isStale()) {
        if (connections.get(connection.id) === connection && !connection.client) connections.delete(connection.id);
        return;
      }
      connection.client = undefined;
      connection.tools = [];
      connection.error = message(error);
      connection.failedAt = Date.now();
    } finally {
      inFlightClients.delete(client);
    }
  };

  const pluginConnections = (name: string) => [...connections.values()].filter((connection) => connection.plugin === name);

  const desiredSignature = (desiredSpecs: readonly DesiredConnection[]) => desiredSpecs.map((item) => `${item.id}:${item.key}`).join("\0");

  const reconcilePlugin = (plugin: string, desiredSpecs: readonly DesiredConnection[], force = false, planVersion = configVersion): Promise<void> => {
    if (closed || planVersion !== configVersion) return Promise.resolve();
    const signature = `${planVersion}\0${desiredSignature(desiredSpecs)}`;
    if (!force) {
      const existingFlight = inFlightReconciles.get(plugin);
      if (existingFlight && existingFlight.key === signature) return existingFlight.promise;
    }
    const promise = withPluginLock(plugin, async () => {
      if (closed || planVersion !== configVersion) return;
      const desiredMap = new Map(desiredSpecs.map((item) => [item.id, item]));
      for (const existing of pluginConnections(plugin)) {
        const wanted = desiredMap.get(existing.id);
        if (!wanted || wanted.key !== existing.key || force) {
          connections.delete(existing.id);
          await disconnect(existing);
        }
      }
      if (closed || planVersion !== configVersion) return;
      const pending: Promise<void>[] = [];
      for (const [id, wanted] of desiredMap) {
        const existing = connections.get(id);
        if (existing?.client) continue;
        // A plugin that just failed would hold up every new session; it is tried again later or on test.
        if (!force && existing?.failedAt !== undefined && Date.now() - existing.failedAt < retryAfterMs) continue;
        const connection: Connection = existing ?? { ...wanted, tools: [], closed: false };
        connections.set(id, connection);
        pending.push(connect(connection, planVersion));
      }
      await Promise.all(pending);
    });
    if (!force) {
      const entry = { key: signature, promise };
      inFlightReconciles.set(plugin, entry);
      void promise.catch(() => undefined).finally(() => {
        if (inFlightReconciles.get(plugin) === entry) inFlightReconciles.delete(plugin);
      });
    }
    return promise;
  };

  /** The connected client for a connection id, connecting it again first when it is down. */
  const liveClient = async (id: string): Promise<Client> => {
    const plugin = id.slice(0, id.indexOf("/"));
    // Only wait for a lifecycle transition already queued for this plugin (e.g. a save just now).
    while (pluginQueues.has(plugin)) {
      await pluginQueues.get(plugin);
    }
    let current = connections.get(id);
    if (!current?.client && !closed) {
      while (!closed) {
        const plan = await planConfig();
        if (closed) break;
        await reconcilePlugin(plugin, plan.desiredByPlugin.get(plugin) ?? [], false, plan.version);
        if (plan.version === configVersion) break;
      }
      current = connections.get(id);
    }
    if (current?.client) return current.client;
    throw new Error(`MCP_PLUGIN_DISCONNECTED: ${plugin}（${current?.error ?? "插件已停用或已移除"}）`);
  };

  const pluginNamesFor = (plan: ConfigPlan): Set<string> => {
    const names = new Set<string>(plan.desiredByPlugin.keys());
    for (const connection of connections.values()) names.add(connection.plugin);
    return names;
  };

  const pluginNeedsWork = (plugin: string, desiredSpecs: readonly DesiredConnection[]): boolean => {
    const desiredMap = new Map(desiredSpecs.map((item) => [item.id, item]));
    for (const existing of pluginConnections(plugin)) {
      const wanted = desiredMap.get(existing.id);
      if (!wanted || wanted.key !== existing.key) return true;
    }
    for (const [id] of desiredMap) {
      const existing = connections.get(id);
      if (existing?.client) continue;
      if (existing?.failedAt !== undefined && Date.now() - existing.failedAt < retryAfterMs) continue;
      return true;
    }
    return false;
  };

  const reconcileAll = async (): Promise<ConfigPlan> => {
    while (true) {
      const plan = await planConfig();
      if (closed) return plan;
      const tasks: Promise<void>[] = [];
      for (const plugin of pluginNamesFor(plan)) {
        const desiredSpecs = plan.desiredByPlugin.get(plugin) ?? [];
        if (pluginNeedsWork(plugin, desiredSpecs)) {
          tasks.push(reconcilePlugin(plugin, desiredSpecs, false, plan.version));
        } else if (pluginQueues.has(plugin)) {
          tasks.push(pluginQueues.get(plugin)!.then(() => undefined));
        }
      }
      await Promise.all(tasks);
      if (closed || plan.version === configVersion) return plan;
    }
  };

  const hostView = (server: McpHostServer) => ({
    name: server.name,
    enabled: true,
    host_managed: true,
    default_enabled: true,
    transport: "stdio",
    description: server.description,
    server_type: "preset",
    settings_hint: server.settingsHint,
    preset: { id: server.name, title: server.title, description: server.description, fields: [] },
  });

  const checkHost = async (server: McpHostServer): Promise<{ ok: boolean; message: string }> => {
    try {
      await withTimeout(server.check(), connectTimeoutMs, "连接");
      return { ok: true, message: `已连接，共 ${server.toolCount} 个工具` };
    } catch (error) {
      return { ok: false, message: message(error) };
    }
  };

  const withHostServers = (view: { servers: unknown[] }) => ({
    servers: [...hostServers.map(hostView), ...view.servers],
    policy: {
      allowCustomStdio: policy.allowCustomStdio !== false,
      ...(policy.allowedStdioCommands !== undefined ? { allowedStdioCommands: [...policy.allowedStdioCommands] } : {}),
    },
  });

  return {
    /** The settings page's view: presets included, secrets masked. */
    async view(): Promise<unknown> {
      return withHostServers(configView(readStoredConfig(await options.readConfig()), presets));
    },
    async save(incoming: unknown): Promise<unknown> {
      const servers = (incoming as { servers?: unknown } | undefined)?.servers;
      const reserved = Array.isArray(servers)
        ? servers.find((server) => hostServers.some((host) => host.name === (server as { name?: unknown } | undefined)?.name)) as { name: string } | undefined
        : undefined;
      if (reserved) throw new Error(`MCP_CONFIG_INVALID: 名称 "${reserved.name}" 已被预装插件使用`);
      const merged = mergeSavedConfig(readStoredConfig(await options.readConfig()), incoming, presets, policy);
      for (const server of merged.servers) {
        const preset = presets.find((item) => item.id === server.preset);
        if (preset) {
          if (server.enabled && missingFields(server, preset).length === 0) {
            for (const spec of connectionsOf(server, presets, policy)) {
              if (spec.transport !== "stdio") {
                try {
                  await validateOutboundUrl(spec.url, outboundPolicy);
                } catch (error) {
                  throw new Error(`MCP_CONFIG_INVALID: ${server.name} URL 不可用（${message(error)}）`);
                }
              }
            }
          }
        } else if (server.transport && server.transport !== "stdio" && server.url?.trim()) {
          try {
            await validateOutboundUrl(server.url.trim(), outboundPolicy);
          } catch (error) {
            throw new Error(`MCP_CONFIG_INVALID: ${server.name} URL 不可用（${message(error)}）`);
          }
        }
      }
      await options.writeConfig(merged);
      configVersion += 1;
      if (!closed) {
        const plan = buildPlan(merged, configVersion);
        // Immediately schedule transitions for any plugin with existing connections whose config changed or was disabled,
        // so liveClient() calls right after save() observe the updated state without blocking unrelated plugins.
        const existingPlugins = new Set([...connections.values()].map((connection) => connection.plugin));
        for (const plugin of existingPlugins) {
          const desiredSpecs = plan.desiredByPlugin.get(plugin) ?? [];
          if (pluginNeedsWork(plugin, desiredSpecs)) {
            void reconcilePlugin(plugin, desiredSpecs, false, plan.version).catch(() => undefined);
          }
        }
      }
      return withHostServers(configView(merged, presets));
    },
    async status(): Promise<McpPluginStatus[]> {
      const [plan, hosts] = await Promise.all([reconcileAll(), Promise.all(hostServers.map(checkHost))]);
      const hostStatuses = hostServers.map((server, index) => ({
        name: server.name,
        enabled: true,
        connected: hosts[index]!.ok,
        toolCount: hosts[index]!.ok ? server.toolCount : 0,
        hostManaged: true,
      }));
      return [...hostStatuses, ...withPresets(plan.config, presets).map((server) => {
        const owned = pluginConnections(server.name);
        const error = plan.errors.get(server.name);
        return {
          name: server.name,
          enabled: server.enabled,
          connected: !error && server.enabled && owned.length > 0 && owned.every((connection) => Boolean(connection.client)),
          toolCount: owned.reduce((sum, connection) => sum + connection.tools.length, 0),
          hostManaged: false,
          ...(error ? { error } : {}),
        };
      })];
    },
    /** Connects the plugin again and says what happened. */
    async test(name: string): Promise<{ ok: boolean; message: string }> {
      const host = hostServers.find((server) => server.name === name);
      if (host) return checkHost(host);
      while (true) {
        const plan = await planConfig();
        const server = plan.config.servers.find((item) => item.name === name);
        if (!server?.enabled) {
          if (pluginConnections(name).length > 0) await reconcilePlugin(name, [], false, plan.version);
          if (!closed && plan.version !== configVersion) continue;
          return { ok: false, message: "插件未启用，请先启用后再测试" };
        }
        const problem = plan.errors.get(name);
        if (problem) {
          if (pluginConnections(name).length > 0) await reconcilePlugin(name, [], false, plan.version);
          if (!closed && plan.version !== configVersion) continue;
          return { ok: false, message: problem.replace(/^(?:MCP_PLUGIN_INCOMPLETE|MCP_CONFIG_INVALID): /, "") };
        }
        await reconcilePlugin(name, plan.desiredByPlugin.get(name) ?? [], true, plan.version);
        if (closed) return { ok: false, message: "插件服务已关闭" };
        if (plan.version !== configVersion) continue;
        const owned = pluginConnections(name);
        if (owned.length === 0) return { ok: false, message: "未连接" };
        const failed = owned.filter((connection) => !connection.client);
        if (failed.length > 0) return { ok: false, message: failed.map((connection) => `${connection.spec.id}: ${connection.error ?? "未连接"}`).join("；") };
        return { ok: true, message: `已连接，共 ${owned.reduce((sum, connection) => sum + connection.tools.length, 0)} 个工具` };
      }
    },
    async restart(name: string): Promise<{ ok: boolean }> {
      const host = hostServers.find((server) => server.name === name);
      if (host) return { ok: (await checkHost(host)).ok };
      while (true) {
        const plan = await planConfig();
        await reconcilePlugin(name, plan.desiredByPlugin.get(name) ?? [], true, plan.version);
        if (!closed && plan.version !== configVersion) continue;
        const owned = pluginConnections(name);
        return { ok: owned.length > 0 && owned.every((connection) => Boolean(connection.client)) };
      }
    },
    /** Tools of every connected plugin; a plugin that cannot connect contributes none. */
    async tools(): Promise<readonly McpPluginTool[]> {
      let plan = await planConfig();
      while (!closed) {
        const started: Promise<void>[] = [];
        for (const plugin of pluginNamesFor(plan)) {
          // Do not wait on plugins that are already connecting, testing, or restarting.
          if (pluginQueues.has(plugin)) continue;
          const desiredSpecs = plan.desiredByPlugin.get(plugin) ?? [];
          if (pluginNeedsWork(plugin, desiredSpecs)) {
            started.push(reconcilePlugin(plugin, desiredSpecs, false, plan.version));
          }
        }
        if (started.length > 0) await Promise.all(started);
        if (closed || plan.version === configVersion) break;
        plan = await planConfig();
      }
      const seen = new Set<string>();
      return [...connections.values()]
        .filter((connection) => !connection.closed && plan.desired.get(connection.id)?.key === connection.key)
        .flatMap((connection) => connection.tools)
        .filter((tool) => !seen.has(tool.name) && Boolean(seen.add(tool.name)));
    },
    async close(): Promise<void> {
      closed = true;
      closeController.abort();
      for (const connection of connections.values()) connection.closed = true;
      await Promise.all([...inFlightClients].map((client) => client.close().catch(() => undefined)));
      while (pluginQueues.size > 0) {
        await Promise.all([...pluginQueues.values()]);
      }
      const all = [...connections.values()];
      connections.clear();
      await Promise.all(all.map(disconnect));
    },
  };
}

export type McpPluginSupervisor = ReturnType<typeof createMcpPluginSupervisor>;
