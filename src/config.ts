// Reads the local server's tokens from a config file or the environment. Only
// the stdio server calls loadConfig(); importing this module reads nothing.

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { homedir } from "node:os";
import packageJson from "../package.json" with { type: "json" };
import { z } from "zod";
import type { Credentials, ProjectConfig } from "./auth.js";

export const DEFAULT_ROLLBAR_API_BASE = "https://api.rollbar.com/api/1";

function isValidApiBase(
  value: string,
  source: "file" | "environment",
): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash) return false;

    const isLoopback = ["localhost", "127.0.0.1", "[::1]"].includes(
      url.hostname,
    );
    if (
      url.protocol !== "https:" &&
      !(url.protocol === "http:" && isLoopback)
    ) {
      return false;
    }

    if (source === "file") {
      return (
        isLoopback ||
        url.hostname.endsWith(".rollbar.com") ||
        url.hostname === "api-staging.rollbardev.com" ||
        /^dev\d{2}-moxapi\.rollbar\.dev$/.test(url.hostname)
      );
    }

    return true;
  } catch {
    return false;
  }
}

const FileApiBaseSchema = z
  .string()
  .refine(
    (value) => isValidApiBase(value, "file"),
    "File apiBase must use HTTPS on a rollbar.com subdomain, api-staging.rollbardev.com or devNN-moxapi.rollbar.dev, or HTTP(S) on localhost, 127.0.0.1 or ::1, without credentials, query or fragment",
  );

const ProjectConfigSchema = z
  .object({
    name: z.string().min(1),
    token: z.string().min(1),
  })
  .passthrough();

const RollbarMcpConfigSchema = z
  .object({
    projects: z.array(ProjectConfigSchema).min(1),
    apiBase: FileApiBaseSchema.optional(),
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
    apiBase: FileApiBaseSchema.optional(),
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
    apiBase: FileApiBaseSchema.optional(),
  })
  .passthrough()
  .refine((value) => Boolean(value.accountToken || value.userToken), {
    message:
      "Expected userToken or accountToken, or a token/projects configuration.",
  })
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
  return isValidApiBase(sanitizedValue, "environment") ? sanitizedValue : null;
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

  // Report the schema matching the supplied shape, not missing fields from
  // the alternatives. Only include schema paths and messages, never values.
  const fields = json !== null && typeof json === "object" ? json : {};
  const validationError =
    "projects" in fields
      ? multi.error
      : "token" in fields
        ? shorthand.error
        : accountOrUser.error;
  const details = validationError.issues
    .map((issue) => `${issue.path.join(".") || "config"}: ${issue.message}`)
    .join("; ");
  throw new Error(`Invalid Rollbar config file "${filePath}": ${details}`);
}

export function exitWithError(message: string): never {
  console.error(message);
  process.exit(1);
  return undefined as never;
}

function resolveAccountCredentials(config: {
  accountToken?: string;
  userToken?: string;
}): { accountToken?: string; userToken?: string } {
  const { accountToken, userToken } = config;
  if (accountToken && userToken) {
    throw new Error(
      "Configure exactly one of accountToken / ROLLBAR_ACCOUNT_ACCESS_TOKEN or userToken / ROLLBAR_USER_ACCESS_TOKEN, not both.",
    );
  }
  return { accountToken, userToken };
}

function resolveConfigFilePath(value: string): string {
  if (path.isAbsolute(value)) return value;
  if (value.startsWith("~/")) return path.join(homedir(), value.slice(2));
  throw new Error(
    "ROLLBAR_CONFIG_FILE must be an absolute path or start with ~/ (the user's home directory). Relative paths are not supported.",
  );
}

// Says which environment settings a config file replaces, so a setting that has
// no effect isn't a silent surprise. Names only, never values. On stderr, since
// stdout carries the MCP protocol.
function warnIgnoredEnvironment(filePath: string): void {
  const ignored = [
    "ROLLBAR_USER_ACCESS_TOKEN",
    "ROLLBAR_ACCOUNT_ACCESS_TOKEN",
    "ROLLBAR_ACCESS_TOKEN",
    "ROLLBAR_API_BASE",
  ].filter((name) => process.env[name]?.trim());
  if (ignored.length > 0) {
    console.error(
      `Warning: using Rollbar config file "${filePath}" and ignoring ${ignored.join(", ")} from the environment.`,
    );
  }
}

/**
 * The configured tokens, from the first of: ROLLBAR_CONFIG_FILE, the
 * ROLLBAR_*_TOKEN environment variables, and ~/.rollbar-mcp.json. The first
 * source found supplies everything; credentials and API endpoints are never
 * completed from another one. Files in the working directory are never read.
 * Null when there's none; exits the process when the config is invalid.
 */
export function loadConfig(): Credentials | null {
  // 1. ROLLBAR_CONFIG_FILE env var
  const configFileEnv = process.env.ROLLBAR_CONFIG_FILE?.trim();
  if (configFileEnv) {
    try {
      const resolved = resolveConfigFilePath(configFileEnv);
      const loaded = loadProjectsFromFile(resolved);
      if (loaded) {
        const accountCredentials = resolveAccountCredentials(loaded);
        warnIgnoredEnvironment(resolved);
        return {
          projects: loaded.projects,
          ...accountCredentials,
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

  const homePath = path.join(homedir(), ".rollbar-mcp.json");

  // 2. Project, account, or user token environment variables.
  const token = process.env.ROLLBAR_ACCESS_TOKEN?.trim();
  let credentials: ReturnType<typeof resolveAccountCredentials>;
  try {
    credentials = resolveAccountCredentials({
      accountToken:
        process.env.ROLLBAR_ACCOUNT_ACCESS_TOKEN?.trim() || undefined,
      userToken: process.env.ROLLBAR_USER_ACCESS_TOKEN?.trim() || undefined,
    });
  } catch (error) {
    return exitWithError((error as Error).message);
  }

  if (token || credentials.accountToken || credentials.userToken) {
    const apiBase = resolveApiBaseFromEnv();
    if (apiBase === null) {
      return exitWithError(
        "Error: ROLLBAR_API_BASE must be an HTTPS URL (HTTP is allowed only for localhost, 127.0.0.1 or ::1), without credentials, query or fragment.",
      );
    }

    if (existsSync(homePath)) {
      console.error(
        `Warning: using Rollbar tokens from the environment and ignoring config file "${homePath}".`,
      );
    }

    // If only an account token is present (no project token), synthesize an
    // empty project list — RollbarAuth then resolves projects with the
    // account token.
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

  // 3. ~/.rollbar-mcp.json
  try {
    const fromHome = loadProjectsFromFile(homePath);
    if (fromHome) {
      const accountCredentials = resolveAccountCredentials(fromHome);
      warnIgnoredEnvironment(homePath);
      return {
        projects: fromHome.projects,
        ...accountCredentials,
        apiBase: fromHome.apiBase,
      };
    }
  } catch (error) {
    return exitWithError(
      error instanceof Error ? error.message : "Invalid Rollbar config file",
    );
  }

  return null;
}

export function getUserAgent(toolName: string): string {
  return `rollbar-mcp-server/${packageJson.version} (tool: ${toolName})`;
}
