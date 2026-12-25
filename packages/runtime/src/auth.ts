import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";

export interface AuthUser { id: string; username: string; displayName: string }
export interface AuthSession { user: AuthUser; token: string; expiresAt: number }

export const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface LocalAuthServiceOptions {
  /** Session lifetime in milliseconds (defaults to 7 days). */
  readonly sessionTtlMs?: number;
  /** Clock function for expiration checks (defaults to Date.now). */
  readonly now?: () => number;
}

/**
 * Minimal store contract (satisfied by MetadataStore) so credentials and
 * sessions survive host restarts. Without a store the service falls back to
 * an in-memory mode intended for tests only.
 */
export interface LocalAuthStore {
  call(op: string, userId: string, values?: Record<string, unknown>): Promise<any>;
}

interface UserRecord { user: AuthUser; hash: Buffer; salt: Buffer }
interface TokenRecord { user: AuthUser; expiresAt: number }

export class LocalAuthService {
  private users = new Map<string, UserRecord>();
  private tokens = new Map<string, TokenRecord>();
  private readonly sessionTtlMs: number;
  private readonly now: () => number;

  constructor(private readonly store?: LocalAuthStore, options: LocalAuthServiceOptions = {}) {
    this.sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    this.now = options.now ?? Date.now;
  }

  private hash(password: string, salt: Buffer): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      scrypt(password, salt, 32, (error, derivedKey) => {
        if (error) reject(error);
        else resolve(derivedKey);
      });
    });
  }

  private hashToken(token: string): string { return createHash("sha256").update(token).digest("hex"); }

  private async issueSession(user: AuthUser): Promise<AuthSession> {
    const current = this.now();
    const expiresAt = current + this.sessionTtlMs;
    const token = randomBytes(32).toString("hex");
    const tokenHash = this.hashToken(token);
    if (!this.store) {
      for (const [key, entry] of this.tokens) {
        if (entry.expiresAt <= current) this.tokens.delete(key);
      }
      this.tokens.set(tokenHash, { user, expiresAt });
      return { user, token, expiresAt };
    }
    await this.store.call("auth.token.set", "system", {
      token: tokenHash,
      userId: user.id,
      username: user.username,
      displayName: user.displayName,
      expiresAt,
    });
    return { user, token, expiresAt };
  }

  /** Number of registered accounts (0 ⇒ registration open for the first admin). */
  async userCount(): Promise<number> {
    if (!this.store) return this.users.size;
    const result = await this.store.call("auth.userCount", "system") as { count: number };
    return Number(result?.count ?? 0);
  }

  async register(username: string, password: string, displayName = username): Promise<AuthUser> {
    if (!username || !password) throw new Error("AUTH_REGISTRATION_FAILED");
    if (!this.store) {
      if (this.users.size > 0) throw new Error("AUTH_REGISTRATION_CLOSED");
      const salt = randomBytes(16);
      const user = { id: randomUUID(), username, displayName };
      const hash = await this.hash(password, salt);
      // Re-check after awaiting async scrypt so concurrent in-memory registrations remain single-user.
      if (this.users.size > 0) throw new Error("AUTH_REGISTRATION_CLOSED");
      this.users.set(username, { user, hash, salt });
      return user;
    }
    // Fast-path avoid hashing when already closed; SQLite BEGIN IMMEDIATE in auth.register enforces atomicity under concurrency.
    if ((await this.userCount()) > 0) throw new Error("AUTH_REGISTRATION_CLOSED");
    const salt = randomBytes(16);
    const user = { id: randomUUID(), username, displayName };
    const hash = await this.hash(password, salt);
    const result = await this.store.call("auth.register", "system", {
      username, userId: user.id, displayName, salt: salt.toString("hex"), hash: hash.toString("hex"),
    }) as { ok: boolean; reason?: string };
    if (!result?.ok) throw new Error(result?.reason ?? "AUTH_REGISTRATION_FAILED");
    return user;
  }

  async registerAndLogin(username: string, password: string, displayName = username): Promise<AuthSession> {
    const user = await this.register(username, password, displayName);
    return this.issueSession(user);
  }

  async login(username: string, password: string): Promise<AuthSession> {
    if (!this.store) {
      const record = this.users.get(username); if (!record) throw new Error("AUTH_INVALID_CREDENTIALS");
      const derived = await this.hash(password, record.salt);
      if (!timingSafeEqual(derived, record.hash)) throw new Error("AUTH_INVALID_CREDENTIALS");
      return this.issueSession(record.user);
    }
    const row = await this.store.call("auth.verify", "system", { username }) as
      { userId: string; displayName: string; salt: string; hash: string } | null;
    if (!row) throw new Error("AUTH_INVALID_CREDENTIALS");
    const salt = Buffer.from(row.salt, "hex");
    const derived = await this.hash(password, salt);
    if (!timingSafeEqual(derived, Buffer.from(row.hash, "hex"))) throw new Error("AUTH_INVALID_CREDENTIALS");
    const user = { id: row.userId, username, displayName: row.displayName };
    return this.issueSession(user);
  }

  async authenticate(token: string | undefined): Promise<AuthUser | undefined> {
    if (!token) return undefined;
    const tokenHash = this.hashToken(token);
    const current = this.now();
    if (!this.store) {
      const entry = this.tokens.get(tokenHash);
      if (!entry) return undefined;
      if (entry.expiresAt <= current) {
        this.tokens.delete(tokenHash);
        return undefined;
      }
      return entry.user;
    }
    const row = await this.store.call("auth.token.get", "system", { token: tokenHash, now: current }) as
      { userId: string; username: string; displayName: string } | null;
    return row ? { id: row.userId, username: row.username, displayName: row.displayName } : undefined;
  }

  async logout(token: string): Promise<void> {
    if (!token) return;
    const tokenHash = this.hashToken(token);
    if (!this.store) { this.tokens.delete(tokenHash); return; }
    await this.store.call("auth.token.delete", "system", { token: tokenHash });
  }
}
