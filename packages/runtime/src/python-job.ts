import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFile, mkdir, readdir, unlink } from "node:fs/promises";
import path from "node:path";

export interface PythonJobResult { jobId: string; status: "success" | "error" | "timeout" | "aborted"; exitCode: number | null; stdout: string; stderr: string; scriptPath: string; artifacts: string[]; durationMs: number }

export interface IsolatedPythonCommandRequest {
  readonly executable: string;
  readonly bootstrapPath: string;
  readonly scriptPath: string;
  readonly jobId: string;
  readonly workspace: string;
  readonly env: NodeJS.ProcessEnv;
}

export interface IsolatedPythonCommand {
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: NodeJS.ProcessEnv;
}

export interface IsolatedPythonRunner {
  readonly kind: "bwrap" | "docker" | "podman" | "custom";
  buildCommand?(request: IsolatedPythonCommandRequest): IsolatedPythonCommand;
  run?(code: string, options: { readonly workspace: string; readonly executable: string; readonly timeoutMs?: number; readonly signal?: AbortSignal }): Promise<PythonJobResult>;
}

export interface PythonJobOptions {
  workspace: string;
  executable: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Optional OS-level isolation runner (e.g. bwrap, rootless container, or dedicated worker). */
  isolatedRunner?: IsolatedPythonRunner;
}

export function createBwrapPythonRunner(options: { readonly bwrapPath?: string; readonly readOnlyPaths?: readonly string[] } = {}): IsolatedPythonRunner {
  const bwrapPath = options.bwrapPath ?? "bwrap";
  const roPaths = options.readOnlyPaths ?? ["/usr", "/lib", "/lib64", "/bin", "/etc/alternatives", "/opt"];
  return {
    kind: "bwrap",
    buildCommand({ executable, bootstrapPath, workspace, env }) {
      const args: string[] = [
        "--unshare-net",
        "--unshare-pid",
        "--unshare-ipc",
        "--unshare-uts",
        "--die-with-parent",
        "--new-session",
        "--proc", "/proc",
        "--dev", "/dev",
        "--tmpfs", "/tmp",
      ];
      for (const roPath of roPaths) {
        args.push("--ro-bind-try", roPath, roPath);
      }
      args.push("--bind", workspace, workspace, "--chdir", workspace, "--", executable, bootstrapPath);
      return { command: bwrapPath, args, env };
    },
  };
}

export function createContainerPythonRunner(options: { readonly runtime?: "docker" | "podman"; readonly image: string; readonly pythonCommand?: string }): IsolatedPythonRunner {
  const runtime = options.runtime ?? "docker";
  const pythonCommand = options.pythonCommand ?? "python3";
  return {
    kind: runtime,
    buildCommand({ jobId, workspace }) {
      const containerWorkspace = "/workspace";
      const containerBootstrap = `${containerWorkspace}/scripts/${jobId}.bootstrap.py`;
      const containerScript = `${containerWorkspace}/scripts/${jobId}.py`;
      const confinement = JSON.stringify({ workspace: containerWorkspace, script: containerScript });
      return {
        command: runtime,
        args: [
          "run",
          "--rm",
          "--network=none",
          "--cap-drop=ALL",
          "--security-opt=no-new-privileges",
          "--read-only",
          "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m",
          "--mount", `type=bind,src=${workspace},dst=${containerWorkspace}`,
          "-w", containerWorkspace,
          "-e", `DATA_AGENT_PYTHON_CONFINEMENT=${confinement}`,
          options.image,
          pythonCommand,
          containerBootstrap,
        ],
      };
    },
  };
}

export function resolveIsolatedPythonRunner(env: Readonly<Record<string, string | undefined>> = process.env): IsolatedPythonRunner | undefined {
  const mode = env.DATA_AGENT_PYTHON_ISOLATION?.trim().toLowerCase();
  if (!mode || mode === "none") return undefined;
  if (mode === "bwrap") {
    return createBwrapPythonRunner({
      ...(env.DATA_AGENT_PYTHON_BWRAP_PATH ? { bwrapPath: env.DATA_AGENT_PYTHON_BWRAP_PATH } : {}),
    });
  }
  if (mode === "docker" || mode === "podman") {
    const image = env.DATA_AGENT_PYTHON_CONTAINER_IMAGE?.trim();
    if (!image) return undefined;
    return createContainerPythonRunner({ runtime: mode, image });
  }
  return undefined;
}

const PYTHON_ENV_ALLOWLIST = new Set([
  "PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "TEMP", "TMP", "TMPDIR",
  "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES",
  "PROGRAMFILES(X86)", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS", "LANG", "LC_ALL", "LC_CTYPE",
]);

/** Agent-authored code receives only OS/process essentials, never ambient host credentials. */
export function pythonJobEnvironment(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(source).filter(([name]) => PYTHON_ENV_ALLOWLIST.has(name.toUpperCase())));
}

/**
 * Bootstrap that confines agent-authored code before it runs: file access is
 * limited to the session workspace (read/write), the Python installation and
 * the temp directory (read/write), and subprocess/shell execution is refused.
 * Audit hooks guard against accidental reads of host files such as evaluation
 * gold answers; they are not a security boundary against hostile code.
 */
export const PYTHON_WORKSPACE_BOOTSTRAP = String.raw`import json, os, runpy, site, sys, sysconfig, tempfile, threading

_config = json.loads(os.environ.pop("DATA_AGENT_PYTHON_CONFINEMENT"))
_script = _config["script"]
sys.dont_write_bytecode = True
# The host decodes output as UTF-8; on a Chinese Windows locale pipes default to GBK.
for _stream in (sys.stdout, sys.stderr):
    _stream.reconfigure(encoding="utf-8")

def _norm(value):
    try:
        text = os.fsdecode(value)
    except TypeError:
        return None
    if text.startswith("file:"):
        text = text[5:].split("?", 1)[0]
    return os.path.normcase(os.path.realpath(os.path.abspath(text)))

def _roots(values):
    result = []
    for value in values:
        if value:
            normalized = _norm(value)
            if normalized and normalized not in result:
                result.append(normalized)
    return result

_write_roots = _roots([_config["workspace"], tempfile.gettempdir()])
_read_candidates = [sys.prefix, sys.base_prefix, sys.exec_prefix, sys.base_exec_prefix]
_read_candidates += list(sysconfig.get_paths().values())
try:
    _read_candidates += list(site.getsitepackages())
except Exception:
    pass
try:
    _read_candidates.append(site.getusersitepackages())
except Exception:
    pass
if os.name == "nt":
    _read_candidates += [os.environ.get("SYSTEMROOT"), os.environ.get("WINDIR")]
else:
    _read_candidates += ["/usr", "/etc", "/lib", "/lib64", "/opt", "/dev/null", "/dev/urandom", "/proc/self"]
_read_roots = _write_roots + _roots(_read_candidates)

def _inside(path, roots):
    return any(path == root or path.startswith(root.rstrip(os.sep) + os.sep) for root in roots)

_guard = threading.local()

def _deny(detail):
    raise PermissionError("WORKSPACE_ACCESS_DENIED: " + str(detail) + " (run_python may only access the session workspace; query data through query_database)")

def _check(path, write):
    if isinstance(path, int) or path is None:
        return
    normalized = _norm(path)
    if normalized is None:
        return
    if not _inside(normalized, _write_roots if write else _read_roots):
        _deny(os.fsdecode(path))

_WRITE_FLAGS = os.O_WRONLY | os.O_RDWR | os.O_APPEND | os.O_CREAT | os.O_TRUNC
# Do not deny ctypes.dlopen/ctypes.dlsym here: numpy, pandas, and stdlib ctypes
# load system and bundled DLLs/shared libraries during import (e.g. kernel32 on Windows).
# OS-level isolation via IsolatedPythonRunner is the security boundary on Web Host.
_DENIED_EVENTS = {"subprocess.Popen", "os.system", "os.exec", "os.spawn", "os.posix_spawn", "os.startfile", "os.fork", "os.forkpty", "pty.spawn", "socket.connect", "socket.bind"}
_WRITE_PATH_EVENTS = {"os.remove", "os.rmdir", "os.mkdir", "os.chmod", "os.truncate", "os.utime", "shutil.rmtree", "os.symlink", "os.link"}

def _hook(event, args):
    if getattr(_guard, "active", False):
        return
    _guard.active = True
    try:
        if event in _DENIED_EVENTS:
            _deny(event)
        elif event == "open":
            path, mode, flags = (tuple(args) + (None, None, None))[:3]
            write = (isinstance(mode, str) and any(flag in mode for flag in "wax+")) or (isinstance(flags, int) and bool(flags & _WRITE_FLAGS))
            _check(path, write)
        elif event in ("os.listdir", "os.scandir", "os.chdir"):
            _check(args[0] if args else ".", False)
        elif event in _WRITE_PATH_EVENTS:
            _check(args[0] if args else None, True)
        elif event in ("os.rename", "shutil.copyfile", "shutil.copytree", "shutil.move"):
            if len(args) >= 2:
                _check(args[0], event == "os.rename" or event == "shutil.move")
                _check(args[1], True)
        elif event == "sqlite3.connect":
            database = args[0] if args else ""
            if isinstance(database, (str, bytes, os.PathLike)) and os.fsdecode(database) not in ("", ":memory:"):
                _check(database, False)
    finally:
        _guard.active = False

sys.addaudithook(_hook)
sys.argv = [_script]
runpy.run_path(_script, run_name="__main__")
`;

export async function runPythonJob(code: string, options: PythonJobOptions): Promise<PythonJobResult> {
  const workspace = path.resolve(options.workspace);
  if (options.isolatedRunner?.run) {
    return options.isolatedRunner.run(code, {
      workspace,
      executable: options.executable,
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  }
  const jobId = randomUUID();
  const started = Date.now();
  const scripts = path.join(workspace, "scripts");
  await mkdir(scripts, { recursive: true });
  const scriptPath = path.join(scripts, `${jobId}.py`);
  await writeFile(scriptPath, code, "utf8");
  const bootstrapPath = path.join(scripts, `${jobId}.bootstrap.py`);
  await writeFile(bootstrapPath, PYTHON_WORKSPACE_BOOTSTRAP, "utf8");
  const baseEnv: NodeJS.ProcessEnv = { ...pythonJobEnvironment(), DATA_AGENT_PYTHON_CONFINEMENT: JSON.stringify({ workspace, script: scriptPath }) };
  const launch = options.isolatedRunner?.buildCommand
    ? options.isolatedRunner.buildCommand({ executable: options.executable, bootstrapPath, scriptPath, jobId, workspace, env: baseEnv })
    : { command: options.executable, args: [bootstrapPath], env: baseEnv };
  return await new Promise((resolve) => {
    const child = spawn(launch.command, [...launch.args], { cwd: workspace, shell: false, windowsHide: true, env: launch.env ?? pythonJobEnvironment() });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    let status: PythonJobResult["status"] = "error";
    const timer = setTimeout(() => { status = "timeout"; child.kill(); }, options.timeoutMs ?? 60000);
    const abort = () => { status = "aborted"; child.kill(); };
    options.signal?.addEventListener("abort", abort, { once: true });
    let finished = false;
    const finish = (exitCode: number | null, extraStderr = "") => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      unlink(bootstrapPath).catch(() => undefined).then(() => readdir(workspace)).then((artifacts) => resolve({ jobId, status, exitCode, stdout, stderr: `${stderr}${extraStderr}`, scriptPath, artifacts, durationMs: Date.now() - started }));
    };
    child.on("error", (error) => finish(null, error.message));
    child.on("close", (exitCode) => {
      if (status !== "timeout" && status !== "aborted") status = exitCode === 0 ? "success" : "error";
      finish(exitCode);
    });
  });
}
