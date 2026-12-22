import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { LocalAuthService } from "./auth.js";
import { MetadataStore } from "./metadata.js";

describe("LocalAuthService", () => {
  it("enforces single-user registration in in-memory mode", async () => {
    const auth = new LocalAuthService();
    const first = await auth.register("admin", "password-1");
    expect(first.username).toBe("admin");
    expect(await auth.userCount()).toBe(1);
    await expect(auth.register("second", "password-2")).rejects.toThrow("AUTH_REGISTRATION_CLOSED");
    expect(await auth.userCount()).toBe(1);
  });

  it("enforces token expiration in in-memory mode", async () => {
    let clock = 1_000_000;
    const auth = new LocalAuthService(undefined, { sessionTtlMs: 5_000, now: () => clock });
    await auth.register("admin", "password-1");
    const session = await auth.login("admin", "password-1");
    expect(session.expiresAt).toBe(1_005_000);
    expect(await auth.authenticate(session.token)).toMatchObject({ username: "admin" });

    clock = 1_005_000;
    expect(await auth.authenticate(session.token)).toBeUndefined();
  });

  it("allows only one concurrent registration against SQLite and rejects others with AUTH_REGISTRATION_CLOSED", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "auth-atomic-"));
    const dbPath = path.join(dir, "metadata", "app.db");
    const store = new MetadataStore(dbPath);
    try {
      const auth = new LocalAuthService(store);
      const results = await Promise.allSettled(
        [1, 2, 3, 4].map((i) => auth.register(`audit-user-${i}`, `audit-password-${i}`)),
      );
      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(3);
      for (const failure of rejected) {
        expect(failure.reason).toBeInstanceOf(Error);
        expect((failure.reason as Error).message).toBe("AUTH_REGISTRATION_CLOSED");
      }
      expect(await auth.userCount()).toBe(1);
    } finally {
      await store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("stores SHA-256 token hashes with expires_at in SQLite, rejects expired tokens, and purges expired rows on login", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "auth-tokens-"));
    const dbPath = path.join(dir, "metadata", "app.db");
    const store = new MetadataStore(dbPath);
    try {
      const auth = new LocalAuthService(store, { sessionTtlMs: 60_000 });
      await auth.register("alice", "secret-password");
      const first = await auth.login("alice", "secret-password");
      expect(first.expiresAt).toBeGreaterThan(Date.now());

      const expectedHash = createHash("sha256").update(first.token).digest("hex");
      const db = new DatabaseSync(dbPath);
      try {
        const columns = db.prepare("PRAGMA table_info(auth_tokens)").all() as { name: string }[];
        expect(columns.some((c) => c.name === "expires_at")).toBe(true);

        const rows = db.prepare("SELECT token, expires_at FROM auth_tokens").all() as { token: string; expires_at: number }[];
        expect(rows).toHaveLength(1);
        expect(rows[0]!.token).toBe(expectedHash);
        expect(rows[0]!.token).not.toBe(first.token);
        expect(rows[0]!.expires_at).toBe(first.expiresAt);

        // Expire the stored token directly in SQLite.
        db.prepare("UPDATE auth_tokens SET expires_at = ? WHERE token = ?").run(Date.now() - 1_000, expectedHash);
      } finally {
        db.close();
      }

      // Expired token fails authentication and is removed.
      expect(await auth.authenticate(first.token)).toBeUndefined();

      // Insert another expired row directly and verify login purges expired tokens.
      const db2 = new DatabaseSync(dbPath);
      try {
        db2.prepare("INSERT INTO auth_tokens (token, user_id, username, display_name, created_at, expires_at) VALUES (?,?,?,?,?,?)")
          .run("stale-expired-hash", "u1", "alice", "alice", Date.now() - 10_000, Date.now() - 5_000);
      } finally {
        db2.close();
      }

      const second = await auth.login("alice", "secret-password");
      expect(await auth.authenticate(second.token)).toMatchObject({ username: "alice" });

      const db3 = new DatabaseSync(dbPath);
      try {
        const remaining = db3.prepare("SELECT token FROM auth_tokens").all() as { token: string }[];
        expect(remaining.map((r) => r.token)).toEqual([createHash("sha256").update(second.token).digest("hex")]);
      } finally {
        db3.close();
      }
    } finally {
      await store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("migrates legacy auth_tokens tables without expires_at and drops unhashed legacy rows on startup", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "auth-migrate-"));
    const dbPath = path.join(dir, "metadata", "app.db");
    await mkdir(path.dirname(dbPath), { recursive: true });
    const legacyDb = new DatabaseSync(dbPath);
    legacyDb.exec(`
      CREATE TABLE auth_tokens (
        token TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        username TEXT NOT NULL,
        display_name TEXT NOT NULL,
        created_at REAL NOT NULL
      );
      INSERT INTO auth_tokens (token, user_id, username, display_name, created_at)
      VALUES ('legacy-raw-token', 'user-1', 'alice', 'alice', 1700000000000);
    `);
    legacyDb.close();

    const store = new MetadataStore(dbPath);
    try {
      const auth = new LocalAuthService(store);
      expect(await auth.authenticate("legacy-raw-token")).toBeUndefined();

      const migratedDb = new DatabaseSync(dbPath);
      try {
        const columns = migratedDb.prepare("PRAGMA table_info(auth_tokens)").all() as { name: string }[];
        expect(columns.some((c) => c.name === "expires_at")).toBe(true);
        const count = (migratedDb.prepare("SELECT COUNT(*) AS c FROM auth_tokens").get() as { c: number }).c;
        expect(count).toBe(0);
      } finally {
        migratedDb.close();
      }
    } finally {
      await store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
