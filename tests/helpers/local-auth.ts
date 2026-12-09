// Builds the stdio server's RollbarAuth from the environment and config file
// the test has set up. Import it after vi.resetModules() so the config is
// read fresh.

import type { Credentials } from "../../src/auth.js";

export async function loadLocalAuth() {
  const { loadConfig } = await import("../../src/config.js");
  const { RollbarAuth } = await import("../../src/auth.js");
  // loadConfig() exits on a missing or invalid config. Tests mock
  // process.exit, so it then returns undefined.
  const credentials: Credentials = loadConfig() ?? {
    projects: [],
    apiBase: "https://api.rollbar.com/api/1",
  };
  const auth = new RollbarAuth(credentials);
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
