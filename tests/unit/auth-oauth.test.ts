import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RollbarAuth,
  type ApiAccess,
  type Credentials,
  type OAuthSource,
} from "../../src/auth.js";
import { __resetProjectsCacheForTests } from "../../src/utils/projects-cache.js";

const configuredApiBase = "https://rollbar.example/api/1";
const loginAccess: ApiAccess = {
  token: "jwt",
  tokenType: "oauth",
  apiBase: "https://api.rollbar.com/api/1",
};

const projectTokens: Credentials = {
  projects: [
    { name: "backend", token: "backend-token", apiBase: configuredApiBase },
    { name: "frontend", token: "frontend-token", apiBase: configuredApiBase },
  ],
  apiBase: configuredApiBase,
};

function source(access: () => Promise<ApiAccess | null>): OAuthSource {
  return { access: vi.fn(access) };
}

function projects(...names: string[]) {
  return new Response(
    JSON.stringify({
      err: 0,
      result: names.map((name, index) => ({
        id: index + 1,
        name,
        status: "enabled",
      })),
    }),
  );
}

describe("RollbarAuth with an OAuth login", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    __resetProjectsCacheForTests();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses the login for a project that also has a configured token", async () => {
    fetchMock.mockResolvedValueOnce(projects("backend", "frontend"));
    const auth = new RollbarAuth(projectTokens, {
      oauth: source(async () => loginAccess),
    });

    await expect(auth.resolveAuthContext("backend")).resolves.toEqual({
      ...loginAccess,
      projectId: 1,
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.rollbar.com/api/1/projects");
    expect(init.headers).toEqual({
      Accept: "application/json",
      Authorization: "Bearer jwt",
    });
  });

  it("acts as the user for tools that need a user token", async () => {
    const auth = new RollbarAuth(projectTokens, {
      oauth: source(async () => loginAccess),
    });

    await expect(auth.resolveUserAuthContext("write")).resolves.toEqual(
      loginAccess,
    );
    fetchMock.mockResolvedValueOnce(projects("backend"));
    await expect(
      auth.resolveAuthContext(undefined, { requireUserToken: true }),
    ).resolves.toEqual({ ...loginAccess, projectId: 1 });
  });

  it("says what a user-only tool needs, without setup advice, when hosted", async () => {
    const auth = new RollbarAuth(
      {
        projects: [{ name: "default", token: "proj", apiBase: configuredApiBase }],
        apiBase: configuredApiBase,
      },
      { hosted: true },
    );

    const error = await auth
      .resolveUserAuthContext("read")
      .catch((caught: Error) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      "This operation requires a Rollbar user: an OAuth access token or a user-scoped account token, with read scope. A project token can't act as a user.",
    );
  });

  it("marks a hosted server's access, so errors give no setup advice", async () => {
    const auth = new RollbarAuth(
      { projects: [], userToken: "user-token", apiBase: configuredApiBase },
      { hosted: true },
    );

    await expect(auth.resolveUserAuthContext()).resolves.toEqual({
      token: "user-token",
      tokenType: "user",
      apiBase: configuredApiBase,
      hosted: true,
    });
  });

  it("uses the configured tokens when nobody is logged in", async () => {
    const auth = new RollbarAuth(projectTokens, {
      oauth: source(async () => null),
    });

    await expect(auth.resolveAuthContext("frontend")).resolves.toEqual({
      token: "frontend-token",
      tokenType: "project",
      apiBase: configuredApiBase,
    });
    await expect(auth.resolveUserAuthContext()).rejects.toThrow(
      /requires a user-scoped account token/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails rather than falling back when the login can't be used", async () => {
    const auth = new RollbarAuth(projectTokens, {
      oauth: source(async () => {
        throw new Error("The Rollbar login has ended");
      }),
    });

    await expect(auth.resolveAuthContext("backend")).rejects.toThrow(
      "The Rollbar login has ended",
    );
    await expect(auth.getAccountModeInfo()).rejects.toThrow(
      "The Rollbar login has ended",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports account mode with the login's access", async () => {
    fetchMock.mockResolvedValueOnce(projects("backend"));
    const auth = new RollbarAuth(projectTokens, {
      oauth: source(async () => loginAccess),
    });

    await expect(auth.getAccountModeInfo()).resolves.toEqual({
      active: true,
      access: loginAccess,
      enabledProjectCount: 1,
    });
  });

  it("doesn't count the configured project tokens a login ignores", async () => {
    fetchMock.mockResolvedValueOnce(projects("backend"));
    const auth = new RollbarAuth(projectTokens, {
      oauth: source(async () => loginAccess),
    });

    await expect(auth.reachesSeveralProjects()).resolves.toBe(false);
  });

  it("takes any project in the project param when built while logged in", () => {
    const loggedIn = new RollbarAuth(projectTokens, {
      oauth: source(async () => loginAccess),
      loggedIn: true,
    });
    const loggedOut = new RollbarAuth(projectTokens, {
      oauth: source(async () => null),
      loggedIn: false,
    });

    expect(loggedIn.reachesAnyProject).toBe(true);
    expect(loggedOut.reachesAnyProject).toBe(false);
    // Configured tokens stay available for when the login ends.
    expect(loggedIn.projects).toEqual(projectTokens.projects);
  });

  it("scopes a multi-project query to the login's projects", async () => {
    fetchMock.mockResolvedValueOnce(projects("backend", "frontend"));
    const auth = new RollbarAuth(projectTokens, {
      oauth: source(async () => loginAccess),
    });

    await expect(
      auth.resolveProjectScope(["backend", "frontend"]),
    ).resolves.toEqual({ ...loginAccess, projectIds: [1, 2] });
  });

  it("says a configured project-token name isn't used while logged in", async () => {
    // The account calls the project "acme-web"; the config calls it
    // "frontend".
    fetchMock.mockImplementation(async () => projects("backend", "acme-web"));
    const auth = new RollbarAuth(projectTokens, {
      oauth: source(async () => loginAccess),
    });

    await expect(auth.resolveAuthContext("frontend")).rejects.toThrow(
      `Unknown project "frontend". Available: backend, acme-web. "frontend" is a configured project-token name, which isn't used while logged in to Rollbar: use the project's Rollbar name or id.`,
    );
    await expect(
      auth.resolveProjectScope(["backend", "frontend"]),
    ).rejects.toThrow(/"frontend" is a configured project-token name, which isn't used while logged in to Rollbar/);
    // A name the config doesn't have gets the plain error.
    await expect(auth.resolveAuthContext("mobile")).rejects.toThrow(
      /^Unknown project "mobile"\. Available: backend, acme-web$/,
    );
  });

  it("reads the login once for a user-only tool when nobody is logged in", async () => {
    const oauth = source(async () => null);
    const auth = new RollbarAuth(
      { projects: [], userToken: "user-token", apiBase: configuredApiBase },
      { oauth },
    );
    fetchMock.mockResolvedValueOnce(projects("backend"));

    await expect(
      auth.resolveAuthContext(undefined, { requireUserToken: true }),
    ).resolves.toMatchObject({ token: "user-token", projectId: 1 });
    expect(oauth.access).toHaveBeenCalledTimes(1);
  });
});

describe("RollbarAuth with only a login, once it has ended", () => {
  // What loadLocalCredentials() gives a server started with only a login.
  const nothingConfigured: Credentials = {
    projects: [],
    apiBase: configuredApiBase,
  };
  const ended: OAuthSource = {
    access: async () => null,
    loginCommand: "npx -y @rollbar/mcp-server login",
  };
  const notLoggedIn =
    'Not logged in to Rollbar, and no Rollbar token is configured. Run "npx -y @rollbar/mcp-server login" to log in.';

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("says to log in, whatever the tool asks for", async () => {
    const auth = new RollbarAuth(nothingConfigured, {
      oauth: ended,
      loggedIn: true,
    });

    await expect(auth.resolveAuthContext(undefined)).rejects.toThrow(
      notLoggedIn,
    );
    await expect(auth.resolveAuthContext("web")).rejects.toThrow(notLoggedIn);
    await expect(auth.resolveUserAuthContext()).rejects.toThrow(notLoggedIn);
    await expect(auth.getAccountModeInfo()).rejects.toThrow(notLoggedIn);
    await expect(auth.resolveProjectScope(undefined)).rejects.toThrow(
      notLoggedIn,
    );
    await expect(auth.reachesSeveralProjects()).rejects.toThrow(notLoggedIn);
    expect(fetch).not.toHaveBeenCalled();
  });
});
