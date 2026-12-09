// Builds the stdio server's RollbarAuth from the environment and config file
// the test has set up. Import it after vi.resetModules() so the config is
// read fresh.

import type { LocalLogin } from "../../src/local-auth.js";

const noLogin: LocalLogin = {
  exists: async () => false,
  access: async () => null,
};

export async function loadLocalAuth(options: { login?: LocalLogin } = {}) {
  const { loadLocalCredentials, createLocalAuth } = await import(
    "../../src/local-auth.js"
  );
  // Never the developer's own stored login.
  const login = options.login ?? noLogin;
  // loadLocalCredentials() exits on a missing or invalid config. Tests mock
  // process.exit, so it then returns undefined.
  const local = (await loadLocalCredentials(login)) ?? {
    credentials: { projects: [], apiBase: "https://api.rollbar.com/api/1" },
    login,
  };
  const auth = await createLocalAuth(local);
  return {
    auth,
    PROJECTS: auth.projects,
    HAS_ACCOUNT_TOKEN: auth.hasAccountToken,
    resolveProject: auth.resolveProject.bind(auth),
    resolveAuthContext: auth.resolveAuthContext.bind(auth),
    resolveUserAuthContext: auth.resolveUserAuthContext.bind(auth),
    resolveProjectScope: auth.resolveProjectScope.bind(auth),
    getAccountModeInfo: auth.getAccountModeInfo.bind(auth),
  };
}
