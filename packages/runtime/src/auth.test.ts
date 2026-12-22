import { randomBytes, scryptSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { LocalAuthService, type LocalAuthStore } from "./auth.js";

function createMemoryAuthStore(): {
  store: LocalAuthStore;
  users: Map<string, { userId: string; displayName: string; salt: string; hash: string }>;
  tokens: Map<string, { userId: string; username: string; displayName: string }>;
} {
  const users = new Map<string, { userId: string; displayName: string; salt: string; hash: string }>();
  const tokens = new Map<string, { userId: string; username: string; displayName: string }>();
  const store: LocalAuthStore = {
    async call(op, _userId, values = {}) {
      if (op === "auth.userCount") return { count: users.size };
      if (op === "auth.register") {
        const username = String(values.username);
        if (users.has(username)) return { ok: false, reason: "AUTH_REGISTRATION_FAILED" };
        users.set(username, {
          userId: String(values.userId),
          displayName: String(values.displayName),
          salt: String(values.salt),
          hash: String(values.hash),
        });
        return { ok: true };
      }
      if (op === "auth.verify") return users.get(String(values.username)) ?? null;
      if (op === "auth.token.set") {
        tokens.set(String(values.token), {
          userId: String(values.userId),
          username: String(values.username),
          displayName: String(values.displayName),
        });
        return { ok: true };
      }
      if (op === "auth.token.get") return tokens.get(String(values.token)) ?? null;
      if (op === "auth.token.delete") {
        tokens.delete(String(values.token));
        return { ok: true };
      }
      throw new Error(`Unexpected op: ${op}`);
    },
  };
  return { store, users, tokens };
}

describe("LocalAuthService", () => {
  it("verifies existing scryptSync-generated hashes without migration", async () => {
    const { store, users } = createMemoryAuthStore();
    const salt = randomBytes(16);
    const legacyHash = scryptSync("legacy-password", salt, 32);
    users.set("legacy", {
      userId: "user-legacy",
      displayName: "Legacy Admin",
      salt: salt.toString("hex"),
      hash: legacyHash.toString("hex"),
    });

    const auth = new LocalAuthService(store);
    const session = await auth.login("legacy", "legacy-password");
    expect(session.user).toEqual({ id: "user-legacy", username: "legacy", displayName: "Legacy Admin" });
    expect(await auth.authenticate(session.token)).toEqual(session.user);
    await expect(auth.login("legacy", "wrong-password")).rejects.toThrow("AUTH_INVALID_CREDENTIALS");
  });

  it("registers and issues a session token in one hash (in-memory and store-backed)", async () => {
    for (const backed of [false, true]) {
      const backing = backed ? createMemoryAuthStore() : undefined;
      const auth = new LocalAuthService(backing?.store);
      const hashSpy = vi.spyOn(auth as unknown as { hash: (password: string, salt: Buffer) => Promise<Buffer> }, "hash");

      const session = await auth.registerAndLogin("alice", "s3cr3t", "Alice");
      expect(hashSpy).toHaveBeenCalledTimes(1);
      expect(session.user.username).toBe("alice");
      expect(session.user.displayName).toBe("Alice");
      expect(session.token).toMatch(/^[0-9a-f]{64}$/);
      expect(await auth.authenticate(session.token)).toEqual(session.user);

      // Subsequent login verifies against the stored hash.
      const loggedIn = await auth.login("alice", "s3cr3t");
      expect(loggedIn.user).toEqual(session.user);
      expect(hashSpy).toHaveBeenCalledTimes(2);

      // Store-backed registration closes after the first admin without hashing or issuing tokens.
      if (backed) {
        const tokenCountBefore = backing!.tokens.size;
        await expect(auth.registerAndLogin("bob", "other")).rejects.toThrow("AUTH_REGISTRATION_CLOSED");
        expect(hashSpy).toHaveBeenCalledTimes(2);
        expect(backing!.tokens.size).toBe(tokenCountBefore);
      }
    }
  });

  it("allows the event loop to advance before concurrent logins complete", async () => {
    const auth = new LocalAuthService();
    await auth.register("alice", "concurrent-password");

    const concurrency = 20;
    let completed = 0;
    let timerTicksWhileInFlight = 0;
    let immediateFiredWhileInFlight = false;

    const loginPromises = Array.from({ length: concurrency }, () =>
      auth.login("alice", "concurrent-password").then((session) => {
        completed += 1;
        return session;
      }),
    );

    const immediate = setImmediate(() => {
      if (completed < concurrency) immediateFiredWhileInFlight = true;
    });
    const timer = setInterval(() => {
      if (completed < concurrency) timerTicksWhileInFlight += 1;
    }, 10);

    try {
      const sessions = await Promise.all(loginPromises);
      expect(sessions).toHaveLength(concurrency);
      expect(immediateFiredWhileInFlight).toBe(true);
      expect(timerTicksWhileInFlight).toBeGreaterThan(0);
    } finally {
      clearImmediate(immediate);
      clearInterval(timer);
    }
  });
});
