import { describe, expect, it } from "vitest";
import { createHttpFileTransfer, createHttpTransport, createIpcTransport, DataAgentTransportError } from "./index.js";

const command = {
  protocolVersion: 1 as const,
  requestId: "req-1",
  command: { type: "runtime.probe" as const },
};

const response = {
  protocolVersion: 1 as const,
  requestId: "req-1",
  response: {
    type: "runtime.probe.result" as const,
    service: "data-agent-runtime" as const,
    runtimeVersion: "0.1.0" as const,
  },
};

describe("Renderer transport", () => {
  it("uses HTTP for the same command contract", async () => {
    const transport = createHttpTransport("http://localhost", async (input, init) => {
      expect(input).toBe("http://localhost/api/runtime/command");
      expect(init?.method).toBe("POST");
      return new Response(JSON.stringify(response), { status: 200 });
    });

    await expect(transport.dispatch(command)).resolves.toEqual(response);
  });

  it("uses the Electron bridge without exposing IPC details to callers", async () => {
    const transport = createIpcTransport({
      invoke: async (channel, payload) => {
        expect(channel).toBe("data-agent:command");
        expect(payload).toEqual(command);
        return response;
      },
    });

    await expect(transport.dispatch(command)).resolves.toEqual(response);
  });

  it("parses JSON DataAgentErrorEnvelope responses into DataAgentTransportError", async () => {
    const transport = createHttpTransport("http://localhost", async () => new Response(
      JSON.stringify({
        error: {
          code: "LLM_NOT_CONFIGURED",
          message: "Model is not configured",
          retryable: false,
        },
      }),
      { status: 422, headers: { "Content-Type": "application/json" } },
    ));

    let caught: unknown;
    try {
      await transport.dispatch(command);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(DataAgentTransportError);
    expect(caught).toMatchObject({
      status: 422,
      code: "LLM_NOT_CONFIGURED",
      message: "Model is not configured",
      retryable: false,
    });
  });

  it("falls back cleanly when HTTP error responses have non-JSON bodies", async () => {
    const transport = createHttpTransport("http://localhost", async () => new Response("<html>Bad Gateway</html>", { status: 502 }));

    let caught: unknown;
    try {
      await transport.dispatch(command);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(DataAgentTransportError);
    expect(caught).toMatchObject({
      status: 502,
      code: "HTTP_ERROR",
      message: "DataAgent HTTP command failed: 502",
      retryable: true,
    });
  });

  it("parses structured upload and download errors in createHttpFileTransfer", async () => {
    const files = createHttpFileTransfer("http://localhost", async (input) => {
      if (String(input).includes("/upload")) {
        return new Response(
          JSON.stringify({ error: { code: "WORKSPACE_FILE_TOO_LARGE", message: "File too large", retryable: false } }),
          { status: 413, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Forbidden", { status: 403 });
    });

    await expect(files.upload("session-1", new Blob(["x"]), "big.csv")).rejects.toMatchObject({
      name: "DataAgentTransportError",
      status: 413,
      code: "WORKSPACE_FILE_TOO_LARGE",
      message: "File too large",
      retryable: false,
    });

    await expect(files.download("session-1", "secret.csv")).rejects.toMatchObject({
      name: "DataAgentTransportError",
      status: 403,
      code: "HTTP_ERROR",
      message: "Workspace download failed: 403",
      retryable: false,
    });
  });
});
