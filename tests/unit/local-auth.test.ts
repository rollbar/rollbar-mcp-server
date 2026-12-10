import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalLogin } from "../../src/local-auth.js";

vi.mock("dotenv", () => ({ default: { config: vi.fn() } }));
// No config file anywhere.
vi.mock("node:fs", () => ({
  existsSync: () => false,
  readFileSync: vi.fn(),
}));

function fakeLogin(exists: () => Promise<boolean>): LocalLogin {
  return { exists, access: async () => null };
}

describe("loadLocalCredentials", () => {
  beforeEach(() => {
    vi.resetModules();
    for (const name of [
      "ROLLBAR_ACCESS_TOKEN",
      "ROLLBAR_ACCOUNT_ACCESS_TOKEN",
      "ROLLBAR_USER_ACCESS_TOKEN",
      "ROLLBAR_CONFIG_FILE",
      "ROLLBAR_API_BASE",
      "ROLLBAR_OAUTH_ISSUER",
    ])
      vi.stubEnv(name, "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("exits when there's no configured token and nobody is logged in", async () => {
    const { loadLocalCredentials } = await import("../../src/local-auth.js");

    await loadLocalCredentials(fakeLogin(async () => false));

    expect(console.error).toHaveBeenCalledWith(
      'Error: No Rollbar configuration found. Run "npx -y @rollbar/mcp-server login" to log in, or set ROLLBAR_USER_ACCESS_TOKEN, ROLLBAR_ACCESS_TOKEN or ROLLBAR_ACCOUNT_ACCESS_TOKEN, or create .rollbar-mcp.json (in cwd or home), or set ROLLBAR_CONFIG_FILE.',
    );
    expect(process.exit).toHaveBeenCalledWith(1);
  });

  it("starts with only a login", async () => {
    const { createLocalAuth, loadLocalCredentials } = await import(
      "../../src/local-auth.js"
    );
    const login = fakeLogin(async () => true);

    const local = await loadLocalCredentials(login);
    const auth = await createLocalAuth(local);

    expect(process.exit).not.toHaveBeenCalled();
    expect(local.credentials.projects).toEqual([]);
    expect(auth.reachesAnyProject).toBe(true);
  });

  it("starts when the login file can't be read, so tool calls can say why", async () => {
    const { createLocalAuth, loadLocalCredentials } = await import(
      "../../src/local-auth.js"
    );
    const login = fakeLogin(async () => {
      throw new Error("not valid JSON");
    });

    const auth = await createLocalAuth(await loadLocalCredentials(login));

    expect(process.exit).not.toHaveBeenCalled();
    expect(auth.reachesAnyProject).toBe(true);
  });

  it("starts with only a configured token, and notes there's no login", async () => {
    vi.stubEnv("ROLLBAR_ACCESS_TOKEN", "project-token");
    const { createLocalAuth, loadLocalCredentials } = await import(
      "../../src/local-auth.js"
    );

    const auth = await createLocalAuth(
      await loadLocalCredentials(fakeLogin(async () => false)),
    );

    expect(process.exit).not.toHaveBeenCalled();
    expect(auth.projects).toHaveLength(1);
    expect(auth.reachesAnyProject).toBe(false);
  });

  it("exits on an invalid ROLLBAR_OAUTH_ISSUER", async () => {
    vi.stubEnv("ROLLBAR_ACCESS_TOKEN", "project-token");
    vi.stubEnv("ROLLBAR_OAUTH_ISSUER", "ftp://rollbar.com");
    const { loadLocalCredentials } = await import("../../src/local-auth.js");

    await loadLocalCredentials();

    expect(console.error).toHaveBeenCalledWith(
      'ROLLBAR_OAUTH_ISSUER must be an http(s) URL, got "ftp://rollbar.com".',
    );
    expect(process.exit).toHaveBeenCalledWith(1);
  });
});
