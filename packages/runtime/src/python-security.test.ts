import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DataAgentRuntime } from "./protocol.js";
import { MetadataStore } from "./metadata.js";
import { WorkspaceStore } from "./workspace.js";
import { validatePythonExecutable } from "./python-executable-policy.js";
import {
  createBwrapPythonRunner,
  createContainerPythonRunner,
  resolveIsolatedPythonRunner,
  runPythonJob,
  type IsolatedPythonRunner,
} from "./python-job.js";
import { createDataAgentApplication } from "./application/data-agent-application.js";
import { DataAgentSessionApplication, type ApplicationAgentAdapter } from "./application/host.js";
import { PiJsonlSessionStore } from "./session-store.js";
import { createCoreAgentToolDefinitions } from "./tools/core.js";

const realPython = execFileSync(
  process.platform === "win32" ? "python" : "python3",
  ["-c", "import sys; print(sys.executable)"],
  { encoding: "utf8" },
).trim();

const electronContext = { userId: "local", host: "electron" as const };
const webContext = { userId: "web-user", host: "web" as const };

describe("Python executable validation and job isolation", () => {
  describe("validatePythonExecutable", () => {
    it("accepts a real local Python interpreter and preserves symlink paths", async () => {
      const validated = await validatePythonExecutable(realPython);
      expect(validated).toBe(path.resolve(realPython));

      const dir = await mkdtemp(path.join(tmpdir(), "data-agent-py-link-"));
      try {
        const linkPath = path.join(dir, process.platform === "win32" ? "python3.exe" : "python3");
        try {
          await symlink(realPython, linkPath);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EPERM") return;
          throw error;
        }
        const validatedLink = await validatePythonExecutable(linkPath);
        expect(validatedLink).toBe(path.resolve(linkPath));
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    it("rejects non-Python executables, relative paths, directories, and symlinks to non-Python binaries", async () => {
      await expect(validatePythonExecutable("python3")).rejects.toThrow("PYTHON_EXECUTABLE_INVALID");
      await expect(validatePythonExecutable("")).rejects.toThrow("PYTHON_EXECUTABLE_INVALID");
      await expect(validatePythonExecutable(process.execPath)).rejects.toThrow("PYTHON_EXECUTABLE_INVALID");

      const dir = await mkdtemp(path.join(tmpdir(), "data-agent-py-bad-"));
      try {
        // Directory named python3
        const dirNamedPython = path.join(dir, "python3");
        await mkdir(dirNamedPython, { recursive: true });
        await expect(validatePythonExecutable(dirNamedPython)).rejects.toThrow("PYTHON_EXECUTABLE_INVALID");

        // Non-executable file named python3 on POSIX
        if (process.platform !== "win32") {
          const nonExec = path.join(dir, "nonexec", "python3");
          await mkdir(path.dirname(nonExec), { recursive: true });
          await writeFile(nonExec, "#!/bin/sh\necho nope\n", "utf8");
          await chmod(nonExec, 0o644);
          await expect(validatePythonExecutable(nonExec)).rejects.toThrow("PYTHON_EXECUTABLE_INVALID");
        }

        // Symlink named python3 pointing to node (non-Python binary)
        const disguisedLink = path.join(dir, "disguised", process.platform === "win32" ? "python3.exe" : "python3");
        await mkdir(path.dirname(disguisedLink), { recursive: true });
        try {
          await symlink(process.execPath, disguisedLink);
          await expect(validatePythonExecutable(disguisedLink)).rejects.toThrow("PYTHON_EXECUTABLE_INVALID");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    it("rejects Python executables located inside a user-writable workspace directory", async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "data-agent-py-ws-"));
      try {
        const wsRoot = path.join(dir, "workspace");
        await mkdir(wsRoot, { recursive: true });
        const fakePy = path.join(wsRoot, process.platform === "win32" ? "python3.exe" : "python3");
        await writeFile(fakePy, "#!/bin/sh\necho owned\n", "utf8");
        if (process.platform !== "win32") await chmod(fakePy, 0o755);
        await expect(validatePythonExecutable(fakePy, { deniedRoots: [wsRoot] })).rejects.toThrow("PYTHON_EXECUTABLE_FORBIDDEN");
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe("DataAgentRuntime command enforcement", () => {
    it("rejects external python_runtime overrides on Web Host in config.save and python.runtime.test", async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "data-agent-web-py-"));
      const metadata = new MetadataStore(path.join(dir, "app.db"));
      try {
        const runtime = new DataAgentRuntime({
          metadata,
          pythonExecutable: realPython,
          bundledPythonExecutable: realPython,
        });
        await expect(runtime.dispatch({
          protocolVersion: 1,
          requestId: "save-ext-web",
          command: { type: "config.save", patch: { python_runtime: { mode: "external", executable: realPython } } },
        }, webContext)).rejects.toMatchObject({ code: "INVALID_COMMAND" });

        expect(await metadata.getConfig("ui.settings")).toBeNull();

        await expect(runtime.dispatch({
          protocolVersion: 1,
          requestId: "test-ext-web",
          command: { type: "python.runtime.test", mode: "external", executable: realPython },
        }, webContext)).rejects.toMatchObject({ code: "INVALID_COMMAND" });

        await expect(runtime.dispatch({
          protocolVersion: 1,
          requestId: "test-bundled-override-web",
          command: { type: "python.runtime.test", mode: "bundled", executable: process.execPath },
        }, webContext)).rejects.toMatchObject({ code: "INVALID_COMMAND" });

        // Bundled mode without executable override tests the server-configured runtime.
        const ok = await runtime.dispatch({
          protocolVersion: 1,
          requestId: "test-bundled-web",
          command: { type: "python.runtime.test", mode: "bundled" },
        }, webContext);
        expect(ok.response).toMatchObject({ type: "test.result", success: true });
      } finally {
        await metadata.close();
        await rm(dir, { recursive: true, force: true });
      }
    });

    it("rejects arbitrary non-Python paths on Electron in config.save and python.runtime.test", async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "data-agent-electron-py-"));
      const metadata = new MetadataStore(path.join(dir, "app.db"));
      const workspace = new WorkspaceStore(path.join(dir, "workspace"), { userId: "local" });
      try {
        const runtime = new DataAgentRuntime({
          metadata,
          workspace,
          pythonExecutable: realPython,
          bundledPythonExecutable: realPython,
        });
        await expect(runtime.dispatch({
          protocolVersion: 1,
          requestId: "test-node",
          command: { type: "python.runtime.test", mode: "external", executable: process.execPath },
        }, electronContext)).rejects.toMatchObject({ code: "INVALID_COMMAND" });

        await expect(runtime.dispatch({
          protocolVersion: 1,
          requestId: "save-node",
          command: { type: "config.save", patch: { python_runtime: { mode: "external", executable: process.execPath } } },
        }, electronContext)).rejects.toMatchObject({ code: "INVALID_COMMAND" });

        expect(await metadata.getConfig("ui.settings")).toBeNull();
        expect(runtime.pythonExecutablePath).toBe(realPython);

        // Legitimate Python executable succeeds on Electron.
        const tested = await runtime.dispatch({
          protocolVersion: 1,
          requestId: "test-real-python",
          command: { type: "python.runtime.test", mode: "external", executable: realPython },
        }, electronContext);
        expect(tested.response).toMatchObject({ type: "test.result", success: true });
      } finally {
        await metadata.close();
        await rm(dir, { recursive: true, force: true });
      }
    });

    it("scopes python.run workspaces strictly under workspace.root/<sessionId> and rejects traversal", async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "data-agent-py-run-ws-"));
      const workspace = new WorkspaceStore(path.join(dir, "workspace"), { userId: "local" });
      try {
        const runtime = new DataAgentRuntime({
          workspace,
          pythonExecutable: realPython,
        });
        const response = await runtime.dispatch({
          protocolVersion: 1,
          requestId: "run-ok",
          sessionId: "sess-123",
          command: { type: "python.run", code: "import os; print(os.getcwd())" },
        }, { ...electronContext, sessionId: "sess-123" });

        expect(response.response.type).toBe("python.result");
        const result = response.response as { status: string; stdout: string; scriptPath: string };
        expect(result.status).toBe("success");
        const expectedSessionRoot = path.join(workspace.root, "sess-123");
        expect(path.dirname(path.dirname(result.scriptPath))).toBe(expectedSessionRoot);
        expect(result.stdout.trim()).toContain("sess-123");

        // Traversal sessionId must be rejected.
        await expect(runtime.dispatch({
          protocolVersion: 1,
          requestId: "run-escape",
          sessionId: "../outside",
          command: { type: "python.run", code: "print(1)" },
        }, { ...electronContext, sessionId: "../outside" })).rejects.toMatchObject({ code: "INVALID_COMMAND" });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    it("disables direct python.run on Web Host unless an isolated runner is configured", async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "data-agent-web-py-run-"));
      const workspace = new WorkspaceStore(path.join(dir, "workspace"));
      try {
        const unisolated = new DataAgentRuntime({
          workspace,
          pythonExecutable: realPython,
        });
        await expect(unisolated.dispatch({
          protocolVersion: 1,
          requestId: "web-run-denied",
          sessionId: "sess-web-1",
          command: { type: "python.run", code: "print('hi')" },
        }, { ...webContext, sessionId: "sess-web-1" })).rejects.toMatchObject({
          code: "INVALID_COMMAND",
        });

        const calls: Array<{ workspace: string; executable: string; code: string }> = [];
        const runner: IsolatedPythonRunner = {
          kind: "custom",
          async run(code, options) {
            calls.push({ workspace: options.workspace, executable: options.executable, code });
            return {
              jobId: "isolated-job-1",
              status: "success",
              exitCode: 0,
              stdout: "isolated-ok\n",
              stderr: "",
              scriptPath: path.join(options.workspace, "scripts", "isolated-job-1.py"),
              artifacts: [],
              durationMs: 5,
            };
          },
        };
        const isolated = new DataAgentRuntime({
          workspace,
          pythonExecutable: realPython,
          isolatedPythonRunner: runner,
        });
        const response = await isolated.dispatch({
          protocolVersion: 1,
          requestId: "web-run-isolated",
          sessionId: "sess-web-2",
          command: { type: "python.run", code: "print('hi')" },
        }, { ...webContext, sessionId: "sess-web-2" });
        expect(response.response).toMatchObject({ type: "python.result", status: "success", stdout: "isolated-ok\n" });
        expect(calls).toEqual([{
          workspace: path.join(workspace.root, "sess-web-2"),
          executable: realPython,
          code: "print('hi')",
        }]);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe("DataAgentApplication startup validation", () => {
    it("falls back to bundled Python when persisted python_runtime.executable is invalid or on Web Host", async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "data-agent-app-py-"));
      try {
        const metadataDir = path.join(dir, "metadata");
        await mkdir(metadataDir, { recursive: true });
        const metadata = new MetadataStore(path.join(metadataDir, "app.db"));
        await metadata.setConfig("ui.settings", {
          python_runtime: { mode: "external", executable: process.execPath },
        });
        await metadata.close();

        // Electron falls back to bundled when persisted executable fails validation.
        const electronApp = await createDataAgentApplication({
          dataRoot: dir,
          host: "electron",
          bundledPythonExecutable: realPython,
          resolveProfile: async () => ({ provider: "openai", model: "test", apiKey: "test" }),
          systemPrompt: "You are Data Agent.",
        });
        expect(electronApp.pythonExecutablePath).toBe(realPython);
        await electronApp.close();

        // Persist a valid external Python path, then verify Web Host ignores it.
        const metadata2 = new MetadataStore(path.join(metadataDir, "app.db"));
        await metadata2.setConfig("ui.settings", {
          python_runtime: { mode: "external", executable: realPython },
        });
        await metadata2.close();

        const webApp = await createDataAgentApplication({
          dataRoot: dir,
          host: "web",
          bundledPythonExecutable: "/server/bundled/python3",
          resolveProfile: async () => ({ provider: "openai", model: "test", apiKey: "test" }),
          systemPrompt: "You are Data Agent.",
        });
        expect(webApp.pythonExecutablePath).toBe("/server/bundled/python3");
        await webApp.close();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe("Session run_python tool isolation policy", () => {
    const profile = { provider: "openai", model: "test", apiKey: "test" };
    const stubQueryExecutor = {
      run: async () => ({ columns: [], rows: [], truncated: false }),
    };
    const invocation = (invocationId: string) => ({
      operationId: "op-1",
      invocationId,
      getMemo: async () => undefined,
      setMemo: async () => undefined,
    }) as never;

    it("disables unisolated run_python on Web sessions with an interpreter while preserving Electron desktop behavior", async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "data-agent-session-py-unisolated-"));
      try {
        const workspace = new WorkspaceStore(path.join(dir, "workspace"));

        // Core tool definitions omit run_python when requireIsolatedPython is set without a runner.
        const coreWebTools = createCoreAgentToolDefinitions({
          workspace,
          pythonExecutable: realPython,
          requireIsolatedPython: true,
        }).map((def) => def.tool.name);
        expect(coreWebTools).not.toContain("run_python");

        const coreDesktopTools = createCoreAgentToolDefinitions({
          workspace,
          pythonExecutable: realPython,
        }).map((def) => def.tool.name);
        expect(coreDesktopTools).toContain("run_python");

        // DataAgentSessionApplication disables run_python on web sessions without an isolated runner,
        // while keeping local execution available on electron sessions.
        const sessionStore = new PiJsonlSessionStore(path.join(dir, "sessions"));
        await sessionStore.create({ sessionId: "sess-web-unisolated" });
        await sessionStore.create({ sessionId: "sess-electron-local" });
        const sessionApp = new DataAgentSessionApplication({
          sessionStore,
          workspace,
          pythonExecutable: realPython,
          profile,
          systemPrompt: "You are Data Agent.",
          createMissingSessions: false,
          authorizeSession: async () => true,
        });
        try {
          const webHost = await sessionApp.session({ userId: "web-user", host: "web", sessionId: "sess-web-unisolated" });
          expect(await webHost.getActiveTools()).not.toContain("run_python");
          expect(webHost.tools.find((tool) => tool.name === "run_python")).toBeUndefined();

          const electronHost = await sessionApp.session({ userId: "local", host: "electron", sessionId: "sess-electron-local" });
          expect(await electronHost.getActiveTools()).toContain("run_python");
          const desktopRunPython = electronHost.tools.find((tool) => tool.name === "run_python") as any;
          expect(desktopRunPython).toBeDefined();
          const desktopResult = await desktopRunPython.execute(
            "call-desktop",
            { code: "print('desktop-ok')" },
            undefined,
            { sessionId: "sess-electron-local", principalId: "local" },
            invocation("call-desktop"),
            {} as never,
          );
          expect((desktopResult.content[0] as { text: string }).text.trim()).toBe("desktop-ok");
        } finally {
          await sessionApp.close();
          await sessionStore.close().catch(() => undefined);
        }

        // DataAgentApplication.create enforces the same policy end-to-end on Web vs Electron.
        const webRoot = path.join(dir, "web-app");
        const webApp = await createDataAgentApplication({
          dataRoot: webRoot,
          host: "web",
          pythonExecutable: realPython,
          queryExecutor: stubQueryExecutor,
          resolveProfile: async () => profile,
          systemPrompt: "You are Data Agent.",
        });
        try {
          const task = await webApp.dispatch({
            protocolVersion: 1,
            requestId: "web-task",
            command: { type: "task.create", name: "Task" },
          }, webContext);
          const taskId = (task.response as { item: { id: string } }).item.id;
          const created = await webApp.dispatch({
            protocolVersion: 1,
            requestId: "web-session",
            command: { type: "session.create", taskId, name: "Session" },
          }, webContext);
          const sessionId = (created.response as { item: { id: string } }).item.id;
          const agent = (webApp as unknown as { agent: ApplicationAgentAdapter }).agent;
          const activeTools = await agent.getActiveTools({ sessionId, userId: webContext.userId });
          expect(activeTools).not.toContain("run_python");
        } finally {
          await webApp.close();
        }

        const electronRoot = path.join(dir, "electron-app");
        const electronApp = await createDataAgentApplication({
          dataRoot: electronRoot,
          host: "electron",
          pythonExecutable: realPython,
          queryExecutor: stubQueryExecutor,
          resolveProfile: async () => profile,
          systemPrompt: "You are Data Agent.",
        });
        try {
          const task = await electronApp.dispatch({
            protocolVersion: 1,
            requestId: "electron-task",
            command: { type: "task.create", name: "Task" },
          }, electronContext);
          const taskId = (task.response as { item: { id: string } }).item.id;
          const created = await electronApp.dispatch({
            protocolVersion: 1,
            requestId: "electron-session",
            command: { type: "session.create", taskId, name: "Session" },
          }, electronContext);
          const sessionId = (created.response as { item: { id: string } }).item.id;
          const agent = (electronApp as unknown as { agent: ApplicationAgentAdapter }).agent;
          const activeTools = await agent.getActiveTools({ sessionId, userId: electronContext.userId });
          expect(activeTools).toContain("run_python");
        } finally {
          await electronApp.close();
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    it("registers run_python on Web sessions and routes execution through isolatedPythonRunner when configured", async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "data-agent-session-py-isolated-"));
      try {
        const calls: Array<{ workspace: string; executable: string; code: string }> = [];
        const runner: IsolatedPythonRunner = {
          kind: "custom",
          run: async (code, options) => {
            calls.push({ workspace: options.workspace, executable: options.executable, code });
            return {
              jobId: "isolated-session-job",
              status: "success",
              exitCode: 0,
              stdout: "isolated-session-ok\n",
              stderr: "",
              scriptPath: path.join(options.workspace, "scripts", "isolated-session-job.py"),
              artifacts: [],
              durationMs: 3,
            };
          },
        };

        const workspace = new WorkspaceStore(path.join(dir, "workspace"));
        const sessionStore = new PiJsonlSessionStore(path.join(dir, "sessions"));
        await sessionStore.create({ sessionId: "sess-web-isolated" });
        const sessionApp = new DataAgentSessionApplication({
          sessionStore,
          workspace,
          pythonExecutable: realPython,
          isolatedPythonRunner: runner,
          profile,
          systemPrompt: "You are Data Agent.",
          createMissingSessions: false,
          authorizeSession: async () => true,
        });
        try {
          const webHost = await sessionApp.session({ userId: "web-user", host: "web", sessionId: "sess-web-isolated" });
          expect(await webHost.getActiveTools()).toContain("run_python");
          const runPythonTool = webHost.tools.find((tool) => tool.name === "run_python") as any;
          expect(runPythonTool).toBeDefined();
          const result = await runPythonTool.execute(
            "call-isolated",
            { code: "print('session-isolated')" },
            undefined,
            { sessionId: "sess-web-isolated", principalId: "web-user" },
            invocation("call-isolated"),
            {} as never,
          );
          expect((result.content[0] as { text: string }).text).toBe("isolated-session-ok\n");
          expect(calls).toEqual([{
            workspace: path.join(workspace.root, "sess-web-isolated"),
            executable: realPython,
            code: "print('session-isolated')",
          }]);
        } finally {
          await sessionApp.close();
          await sessionStore.close().catch(() => undefined);
        }

        // DataAgentApplication.create also exposes run_python on Web sessions when isolatedPythonRunner is configured.
        const webRoot = path.join(dir, "web-app-isolated");
        const webApp = await createDataAgentApplication({
          dataRoot: webRoot,
          host: "web",
          pythonExecutable: realPython,
          isolatedPythonRunner: runner,
          queryExecutor: stubQueryExecutor,
          resolveProfile: async () => profile,
          systemPrompt: "You are Data Agent.",
        });
        try {
          const task = await webApp.dispatch({
            protocolVersion: 1,
            requestId: "web-iso-task",
            command: { type: "task.create", name: "Task" },
          }, webContext);
          const taskId = (task.response as { item: { id: string } }).item.id;
          const created = await webApp.dispatch({
            protocolVersion: 1,
            requestId: "web-iso-session",
            command: { type: "session.create", taskId, name: "Session" },
          }, webContext);
          const sessionId = (created.response as { item: { id: string } }).item.id;
          const agent = (webApp as unknown as { agent: ApplicationAgentAdapter }).agent;
          const activeTools = await agent.getActiveTools({ sessionId, userId: webContext.userId });
          expect(activeTools).toContain("run_python");
        } finally {
          await webApp.close();
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe("PYTHON_WORKSPACE_BOOTSTRAP defense-in-depth and isolation runners", () => {
    it("blocks socket.connect and socket.bind inside runPythonJob", async () => {
      const workspace = await mkdtemp(path.join(tmpdir(), "data-agent-py-audit-"));
      try {
        const statements = [
          "import socket; s = socket.socket(); s.bind(('127.0.0.1', 0))",
          "import socket; s = socket.socket(); s.connect(('127.0.0.1', 1))",
        ];
        for (const code of statements) {
          const result = await runPythonJob(code, { workspace, executable: realPython });
          expect(result.status).toBe("error");
          expect(result.stderr).toContain("WORKSPACE_ACCESS_DENIED");
        }
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    });

    it("allows ctypes loading required by numpy/pandas inside runPythonJob", async () => {
      const workspace = await mkdtemp(path.join(tmpdir(), "data-agent-py-ctypes-"));
      try {
        const code = process.platform === "win32"
          ? "import ctypes\nprint(ctypes.windll.kernel32 is not None)"
          : "import ctypes\nprint(ctypes.CDLL(None) is not None)";
        const result = await runPythonJob(code, { workspace, executable: realPython });
        expect(result.stderr).toBe("");
        expect(result.status).toBe("success");
        expect(result.stdout.trim()).toBe("True");
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    });

    it("imports bundled numpy and pandas and computes Series sum inside runPythonJob", async () => {
      const bundledPython = path.resolve(
        import.meta.dirname,
        "../../../dist/python-runtime",
        process.platform === "win32" ? "python.exe" : "bin/python",
      );
      let executable: string | undefined;
      if (existsSync(bundledPython)) {
        executable = bundledPython;
      } else {
        try {
          execFileSync(realPython, ["-c", "import numpy, pandas"], { stdio: "ignore" });
          executable = realPython;
        } catch {
          executable = undefined;
        }
      }
      if (!executable) return;

      const workspace = await mkdtemp(path.join(tmpdir(), "data-agent-py-data-"));
      try {
        const result = await runPythonJob(
          "import numpy, pandas\nprint(pandas.Series([1, 2]).sum())",
          { workspace, executable },
        );
        expect(result.stderr).toBe("");
        expect(result.status).toBe("success");
        expect(result.stdout.trim()).toBe("3");
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    });

    it("constructs bwrap and container isolation commands with disabled network and scoped workspace mount", () => {
      const bwrap = createBwrapPythonRunner();
      const bwrapCmd = bwrap.buildCommand!({
        executable: "/usr/bin/python3",
        bootstrapPath: "/ws/scripts/job.bootstrap.py",
        scriptPath: "/ws/scripts/job.py",
        jobId: "job",
        workspace: "/ws",
        env: { PATH: "/usr/bin" },
      });
      expect(bwrapCmd.command).toBe("bwrap");
      expect(bwrapCmd.args).toContain("--unshare-net");
      expect(bwrapCmd.args).toContain("--bind");
      expect(bwrapCmd.args).toContain("/ws");

      const docker = createContainerPythonRunner({ runtime: "docker", image: "python:3.12-slim" });
      const dockerCmd = docker.buildCommand!({
        executable: "/usr/bin/python3",
        bootstrapPath: "/ws/scripts/job.bootstrap.py",
        scriptPath: "/ws/scripts/job.py",
        jobId: "job",
        workspace: "/ws",
        env: { PATH: "/usr/bin" },
      });
      expect(dockerCmd.command).toBe("docker");
      expect(dockerCmd.args).toContain("--network=none");
      expect(dockerCmd.args).toContain("--cap-drop=ALL");
      expect(dockerCmd.args).toContain("--read-only");
      expect(dockerCmd.args).toContain("type=bind,src=/ws,dst=/workspace");

      expect(resolveIsolatedPythonRunner({})).toBeUndefined();
      expect(resolveIsolatedPythonRunner({ DATA_AGENT_PYTHON_ISOLATION: "bwrap" })?.kind).toBe("bwrap");
      expect(resolveIsolatedPythonRunner({ DATA_AGENT_PYTHON_ISOLATION: "docker", DATA_AGENT_PYTHON_CONTAINER_IMAGE: "python:3.12-slim" })?.kind).toBe("docker");
    });
  });
});
