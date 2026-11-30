import { chmod, mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getConfigDir,
  getTokenFilePath,
  TokenStore,
  type StoredLogin,
} from "../../../src/oauth/token-store.js";
import { makeTempDir, NOW } from "./helpers.js";

const posixOnly = process.platform === "win32" ? it.skip : it;
const isRoot = process.getuid?.() === 0;

const login: StoredLogin = {
  version: 1,
  issuer: "https://rollbar.com",
  clientId: "rollbar-mcp",
  accessToken: "access-1",
  accessTokenExpiresAt: NOW + 900_000,
  refreshToken: "refresh-1",
  scope: "openid read write",
  accountId: 42,
  user: { id: "rollbar-7", username: "alice", email: "alice@example.com" },
  createdAt: NOW,
};

describe("token file location", () => {
  it("uses ROLLBAR_CONFIG_DIR when set, and ~/.rollbar otherwise", () => {
    expect(getConfigDir({ ROLLBAR_CONFIG_DIR: "/tmp/rb" })).toBe("/tmp/rb");
    expect(getConfigDir({})).toBe(path.join(homedir(), ".rollbar"));
  });

  it("names the file after the client and the authorization server", () => {
    const env = { ROLLBAR_CONFIG_DIR: "/cfg" };
    expect(
      getTokenFilePath(
        { clientId: "rollbar-mcp", issuer: "https://rollbar.com" },
        env,
      ),
    ).toBe(path.join("/cfg", "auth", "rollbar-mcp@rollbar.com.json"));
    expect(
      getTokenFilePath(
        { clientId: "rollbar-mcp", issuer: "http://localhost:8080" },
        env,
      ),
    ).toBe(path.join("/cfg", "auth", "rollbar-mcp@localhost_8080.json"));
  });

  it("tells issuers on the same host apart by their path", () => {
    expect(
      getTokenFilePath(
        { clientId: "rollbar-mcp", issuer: "https://example.com/tenant-a" },
        { ROLLBAR_CONFIG_DIR: "/cfg" },
      ),
    ).toBe(path.join("/cfg", "auth", "rollbar-mcp@example.com_tenant-a.json"));
  });
});

describe("TokenStore", () => {
  let dir: string;
  let cleanup: () => Promise<void>;
  let store: TokenStore;

  beforeEach(async () => {
    ({ dir, cleanup } = await makeTempDir());
    store = new TokenStore(
      path.join(dir, "config", "auth", "rollbar-mcp@rollbar.com.json"),
      { issuer: "https://rollbar.com", clientId: "rollbar-mcp" },
    );
  });

  afterEach(async () => {
    await cleanup();
  });

  it("returns null when nothing is stored", async () => {
    await expect(store.read()).resolves.toBeNull();
  });

  it("reads back what it wrote, leaving no temp files", async () => {
    await store.write(login);
    await expect(store.read()).resolves.toEqual(login);
    expect(await readdir(path.dirname(store.filePath))).toEqual([
      "rollbar-mcp@rollbar.com.json",
    ]);
  });

  it("replaces an earlier login", async () => {
    await store.write(login);
    await store.write({ ...login, accessToken: "access-2" });
    expect((await store.read())?.accessToken).toBe("access-2");
  });

  posixOnly(
    "creates the directories 0700 and the file 0600",
    async () => {
      await store.write(login);
      const mode = async (p: string) => (await stat(p)).mode & 0o777;
      expect(await mode(store.filePath)).toBe(0o600);
      expect(await mode(path.dirname(store.filePath))).toBe(0o700);
      expect(await mode(path.join(dir, "config"))).toBe(0o700);
    },
  );

  posixOnly(
    "leaves an existing config directory's permissions alone",
    async () => {
      await mkdir(path.join(dir, "config"), { mode: 0o755 });
      await chmod(path.join(dir, "config"), 0o755);
      await store.write(login);
      expect((await stat(path.join(dir, "config"))).mode & 0o777).toBe(0o755);
    },
  );

  posixOnly(
    "replaces a file with looser permissions with a 0600 one",
    async () => {
      await mkdir(path.dirname(store.filePath), { recursive: true });
      await writeFile(store.filePath, "{}", { mode: 0o644 });
      await store.write(login);
      expect((await stat(store.filePath)).mode & 0o777).toBe(0o600);
    },
  );

  it("refuses a file that isn't JSON", async () => {
    await mkdir(path.dirname(store.filePath), { recursive: true });
    await writeFile(store.filePath, "not json");
    await expect(store.read()).rejects.toThrow(/is not valid JSON/);
  });

  it("refuses a file in another format", async () => {
    await mkdir(path.dirname(store.filePath), { recursive: true });
    await writeFile(store.filePath, JSON.stringify({ version: 2 }));
    await expect(store.read()).rejects.toThrow(/not in the expected format/);
  });

  it.each([
    ["issuer", { issuer: "https://rollbar.example" }],
    ["client", { clientId: "rollbar-cli" }],
  ])("refuses a login of another %s", async (_, other) => {
    await store.write({ ...login, ...other });
    await expect(store.read()).rejects.toThrow(
      /is for rollbar-(mcp|cli) at https:\/\/rollbar\.(com|example), not rollbar-mcp at https:\/\/rollbar\.com\./,
    );
  });

  it("deletes the login, and reports whether there was one", async () => {
    await store.write(login);
    await expect(store.delete()).resolves.toBe(true);
    await expect(store.read()).resolves.toBeNull();
    await expect(store.delete()).resolves.toBe(false);
  });

  it("checks that it can write without leaving anything behind", async () => {
    await store.assertWritable();
    expect(await readdir(path.dirname(store.filePath))).toEqual([]);
  });

  (process.platform === "win32" || isRoot ? it.skip : it)(
    "fails the write check when the directory is read-only",
    async () => {
      const authDir = path.dirname(store.filePath);
      await mkdir(authDir, { recursive: true });
      await chmod(authDir, 0o500);
      try {
        await expect(store.assertWritable()).rejects.toThrow(/EACCES/);
      } finally {
        await chmod(authDir, 0o700);
      }
    },
  );
});
