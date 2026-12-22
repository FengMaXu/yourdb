import { afterEach, describe, expect, it } from "vitest";
import http from "node:http";
import { testLlmProfile } from "./host-testers.js";

const servers: http.Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

async function startMockLlm(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  return `http://127.0.0.1:${address.port}`;
}

describe("Web Host testLlmProfile SSRF protection", () => {
  it("blocks loopback, private, cloud metadata, and non-http schemes before opening a socket", async () => {
    let hits = 0;
    const baseUrl = await startMockLlm((_req, res) => {
      hits += 1;
      res.writeHead(200).end('{"id":"ok"}');
    });

    const loopback = await testLlmProfile({ provider: "openai", api_key: "sk-test", base_url: baseUrl });
    expect(loopback.success).toBe(false);
    expect(loopback.message).toContain("OUTBOUND_TARGET_FORBIDDEN");
    expect(hits).toBe(0);

    for (const badUrl of [
      "http://169.254.169.254/latest/meta-data",
      "http://10.0.0.1:8000",
      "http://[::1]:11434",
      "http://[fd00:ec2::254]",
      "file:///etc/passwd",
    ]) {
      const res = await testLlmProfile({ provider: "anthropic", api_key: "sk-test", base_url: badUrl });
      expect(res.success, badUrl).toBe(false);
      expect(res.message, badUrl).toContain("OUTBOUND_TARGET_FORBIDDEN");
    }
  });

  it("blocks HTTP redirects and omits raw upstream response bodies on failure", async () => {
    const baseUrl = await startMockLlm((req, res) => {
      if (req.url?.startsWith("/redirect")) {
        res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" }).end();
        return;
      }
      if (req.url?.startsWith("/fail")) {
        res.writeHead(500, { "content-type": "text/plain" }).end("INTERNAL_SECRET_BODY_DO_NOT_LEAK");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
    });

    const allowLoopback = { outboundPolicy: { allowLoopback: true } };

    const ok = await testLlmProfile({ provider: "openai", api_key: "sk-test", base_url: baseUrl }, allowLoopback);
    expect(ok.success).toBe(true);

    const redirected = await testLlmProfile({ provider: "openai", api_key: "sk-test", base_url: `${baseUrl}/redirect` }, allowLoopback);
    expect(redirected.success).toBe(false);
    expect(redirected.message).toContain("OUTBOUND_TARGET_FORBIDDEN");

    const failed = await testLlmProfile({ provider: "openai", api_key: "sk-test", base_url: `${baseUrl}/fail` }, allowLoopback);
    expect(failed.success).toBe(false);
    expect(failed.message).toContain("HTTP 500");
    expect(failed.details).toBeUndefined();
    expect(JSON.stringify(failed)).not.toContain("INTERNAL_SECRET_BODY_DO_NOT_LEAK");
  });

  it("permits allowlisted internal hosts while never allowlisting cloud metadata", async () => {
    const baseUrl = await startMockLlm((_req, res) => {
      res.writeHead(200).end('{"ok":true}');
    });

    const allowed = await testLlmProfile(
      { provider: "openai", api_key: "sk-test", base_url: baseUrl },
      { outboundPolicy: { allowLoopback: false, allowlist: ["127.0.0.1/32"] } },
    );
    expect(allowed.success).toBe(true);

    const meta = await testLlmProfile(
      { provider: "openai", api_key: "sk-test", base_url: "http://169.254.169.254" },
      { outboundPolicy: { allowLoopback: false, allowlist: ["169.254.169.254", "169.254.0.0/16"] } },
    );
    expect(meta.success).toBe(false);
    expect(meta.message).toContain("OUTBOUND_TARGET_FORBIDDEN");
  });
});
