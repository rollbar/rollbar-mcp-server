import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { AccessTokenSource } from "../../src/oauth/access-token.js";
import { getOAuthSettings } from "../../src/oauth/settings.js";
import { StoredLogin } from "../../src/oauth/stored-login.js";
import { TokenStore } from "../../src/oauth/token-store.js";
import { jsonResponse, makeTempDir, NOW } from "../unit/oauth/helpers.js";

// A stored login and a configured project token, with real registration,
// auth and HTTP handling. Only the config file and the network are
// substituted.
vi.mock("dotenv", () => ({ default: { config: vi.fn() } }));
const files = vi.hoisted(() => ({ exists: vi.fn(), read: vi.fn() }));
vi.mock("node:fs", () => ({
  existsSync: files.exists,
  readFileSync: files.read,
}));

const settings = getOAuthSettings({});
const configuredApiBase = "https://rollbar.example/api/1";
// The login's tokens go only to the API they're for.
const loginApiBase = "https://api.rollbar.com/api/1";

const stored = {
  version: 1 as const,
  issuer: "https://rollbar.com",
  clientId: "rollbar-mcp",
  accessToken: "access-1",
  accessTokenExpiresAt: NOW + 600_000,
  refreshToken: "refresh-1",
  scope: "openid profile email offline_access read write",
  accountId: 42,
  user: { id: "rollbar-7", username: "alice" },
  createdAt: NOW - 3_600_000,
};

type FetchArgs = [string, RequestInit | undefined];

describe("a stored login over MCP", () => {
  let dir: string;
  let cleanup: () => Promise<void>;
  let store: TokenStore;
  let tokenEndpoint: ReturnType<typeof vi.fn>;
  let api: ReturnType<typeof vi.fn>;
  let client: Client;
  let server: McpServer;

  beforeEach(async () => {
    vi.resetModules();
    for (const name of [
      "ROLLBAR_ACCOUNT_ACCESS_TOKEN",
      "ROLLBAR_USER_ACCESS_TOKEN",
      "ROLLBAR_CONFIG_FILE",
    ])
      vi.stubEnv(name, "");
    vi.stubEnv("ROLLBAR_ACCESS_TOKEN", "project-token");
    vi.stubEnv("ROLLBAR_API_BASE", configuredApiBase);
    files.exists.mockReturnValue(false);
    ({ dir, cleanup } = await makeTempDir());
    store = new TokenStore(
      path.join(dir, "auth", "rollbar-mcp@rollbar.com.json"),
      settings,
    );
    tokenEndpoint = vi.fn();
    api = vi.fn();
    vi.stubGlobal("fetch", api);
  });

  afterEach(async () => {
    await client?.close();
    await server?.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await cleanup();
  });

  async function connect() {
    const { registerAllTools } = await import("../../src/tools/index.js");
    const { loadLocalAuth } = await import("../helpers/local-auth.js");
    const login = new StoredLogin(
      store,
      new AccessTokenSource(settings, store, {
        fetchFn: tokenEndpoint,
        now: () => NOW,
      }),
      settings,
    );
    server = new McpServer({ name: "rollbar-test", version: "1.0.0" });
    registerAllTools(server, (await loadLocalAuth({ login })).auth);
    client = new Client({ name: "login-test", version: "1.0.0" });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
  }

  async function getVersion() {
    const result = await client.callTool({
      name: "get-version",
      arguments: { version: "abc123" },
    });
    const text = result.content.find((entry) => entry.type === "text")?.text;
    return { isError: result.isError, text: text as string };
  }

  function headersOf(call: unknown): Record<string, string> {
    return (call as FetchArgs)[1]?.headers as Record<string, string>;
  }

  const oneProject = () =>
    jsonResponse({
      err: 0,
      result: [{ id: 7, name: "backend", status: "enabled" }],
    });
  const version = () => jsonResponse({ err: 0, result: { version: "abc123" } });

  // Two project tokens, named apart from their Rollbar projects, and
  // nobody logged in when the connection opens.
  function useTwoProjectTokens() {
    vi.stubEnv("ROLLBAR_ACCESS_TOKEN", "");
    vi.stubEnv("ROLLBAR_CONFIG_FILE", "/rollbar-mcp.json");
    files.exists.mockReturnValue(true);
    files.read.mockReturnValue(
      JSON.stringify({
        projects: [
          { name: "frontend", token: "frontend-token" },
          { name: "backend", token: "backend-token" },
        ],
      }),
    );
  }

  it("sends the login's access token as Bearer, never the configured token", async () => {
    await store.write(stored);
    api.mockResolvedValueOnce(oneProject()).mockResolvedValueOnce(version());
    await connect();

    const result = await getVersion();

    expect(result.isError).toBeFalsy();
    expect(api.mock.calls.map(([url]) => url)).toEqual([
      `${loginApiBase}/projects`,
      `${loginApiBase}/versions/abc123?environment=production&project_id=7`,
    ]);
    for (const call of api.mock.calls) {
      expect(headersOf(call).Authorization).toBe("Bearer access-1");
      expect(headersOf(call)).not.toHaveProperty("X-Rollbar-Access-Token");
    }
    expect(tokenEndpoint).not.toHaveBeenCalled();
  });

  it("refreshes a token the API refuses, and sends the request once more", async () => {
    await store.write(stored);
    tokenEndpoint.mockResolvedValueOnce(
      jsonResponse({
        access_token: "access-2",
        token_type: "Bearer",
        expires_in: 900,
        refresh_token: "refresh-2",
      }),
    );
    api
      .mockResolvedValueOnce(oneProject())
      .mockResolvedValueOnce(jsonResponse({ err: 1, message: "expired" }, 401))
      .mockResolvedValueOnce(version());
    await connect();

    const result = await getVersion();

    expect(result.isError).toBeFalsy();
    expect(api.mock.calls.map((call) => headersOf(call).Authorization)).toEqual(
      ["Bearer access-1", "Bearer access-1", "Bearer access-2"],
    );
    expect(tokenEndpoint).toHaveBeenCalledTimes(1);
    await expect(store.read()).resolves.toMatchObject({
      accessToken: "access-2",
      refreshToken: "refresh-2",
    });
  });

  it("reports a login that has ended, then uses the configured token", async () => {
    await store.write({ ...stored, accessTokenExpiresAt: NOW - 1 });
    tokenEndpoint.mockResolvedValueOnce(
      jsonResponse({ error: "invalid_grant" }, 400),
    );
    await connect();

    const ended = await getVersion();

    expect(ended.isError).toBe(true);
    expect(ended.text).toContain(
      'The Rollbar login has ended: it expired or was revoked. Run "npx -y @rollbar/mcp-server login" to log in.',
    );
    expect(api).not.toHaveBeenCalled();
    await expect(store.read()).resolves.toBeNull();

    // The legacy ROLLBAR_ACCESS_TOKEN is probed once to learn its kind.
    api
      .mockResolvedValueOnce(jsonResponse({ err: 1 }, 403))
      .mockResolvedValueOnce(version());
    const next = await getVersion();

    expect(next.isError).toBeFalsy();
    expect(api.mock.calls.map(([url]) => url)).toEqual([
      `${configuredApiBase}/projects`,
      `${configuredApiBase}/versions/abc123?environment=production`,
    ]);
    for (const call of api.mock.calls) {
      expect(headersOf(call)["X-Rollbar-Access-Token"]).toBe("project-token");
      expect(headersOf(call)).not.toHaveProperty("Authorization");
    }
  });

  it("says to log in again once a login with no configured token has ended", async () => {
    vi.stubEnv("ROLLBAR_ACCESS_TOKEN", "");
    await store.write({ ...stored, accessTokenExpiresAt: NOW - 1 });
    tokenEndpoint.mockResolvedValueOnce(
      jsonResponse({ error: "invalid_grant" }, 400),
    );
    await connect();

    const ended = await getVersion();
    const next = await getVersion();

    expect(ended.text).toContain("The Rollbar login has ended");
    expect(next.isError).toBe(true);
    expect(next.text).toContain(
      'Not logged in to Rollbar, and no Rollbar token is configured. Run "npx -y @rollbar/mcp-server login" to log in.',
    );
    expect(api).not.toHaveBeenCalled();
  });

  it("takes a project's Rollbar name once someone logs in while the server runs", async () => {
    useTwoProjectTokens();
    await connect();
    await store.write(stored);
    api
      .mockResolvedValueOnce(
        jsonResponse({
          err: 0,
          result: [{ id: 7, name: "acme-web", status: "enabled" }],
        }),
      )
      .mockResolvedValueOnce(version());

    const result = await client.callTool({
      name: "get-version",
      arguments: { version: "abc123", project: "acme-web" },
    });

    expect(result.isError).toBeFalsy();
    expect(api.mock.calls.map(([url]) => url)).toEqual([
      `${loginApiBase}/projects`,
      `${loginApiBase}/versions/abc123?environment=production&project_id=7`,
    ]);
    for (const call of api.mock.calls) {
      expect(headersOf(call).Authorization).toBe("Bearer access-1");
    }
  });

  it("takes a list of Rollbar projects for get-metrics once someone logs in while the server runs", async () => {
    useTwoProjectTokens();
    await connect();
    const getMetrics = async () => {
      const result = await client.callTool({
        name: "get-metrics",
        arguments: { table: "occurrences", project: ["acme-web", "acme-api"] },
      });
      const text = result.content.find((entry) => entry.type === "text")?.text;
      return { isError: result.isError, text: text as string };
    };

    // Project tokens can't query several projects at once.
    const refused = await getMetrics();

    expect(refused.isError).toBe(true);
    expect(refused.text).toContain(
      'A project token only reaches its own project. Or run "npx -y @rollbar/mcp-server login" to log in.',
    );
    expect(api).not.toHaveBeenCalled();

    await store.write(stored);
    api
      .mockResolvedValueOnce(
        jsonResponse({
          err: 0,
          result: [
            { id: 7, name: "acme-web", status: "enabled" },
            { id: 8, name: "acme-api", status: "enabled" },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          err: 0,
          result: { timepoints: [{ timestamp: 0, metrics_rows: [] }] },
        }),
      );
    const result = await getMetrics();

    expect(result.isError).toBeFalsy();
    expect(api.mock.calls.map(([url]) => url)).toEqual([
      `${loginApiBase}/projects`,
      `${loginApiBase}/metrics/occurrences`,
    ]);
    const metricsBody = JSON.parse(
      (api.mock.calls[1] as FetchArgs)[1]?.body as string,
    );
    expect(metricsBody.filters).toEqual([
      { field: "project_id", operator: "eq", values: [7, 8] },
    ]);
    for (const call of api.mock.calls) {
      expect(headersOf(call).Authorization).toBe("Bearer access-1");
    }
  });

  it("queries every project with get-metrics when none is named, once someone logs in while the server runs", async () => {
    useTwoProjectTokens();
    await connect();
    const getMetrics = async () => {
      const result = await client.callTool({
        name: "get-metrics",
        arguments: { table: "occurrences" },
      });
      const text = result.content.find((entry) => entry.type === "text")?.text;
      return { isError: result.isError, text: text as string };
    };

    // Each project token reaches only its own project.
    const refused = await getMetrics();

    expect(refused.isError).toBe(true);
    expect(refused.text).toContain(
      "Multiple projects configured. Specify a project name. Available: frontend, backend",
    );
    expect(api).not.toHaveBeenCalled();

    await store.write(stored);
    api
      .mockResolvedValueOnce(
        jsonResponse({
          err: 0,
          result: [
            { id: 7, name: "acme-web", status: "enabled" },
            { id: 8, name: "acme-api", status: "enabled" },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          err: 0,
          result: { timepoints: [{ timestamp: 0, metrics_rows: [] }] },
        }),
      );
    const result = await getMetrics();

    expect(result.isError).toBeFalsy();
    expect(api.mock.calls.map(([url]) => url)).toEqual([
      `${loginApiBase}/projects`,
      `${loginApiBase}/metrics/occurrences`,
    ]);
    const metricsBody = JSON.parse(
      (api.mock.calls[1] as FetchArgs)[1]?.body as string,
    );
    expect(metricsBody.filters ?? []).not.toContainEqual(
      expect.objectContaining({ field: "project_id" }),
    );
    for (const call of api.mock.calls) {
      expect(headersOf(call).Authorization).toBe("Bearer access-1");
    }
  });

  it("uses the configured token when nobody is logged in", async () => {
    api
      .mockResolvedValueOnce(jsonResponse({ err: 1 }, 403))
      .mockResolvedValueOnce(version());
    await connect();

    const result = await getVersion();

    expect(result.isError).toBeFalsy();
    expect(headersOf(api.mock.calls[1])).toEqual(
      expect.objectContaining({ "X-Rollbar-Access-Token": "project-token" }),
    );
    expect(headersOf(api.mock.calls[1])).not.toHaveProperty("Authorization");
  });
});
