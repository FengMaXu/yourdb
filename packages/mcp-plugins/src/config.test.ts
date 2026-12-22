import { describe, expect, it } from "vitest";
import { configView, connectionsOf, mergeSavedConfig } from "./config.js";
import { DEFAULT_MCP_PRESETS, QCC_PRESET } from "./presets.js";

describe("MCP plugin configuration", () => {
  it("connects 企查查 to one Streamable HTTP server per chosen group with the Bearer key", () => {
    expect(connectionsOf({ name: "qcc", preset: "qcc", enabled: true, field_values: { apiKey: " k ", groups: ["company", "risk", "nope"] } }, DEFAULT_MCP_PRESETS)).toEqual([
      { id: "qcc_company", transport: "streamable-http", url: "https://agent.qcc.com/mcp/company/stream", headers: { Authorization: "Bearer k" } },
      { id: "qcc_risk", transport: "streamable-http", url: "https://agent.qcc.com/mcp/risk/stream", headers: { Authorization: "Bearer k" } },
    ]);
    // A key pasted with its "Bearer " prefix is sent once.
    expect(QCC_PRESET.connections({ apiKey: " Bearer k ", groups: ["company"] })).toMatchObject([{ headers: { Authorization: "Bearer k" } }]);
    // Without a choice, the four everyday groups.
    expect(QCC_PRESET.connections({ apiKey: "k" }).map((spec) => spec.id)).toEqual(["qcc_company", "qcc_risk", "qcc_operation", "qcc_ipr"]);
  });

  it("keeps stored headers and env a save leaves out, and masks them in the view", () => {
    const previous = { servers: [{ name: "s", enabled: true, transport: "http", url: "https://x", headers: { Authorization: "Bearer a" } }] };
    const merged = mergeSavedConfig(previous, { servers: [{ name: "s", enabled: false, transport: "http", url: "https://x" }] }, []);
    expect(merged.servers[0]).toMatchObject({ enabled: false, headers: { Authorization: "Bearer a" } });
    expect(configView(merged, []).servers[0]).toMatchObject({ headers: { configured: true, count: 1 }, env: { configured: false, count: 0 } });
  });

  it("refuses names that cannot prefix a tool, and duplicates", () => {
    expect(() => mergeSavedConfig({ servers: [] }, { servers: [{ name: "a b" }] }, [])).toThrow("MCP_CONFIG_INVALID");
    expect(() => mergeSavedConfig({ servers: [] }, { servers: [{ name: "a" }, { name: "a" }] }, [])).toThrow("重复");
  });

  it("treats an http transport as Streamable HTTP and sse as SSE", () => {
    expect(connectionsOf({ name: "a", enabled: true, transport: "http", url: "https://x" }, [])[0]).toMatchObject({ transport: "streamable-http" });
    expect(connectionsOf({ name: "a", enabled: true, transport: "sse", url: "https://x" }, [])[0]).toMatchObject({ transport: "sse" });
  });

  it("rejects non-http(s), loopback, private, and cloud metadata plugin URLs at save and connection resolution time", () => {
    const blockedUrls = [
      "file:///etc/passwd",
      "ftp://example.com/mcp",
      "http://127.0.0.1:8080/mcp",
      "http://localhost:8080/mcp",
      "http://10.0.0.1/mcp",
      "http://192.168.1.2/mcp",
      "http://169.254.169.254/latest/meta-data/",
      "http://[::1]:8080/mcp",
      "http://[fd00:ec2::254]/latest/meta-data/",
    ];
    for (const url of blockedUrls) {
      expect(() => mergeSavedConfig({ servers: [] }, { servers: [{ name: "bad", enabled: true, transport: "http", url }] }, []), url)
        .toThrow("MCP_CONFIG_INVALID");
      expect(() => connectionsOf({ name: "bad", enabled: true, transport: "sse", url }, []), url)
        .toThrow("MCP_CONFIG_INVALID");
    }

    // Operator allowlist permits approved private URL, while still blocking metadata.
    const allowlistPolicy = { outboundPolicy: { allowLoopback: false, allowlist: ["10.20.0.0/16", "169.254.169.254"] } };
    expect(connectionsOf({ name: "corp", enabled: true, transport: "http", url: "http://10.20.1.5/mcp" }, [], allowlistPolicy)[0])
      .toMatchObject({ transport: "streamable-http", url: "http://10.20.1.5/mcp" });
    expect(() => connectionsOf({ name: "meta", enabled: true, transport: "http", url: "http://169.254.169.254/latest" }, [], allowlistPolicy))
      .toThrow("MCP_CONFIG_INVALID");
  });

  it("enforces stdio host policy and outbound URL policy together in mergeSavedConfig and connectionsOf", () => {
    const fixedStdioPreset = {
      id: "fixed_stdio",
      title: "Fixed Stdio",
      description: "Host-managed fixed stdio preset",
      fields: [],
      connections: () => [{ id: "fixed_stdio", transport: "stdio" as const, command: "/opt/mcp/fixed", args: [], env: {} }],
    };
    const combinedPolicy = {
      allowCustomStdio: false,
      outboundPolicy: { allowLoopback: false, allowlist: ["10.30.0.0/16"] },
    };

    // Custom stdio is rejected while fixed stdio preset and allowlisted HTTP are accepted.
    expect(() => mergeSavedConfig({ servers: [] }, { servers: [{ name: "custom", enabled: true, transport: "stdio", command: "/opt/mcp/x" }] }, [fixedStdioPreset], combinedPolicy))
      .toThrow("MCP_CONFIG_INVALID");
    expect(() => mergeSavedConfig({ servers: [] }, { servers: [{ name: "bad_http", enabled: true, transport: "http", url: "http://127.0.0.1:9000/mcp" }] }, [fixedStdioPreset], combinedPolicy))
      .toThrow("MCP_CONFIG_INVALID");

    const merged = mergeSavedConfig({ servers: [] }, {
      servers: [
        { name: "fixed_stdio", enabled: true, field_values: {} },
        { name: "corp_http", enabled: true, transport: "http", url: "http://10.30.1.8/mcp" },
      ],
    }, [fixedStdioPreset], combinedPolicy);
    expect(merged.servers).toHaveLength(2);
    expect(connectionsOf(merged.servers[0]!, [fixedStdioPreset], combinedPolicy)).toEqual([
      { id: "fixed_stdio", transport: "stdio", command: "/opt/mcp/fixed", args: [], env: {} },
    ]);
    expect(connectionsOf(merged.servers[1]!, [fixedStdioPreset], combinedPolicy)).toEqual([
      { id: "corp_http", transport: "streamable-http", url: "http://10.30.1.8/mcp", headers: {} },
    ]);

    // Command allowlist and blocked env are still enforced alongside outboundPolicy.
    const allowlistCombined = {
      allowCustomStdio: true,
      allowedStdioCommands: ["/opt/mcp/weather"],
      outboundPolicy: { allowLoopback: false, allowlist: ["10.30.0.0/16"] },
    };
    expect(() => mergeSavedConfig({ servers: [] }, { servers: [{ name: "bad_cmd", enabled: true, transport: "stdio", command: "/bin/sh" }] }, [], allowlistCombined))
      .toThrow("MCP_CONFIG_INVALID");
    expect(() => mergeSavedConfig({ servers: [] }, { servers: [{ name: "bad_env", enabled: true, transport: "stdio", command: "/opt/mcp/weather", env: { LD_PRELOAD: "/tmp/x.so" } }] }, [], allowlistCombined))
      .toThrow("MCP_CONFIG_INVALID");
    expect(() => connectionsOf({ name: "bad_http", enabled: true, transport: "sse", url: "http://169.254.169.254/latest" }, [], allowlistCombined))
      .toThrow("MCP_CONFIG_INVALID");
  });
});
