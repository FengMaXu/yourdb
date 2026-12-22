/**
 * Host-injected tester ports shared by the Web Host.
 * Database probes are routed through the connection's MCP child process; this module
 * never imports a database driver or opens a business-database connection.
 */
import {
  resolveWebHostOutboundPolicy,
  sendValidatedHttpRequest,
  testDatabaseConnection,
  type DatabaseServers,
  type OutboundTargetPolicy,
  type SqlitePathPolicy,
} from "@data-agent/database";

export interface ProbeResult { success: boolean; message: string; details?: unknown }

export async function testLlmProfile(
  profile: Record<string, unknown>,
  options?: { readonly outboundPolicy?: OutboundTargetPolicy },
): Promise<ProbeResult> {
  const provider = String(profile.provider ?? "openai");
  const apiKey = String(profile.api_key ?? profile.openai_api_key ?? profile.anthropic_api_key ?? "").trim();
  const model = String(profile.model ?? (provider === "anthropic" ? "claude-sonnet-4-20250514" : "gpt-4o-mini"));
  if (!apiKey) return { success: false, message: "缺少 API Key" };

  const outboundPolicy = options?.outboundPolicy ?? resolveWebHostOutboundPolicy();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    if (provider === "anthropic") {
      const baseUrl = String(profile.base_url ?? "https://api.anthropic.com").replace(/\/$/, "");
      const response = await sendValidatedHttpRequest(`${baseUrl}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: "user", content: "ping" }] }),
        signal: controller.signal,
      }, outboundPolicy);
      if (response.ok) return { success: true, message: `Anthropic 连接成功（${model}）` };
      return { success: false, message: `Anthropic 校验失败 (HTTP ${response.status})` };
    }
    const baseUrl = String(profile.base_url ?? profile.openai_base_url ?? "https://api.openai.com/v1").replace(/\/$/, "");
    const response = await sendValidatedHttpRequest(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: "user", content: "ping" }] }),
      signal: controller.signal,
    }, outboundPolicy);
    if (response.ok) return { success: true, message: `OpenAI 兼容接口连接成功（${model}）` };
    return { success: false, message: `OpenAI 兼容接口校验失败 (HTTP ${response.status})` };
  } catch (error) {
    const reason = error instanceof Error ? (error.name === "AbortError" ? "请求超时（20s）" : error.message) : String(error);
    return { success: false, message: `模型服务连接失败: ${reason}` };
  } finally {
    clearTimeout(timer);
  }
}

export function createHostTesters(options: {
  databaseServers: DatabaseServers;
  sqlitePolicy?: SqlitePathPolicy;
  outboundPolicy?: OutboundTargetPolicy;
}) {
  const outboundPolicy = options.outboundPolicy ?? resolveWebHostOutboundPolicy();
  const connectionOptions = {
    ...(options.sqlitePolicy ? { sqlitePolicy: options.sqlitePolicy } : {}),
    outboundPolicy,
  };
  return {
    dbTester: { test: (connection: Record<string, unknown>) => testDatabaseConnection(connection, options.databaseServers, connectionOptions) },
    llmTester: { test: (profile: Record<string, unknown>) => testLlmProfile(profile, { outboundPolicy }) },
  };
}
