import { afterEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import {
  assertOutboundHostSyntaxAndLiteralAllowed,
  assertOutboundUrlSyntaxAndLiteralAllowed,
  parseOutboundAllowlist,
  resolveDesktopOutboundPolicy,
  resolveWebHostOutboundPolicy,
  sendValidatedHttpRequest,
  validateOutboundHost,
  validateOutboundUrl,
  type OutboundTargetPolicy,
} from "./outbound-target.js";

const servers: http.Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

async function startLocalServer(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  return `http://127.0.0.1:${address.port}`;
}

describe("outbound target validator", () => {
  it("parses operator allowlist environment variables", () => {
    expect(parseOutboundAllowlist("10.20.0.0/16, db.corp.internal; *.llm.internal\n192.168.1.50")).toEqual([
      "10.20.0.0/16",
      "db.corp.internal",
      "*.llm.internal",
      "192.168.1.50",
    ]);
    expect(parseOutboundAllowlist(undefined)).toEqual([]);
    expect(resolveWebHostOutboundPolicy({ DATA_AGENT_OUTBOUND_ALLOWLIST: "10.0.0.0/8" })).toEqual({
      allowLoopback: false,
      allowlist: ["10.0.0.0/8"],
    });
    expect(resolveDesktopOutboundPolicy({ DATA_AGENT_OUTBOUND_ALLOWLIST: "db.local" })).toEqual({
      allowLoopback: true,
      allowlist: ["db.local"],
    });
  });

  it("allows only http and https URL schemes", () => {
    for (const url of [
      "file:///etc/passwd",
      "ftp://example.com/file",
      "gopher://127.0.0.1:70/",
      "javascript:alert(1)",
      "data:text/plain,hi",
    ]) {
      expect(() => assertOutboundUrlSyntaxAndLiteralAllowed(url)).toThrow("OUTBOUND_TARGET_FORBIDDEN");
    }
    expect(() => assertOutboundUrlSyntaxAndLiteralAllowed("not-a-url")).toThrow("OUTBOUND_TARGET_INVALID");
    expect(assertOutboundUrlSyntaxAndLiteralAllowed("https://api.openai.com/v1").hostname).toBe("api.openai.com");
  });

  it("rejects loopback, RFC1918, CGNAT, unspecified, link-local, and cloud metadata IPv4 literals", () => {
    const blocked = [
      "127.0.0.1",
      "127.255.255.254",
      "2130706433", // decimal 127.0.0.1
      "0x7f000001", // hex 127.0.0.1
      "127.1",      // shorthand 127.0.0.1
      "0.0.0.0",
      "0.1.2.3",
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.1.1",
      "100.64.0.1",
      "100.127.255.254",
      "100.100.100.200",
      "169.254.169.254",
      "169.254.170.2",
      "224.0.0.1",
      "240.0.0.1",
      "localhost",
      "sub.localhost",
      "localhost.",
      "metadata.google.internal",
      "metadata.goog",
      "instance-data",
    ];
    for (const host of blocked) {
      expect(() => assertOutboundHostSyntaxAndLiteralAllowed(host, { allowLoopback: false }), host).toThrow("OUTBOUND_TARGET_FORBIDDEN");
    }
    for (const host of ["93.184.216.34", "172.32.0.1", "172.15.255.254", "100.63.255.254"]) {
      expect(assertOutboundHostSyntaxAndLiteralAllowed(host, { allowLoopback: false })).toBe(host);
    }
  });

  it("rejects IPv6 loopback, unspecified, link-local, ULA, AWS IMDSv2, and IPv4-mapped/embedded IPv6 addresses", () => {
    const blocked = [
      "::1",
      "[::1]",
      "::",
      "fe80::1",
      "fe80::1%eth0",
      "fd00:ec2::254",
      "fc00::1",
      "fd12:3456::1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
      "::ffff:169.254.169.254",
      "::ffff:a9fe:a9fe",
      "::169.254.169.254",
      "64:ff9b::169.254.169.254",
      "2002:a9fe:a9fe::1",
      "ff02::1",
    ];
    for (const host of blocked) {
      expect(() => assertOutboundHostSyntaxAndLiteralAllowed(host, { allowLoopback: false }), host).toThrow("OUTBOUND_TARGET_FORBIDDEN");
    }
    expect(assertOutboundHostSyntaxAndLiteralAllowed("2606:2800:220:1:248:1893:25c8:1946", { allowLoopback: false }))
      .toBe("2606:2800:220:1:248:1893:25c8:1946");
  });

  it("inspects every resolved A and AAAA record so multi-homed hosts cannot bypass checks", async () => {
    const multiHomedPolicy: OutboundTargetPolicy = {
      allowLoopback: false,
      dnsLookup: async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "10.0.0.5", family: 4 },
      ],
    };
    await expect(validateOutboundUrl("https://dual.example.com/v1", multiHomedPolicy)).rejects.toThrow("OUTBOUND_TARGET_FORBIDDEN");

    const publicPolicy: OutboundTargetPolicy = {
      allowLoopback: false,
      dnsLookup: async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 },
      ],
    };
    const validated = await validateOutboundUrl("https://public.example.com/v1", publicPolicy);
    expect(validated.addresses).toHaveLength(2);
  });

  it("supports operator CIDR and hostname allowlists while never allowlisting cloud metadata", async () => {
    const policy: OutboundTargetPolicy = {
      allowLoopback: false,
      allowlist: [
        "10.20.0.0/16",
        "db.corp.internal",
        "*.llm.corp.internal",
        // Even if an operator mistakenly tries to allowlist metadata or 0.0.0.0/0:
        "169.254.169.254",
        "169.254.0.0/16",
        "fe80::/10",
        "fd00:ec2::254",
        "100.100.100.200",
        "metadata.google.internal",
      ],
      dnsLookup: async (host) => {
        if (host === "db.corp.internal") return [{ address: "192.168.50.10", family: 4 }];
        if (host === "gateway.llm.corp.internal") return [{ address: "172.16.10.2", family: 4 }];
        if (host === "evil-meta.llm.corp.internal") return [{ address: "169.254.169.254", family: 4 }];
        if (host === "other.corp.internal") return [{ address: "192.168.50.11", family: 4 }];
        return [{ address: "10.21.0.5", family: 4 }];
      },
    };

    // Approved private targets succeed.
    await expect(validateOutboundHost("10.20.1.5", policy)).resolves.toMatchObject({ hostname: "10.20.1.5" });
    await expect(validateOutboundHost("::ffff:10.20.1.5", policy)).resolves.toMatchObject({ hostname: "::ffff:10.20.1.5" });
    await expect(validateOutboundHost("db.corp.internal", policy)).resolves.toMatchObject({ hostname: "db.corp.internal" });
    await expect(validateOutboundUrl("https://gateway.llm.corp.internal/v1", policy)).resolves.toMatchObject({ hostname: "gateway.llm.corp.internal" });

    // Unapproved private targets remain blocked.
    await expect(validateOutboundHost("10.21.0.5", policy)).rejects.toThrow("OUTBOUND_TARGET_FORBIDDEN");
    await expect(validateOutboundHost("other.corp.internal", policy)).rejects.toThrow("OUTBOUND_TARGET_FORBIDDEN");

    // Cloud metadata and link-local remain blocked even when allowlisted.
    for (const meta of ["169.254.169.254", "::ffff:169.254.169.254", "fe80::1", "fd00:ec2::254", "100.100.100.200", "metadata.google.internal", "evil-meta.llm.corp.internal"]) {
      await expect(validateOutboundHost(meta, policy), meta).rejects.toThrow("OUTBOUND_TARGET_FORBIDDEN");
    }
  });

  it("blocks loopback before opening a socket, blocks redirects, and pins DNS in sendValidatedHttpRequest", async () => {
    let hits = 0;
    const baseUrl = await startLocalServer((req, res) => {
      hits += 1;
      if (req.url === "/redirect") {
        res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" }).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
    });

    // Default strict policy rejects before any HTTP request hits the listener.
    await expect(sendValidatedHttpRequest(`${baseUrl}/ok`, { method: "POST" })).rejects.toThrow("OUTBOUND_TARGET_FORBIDDEN");
    expect(hits).toBe(0);

    // Loopback allowed reaches listener.
    const ok = await sendValidatedHttpRequest(`${baseUrl}/ok`, { method: "POST" }, { allowLoopback: true });
    expect(ok).toEqual({ status: 200, ok: true });
    expect(hits).toBe(1);

    // Redirect is rejected rather than followed.
    await expect(sendValidatedHttpRequest(`${baseUrl}/redirect`, { method: "POST" }, { allowLoopback: true }))
      .rejects.toThrow("OUTBOUND_TARGET_FORBIDDEN");

    // DNS pinning: lookup is invoked once per request, and socket connects to the resolved IP.
    const port = new URL(baseUrl).port;
    const dnsLookup = vi.fn(async () => [{ address: "127.0.0.1", family: 4 as const }]);
    const pinned = await sendValidatedHttpRequest(`http://pinned.test:${port}/ok`, { method: "GET" }, {
      allowLoopback: true,
      dnsLookup,
    });
    expect(pinned).toEqual({ status: 200, ok: true });
    expect(dnsLookup).toHaveBeenCalledTimes(1);
  });
});
