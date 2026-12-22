import { afterEach, describe, expect, it, vi } from "vitest";
import { selectRuntimeClient } from "../runtime-client";
import type { DataAgentCommandEnvelope, DataAgentResponseEnvelope } from "@data-agent/contracts";

const probeResponse: DataAgentResponseEnvelope = {
  protocolVersion: 1,
  requestId: "req-1",
  response: { type: "runtime.probe.result", service: "data-agent-runtime", runtimeVersion: "0.1.0" },
};

describe("runtime client", () => {
  afterEach(() => {
    delete (window as { dataAgentRuntime?: unknown }).dataAgentRuntime;
    vi.resetModules();
  });

  it("dispatches through the Electron bridge when available", async () => {
    let channel: string | undefined;
    const client = selectRuntimeClient({
      electronBridge: {
        invoke: async (ch, payload) => {
          channel = ch;
          expect((payload as DataAgentCommandEnvelope).command.type).toBe("runtime.probe");
          expect((payload as DataAgentCommandEnvelope).sessionId).toBe("session-1");
          return probeResponse;
        },
      },
    });
    const result = await client.dispatch({ type: "runtime.probe" }, "session-1");
    expect(channel).toBe("data-agent:command");
    expect(result.response.type).toBe("runtime.probe.result");
  });

  it("falls back to HTTP with the same contract", async () => {
    const client = selectRuntimeClient({
      httpBaseUrl: "http://127.0.0.1:8080",
      fetchLike: async () => new Response(JSON.stringify(probeResponse), { status: 200 }),
    });
    await expect(client.dispatch({ type: "runtime.probe" })).resolves.toMatchObject({
      response: { type: "runtime.probe.result" },
    });
  });

  it("preserves host policy in getMcpConfigViaRuntime from mcp.config.result", async () => {
    vi.resetModules();
    (window as { dataAgentRuntime?: unknown }).dataAgentRuntime = {
      invokeRuntimeCommand: async (payload: DataAgentCommandEnvelope): Promise<DataAgentResponseEnvelope> => {
        expect(payload.command.type).toBe("mcp.config.get");
        return {
          protocolVersion: 1,
          requestId: payload.requestId,
          response: {
            type: "mcp.config.result",
            config: {
              servers: [{ name: "remote", enabled: true, transport: "http", url: "https://example.com/mcp" }],
              policy: { allowCustomStdio: false, allowedStdioCommands: ["/opt/mcp/weather-mcp"] },
            },
          },
        };
      },
    };
    const { getMcpConfigViaRuntime } = await import("../runtime-client");
    const result = await getMcpConfigViaRuntime();
    expect(result).toEqual({
      servers: [{ name: "remote", enabled: true, transport: "http", url: "https://example.com/mcp" }],
      policy: { allowCustomStdio: false, allowedStdioCommands: ["/opt/mcp/weather-mcp"] },
    });
  });
});
