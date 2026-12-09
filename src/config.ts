// Reads the local server's tokens from a config file or the environment. Only
// the stdio server calls loadConfig(); importing this module reads nothing.

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { homedir } from "node:os";
import packageJson from "../package.json" with { type: "json" };
import { z } from "zod";
import type { Credentials, ProjectConfig } from "./auth.js";

const DEFAULT_ROLLBAR_API_BASE = "https://api.rollbar.com/api/1";

const HttpUrlSchema = z
  .string()
  .url()
  .refine((value) => {
    try {
      const parsedUrl = new URL(value);
      return ["https:", "http:"].includes(parsedUrl.protocol);
    } catch {
      return false;
    }
  }, "Must be a valid HTTP(S) URL");

const ProjectConfigSchema = z
  .object({
    name: z.string().min(1),
    token: z.string().min(1),
  })
  .passthrough();

const RollbarMcpConfigSchema = z
  .object({
    projects: z.array(ProjectConfigSchema).min(1),
    apiBase: HttpUrlSchema.optional(),
    accountToken: z.string().min(1).optional(),
    userToken: z.string().min(1).optional(),
  })
  .passthrough()
  .refine((value) => !("token" in value), {
    message: 'Top-level "token" is not allowed when "projects" is present.',
  });

// Single project shorthand (no name, no projects array)
const RollbarMcpConfigShorthandSchema = z
  .object({
    token: z.string().min(1),
    apiBase: HttpUrlSchema.optional(),
    accountToken: z.string().min(1).optional(),
    userToken: z.string().min(1).optional(),
  })
  .passthrough()
  .refine((value) => !("projects" in value), {
    message: '"projects" is not allowed in single-project shorthand config.',
  });

// Account/user tokens can discover their projects without project-token entries.
const RollbarMcpConfigAccountOrUserSchema = z
  .object({
    accountToken: z.string().min(1).optional(),
    userToken: z.string().min(1).optional(),
    apiBase: HttpUrlSchema.optional(),
  })
  .passthrough()
  .refine((value) => Boolean(value.accountToken || value.userToken))
  .refine((value) => !("projects" in value) && !("token" in value), {
    message:
      '"projects"/"token" are not allowed in an account-token-only config.',
  });

function resolveApiBaseFromEnv(): string | null {
  const envValue = process.env.ROLLBAR_API_BASE?.trim();
  if (!envValue || envValue.length === 0) {
    return DEFAULT_ROLLBAR_API_BASE;
  }
  const sanitizedValue = envValue.replace(/\/+$/, "");
  if (sanitizedValue.length === 0) {
    return null;
  }
  try {
    const parsedUrl = new URL(sanitizedValue);
    if (!["https:", "http:"].includes(parsedUrl.protocol)) {
      return null;
    }
    return sanitizedValue;
  } catch {
    return null;
  }
}

function normalizeApiBase(value: string | undefined): string {
  if (!value || value.length === 0) {
    return DEFAULT_ROLLBAR_API_BASE;
  }
  return value.replace(/\/+$/, "");
}

interface LoadedFileConfig {
  projects: ProjectConfig[];
  accountToken?: string;
  userToken?: string;
  apiBase: string;
}

function loadProjectsFromFile(filePath: string): LoadedFileConfig | null {
  if (!existsSync(filePath)) {
    return null;
  }

  let json: unknown;

  try {
    const raw = readFileSync(filePath, "utf-8");
    json = JSON.parse(raw) as unknown;
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown JSON parse error";
    throw new Error(`Invalid Rollbar config file "${filePath}": ${message}`);
  }

  const multi = RollbarMcpConfigSchema.safeParse(json);
  if (multi.success) {
    const sharedApiBase = normalizeApiBase(multi.data.apiBase);
    return {
      projects: multi.data.projects.map((p) => ({
        name: p.name,
        token: p.token,
        apiBase: sharedApiBase,
      })),
      accountToken: multi.data.accountToken,
      userToken: multi.data.userToken,
      apiBase: sharedApiBase,
    };
  }

  const shorthand = RollbarMcpConfigShorthandSchema.safeParse(json);
  if (shorthand.success) {
    const apiBase = normalizeApiBase(shorthand.data.apiBase);
    return {
      projects: [
        {
          name: "default",
          token: shorthand.data.token,
          apiBase,
        },
      ],
      accountToken: shorthand.data.accountToken,
      userToken: shorthand.data.userToken,
      apiBase,
    };
  }

  const accountOrUser = RollbarMcpConfigAccountOrUserSchema.safeParse(json);
  if (accountOrUser.success) {
    return {
      projects: [],
      accountToken: accountOrUser.data.accountToken,
      userToken: accountOrUser.data.userToken,
      apiBase: normalizeApiBase(accountOrUser.data.apiBase),
    };
  }

  throw new Error(
    `Invalid Rollbar config file "${filePath}": expected { "userToken": "..." }, { "accountToken": "..." }, a single-project config like { "token": "..." }, or a multi-project config like { "projects": [...] }.`,
  );
}

function exitWithError(message: string): never {
  console.error(message);
  process.exit(1);
  return undefined as never;
}

function resolveAccountCredentials(
  config: { accountToken?: string; userToken?: string } = {},
): { accountToken?: string; userToken?: string } {
  const accountToken =
    config.accountToken ??
    (process.env.ROLLBAR_ACCOUNT_ACCESS_TOKEN?.trim() || undefined);
  const userToken =
    config.userToken ??
    (process.env.ROLLBAR_USER_ACCESS_TOKEN?.trim() || undefined);
  if (accountToken && userToken) {
    throw new Error(
      "Configure exactly one of accountToken / ROLLBAR_ACCOUNT_ACCESS_TOKEN or userToken / ROLLBAR_USER_ACCESS_TOKEN, not both.",
    );
  }
  return { accountToken, userToken };
}

/**
 * The configured tokens, from the first of: ROLLBAR_CONFIG_FILE,
 * .rollbar-mcp.json in the working directory, ~/.rollbar-mcp.json, and the
 * ROLLBAR_*_TOKEN environment variables. Exits the process when there's
 * none, or the config is invalid.
 */
export function loadConfig(): Credentials {
  // 1. ROLLBAR_CONFIG_FILE env var
  const configFileEnv = process.env.ROLLBAR_CONFIG_FILE?.trim();
  if (configFileEnv) {
    const resolved = path.isAbsolute(configFileEnv)
      ? configFileEnv
      : path.resolve(process.cwd(), configFileEnv);
    try {
      const loaded = loadProjectsFromFile(resolved);
      if (loaded) {
        return {
          projects: loaded.projects,
          ...resolveAccountCredentials(loaded),
          apiBase: loaded.apiBase,
        };
      }
    } catch (error) {
      return exitWithError(
        error instanceof Error ? error.message : "Invalid Rollbar config file",
      );
    }
    return exitWithError(
      `Error: ROLLBAR_CONFIG_FILE="${configFileEnv}" was not found.`,
    );
  }

  // 2. .rollbar-mcp.json in process.cwd()
  const cwdPath = path.join(process.cwd(), ".rollbar-mcp.json");
  try {
    const fromCwd = loadProjectsFromFile(cwdPath);
    if (fromCwd) {
      return {
        projects: fromCwd.projects,
        ...resolveAccountCredentials(fromCwd),
        apiBase: fromCwd.apiBase,
      };
    }
  } catch (error) {
    return exitWithError(
      error instanceof Error ? error.message : "Invalid Rollbar config file",
    );
  }

  // 3. ~/.rollbar-mcp.json
  const homePath = path.join(homedir(), ".rollbar-mcp.json");
  try {
    const fromHome = loadProjectsFromFile(homePath);
    if (fromHome) {
      return {
        projects: fromHome.projects,
        ...resolveAccountCredentials(fromHome),
        apiBase: fromHome.apiBase,
      };
    }
  } catch (error) {
    return exitWithError(
      error instanceof Error ? error.message : "Invalid Rollbar config file",
    );
  }

  // 4. Project, account, or user token environment variables.
  const token = process.env.ROLLBAR_ACCESS_TOKEN?.trim();
  let credentials: ReturnType<typeof resolveAccountCredentials>;
  try {
    credentials = resolveAccountCredentials();
  } catch (error) {
    return exitWithError((error as Error).message);
  }

  if (token || credentials.accountToken || credentials.userToken) {
    const apiBase = resolveApiBaseFromEnv();
    if (apiBase === null) {
      return exitWithError(
        "Error: ROLLBAR_API_BASE must be a valid HTTP(S) URL when using ROLLBAR_ACCESS_TOKEN.",
      );
    }

    // If only an account token is present (no project token), synthesize an
    // empty project list — resolveProject()'s account-mode path takes over.
    const projects: ProjectConfig[] =
      token && token.length > 0
        ? [
            {
              name: "default",
              token,
              apiBase,
            },
          ]
        : [];

    return {
      projects,
      ...credentials,
      apiBase,
      isLegacyEnvToken: token !== undefined && token.length > 0,
    };
  }

  return exitWithError(
    "Error: No Rollbar configuration found. Set ROLLBAR_USER_ACCESS_TOKEN, ROLLBAR_ACCESS_TOKEN or ROLLBAR_ACCOUNT_ACCESS_TOKEN, or create .rollbar-mcp.json (in cwd or home), or set ROLLBAR_CONFIG_FILE.",
  );
}

export function getUserAgent(toolName: string): string {
  return `rollbar-mcp-server/${packageJson.version} (tool: ${toolName})`;
}
