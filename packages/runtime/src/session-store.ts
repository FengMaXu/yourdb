import { JsonlSessionRepo, type JsonlSessionMetadata, type Session } from "@earendil-works/pi-agent-core";
import { TODO_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import { NodeExecutionEnv } from "@earendil-works/pi-agent-core/node";
import type { AgentMessage, Entry } from "@earendil-works/pi-agent-core";
import { mkdir } from "node:fs/promises";
import path from "node:path";

function isMissingSessionFileError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.message.startsWith("Session file does not exist:")) return true;
  const code = (error as { code?: unknown }).code;
  if (code === "not_found" || code === "ENOENT") return true;
  const cause = (error as { cause?: unknown }).cause;
  if (cause instanceof Error) {
    const causeCode = (cause as { code?: unknown }).code;
    if (causeCode === "not_found" || causeCode === "ENOENT") return true;
  }
  return false;
}

/**
 * Application-facing adapter around the Pi 0.85 Session. The native Session
 * remains the only persistence authority; this adapter is not a second store.
 */
export class PiApplicationSession {
  constructor(readonly native: Session<any>, readonly applicationMetadata: Record<string, unknown> = {}) {}

  get id(): string { return this.native.metadata.id; }
  get metadata(): Record<string, unknown> { return { ...this.native.metadata, ...this.applicationMetadata }; }

  async appendMessage(message: AgentMessage): Promise<string> {
    const branch = await this.native.branch("main", TODO_CONTEXT)
      ?? await this.native.createBranch("main", null, TODO_CONTEXT);
    return branch.appendMessage(message, TODO_CONTEXT);
  }

  async getEntries(): Promise<readonly Entry[]> {
    return this.native.findEntries(undefined, TODO_CONTEXT);
  }
}

export type SessionInput = Session<any> | PiApplicationSession;

export function unwrapApplicationSession(session: SessionInput): Session<any> {
  return session instanceof PiApplicationSession ? session.native : session;
}

export class PiJsonlSessionStore {
  private readonly repo: JsonlSessionRepo;
  private readonly cwd: string;
  private readonly opened = new Map<string, PiApplicationSession>();
  private readonly metadataIndex = new Map<string, JsonlSessionMetadata>();
  private readonly applicationMetadata = new Map<string, Record<string, unknown>>();

  constructor(root: string) {
    this.cwd = path.resolve(root);
    this.repo = new JsonlSessionRepo({
      fileSystem: new NodeExecutionEnv({ cwd: this.cwd }),
      sessionsRoot: this.cwd,
    });
  }

  async create(metadata: Record<string, unknown> = {}): Promise<PiApplicationSession> {
    await mkdir(this.cwd, { recursive: true });
    const explicitId = typeof metadata.sessionId === "string" && metadata.sessionId.trim()
      ? metadata.sessionId.trim()
      : undefined;
    const session = await this.repo.create({ cwd: this.cwd, ...(explicitId ? { id: explicitId } : {}) }, TODO_CONTEXT);
    const appMetadata = { ...metadata };
    this.metadataIndex.set(session.metadata.id, session.metadata);
    this.applicationMetadata.set(session.metadata.id, appMetadata);
    const wrapped = new PiApplicationSession(session, appMetadata);
    this.opened.set(session.metadata.id, wrapped);
    return wrapped;
  }

  async list(): Promise<readonly unknown[]> {
    await mkdir(this.cwd, { recursive: true });
    const listed = await this.repo.list({ cwd: this.cwd }, TODO_CONTEXT);
    for (const item of listed) {
      this.metadataIndex.set(item.id, item);
    }
    return listed.map((item) => ({ ...item, metadata: this.applicationMetadata.get(item.id) ?? {} }));
  }

  async open(metadata: unknown): Promise<PiApplicationSession> {
    const value = (metadata instanceof PiApplicationSession ? metadata.native : metadata) as { id?: string; metadata?: { id?: string } };
    const id = value && typeof value === "object" ? value.metadata?.id ?? value.id : undefined;
    const existing = id ? this.opened.get(id) : undefined;
    if (existing) return existing;
    const opened = await this.repo.open(value as any, TODO_CONTEXT);
    this.metadataIndex.set(opened.metadata.id, opened.metadata);
    const appMetadata = this.applicationMetadata.get(opened.metadata.id) ?? {};
    const wrapped = new PiApplicationSession(opened, appMetadata);
    this.opened.set(opened.metadata.id, wrapped);
    return wrapped;
  }

  async openByAppSessionId(sessionId: string): Promise<PiApplicationSession> {
    const existing = this.opened.get(sessionId);
    if (existing) return existing;

    const indexed = this.metadataIndex.get(sessionId);
    if (indexed) {
      try {
        return await this.openIndexedSession(indexed);
      } catch (error) {
        if (!isMissingSessionFileError(error)) throw error;
        this.metadataIndex.delete(sessionId);
      }
    }

    const listed = await this.repo.list({ cwd: this.cwd }, TODO_CONTEXT);
    let matched: JsonlSessionMetadata | undefined;
    for (const item of listed) {
      this.metadataIndex.set(item.id, item);
      if (item.id === sessionId) matched = item;
    }
    if (!matched) throw new Error(`SESSION_NOT_FOUND: ${sessionId}`);
    const existingAfterScan = this.opened.get(matched.id);
    if (existingAfterScan) return existingAfterScan;
    return this.openIndexedSession(matched);
  }

  private async openIndexedSession(metadata: JsonlSessionMetadata): Promise<PiApplicationSession> {
    const opened = await this.repo.open(metadata, TODO_CONTEXT);
    this.metadataIndex.set(opened.metadata.id, opened.metadata);
    const appMetadata = this.applicationMetadata.get(opened.metadata.id) ?? {};
    const wrapped = new PiApplicationSession(opened, appMetadata);
    this.opened.set(opened.metadata.id, wrapped);
    return wrapped;
  }

  /** A closed Session cannot be reused: forget it, so the next open reads it from disk again. */
  release(sessionId: string): void {
    this.opened.delete(sessionId);
  }

  async close(): Promise<void> {
    this.opened.clear();
    this.metadataIndex.clear();
    await this.repo.close(TODO_CONTEXT);
  }
}
