// Which token a tool call uses. Each MCP server instance gets its own
// RollbarAuth, built from the credentials it serves, so nothing here reads
// the environment or the config file, and importing it does nothing.
//
// An OAuth access token, when there is one, is used for every call, in place
// of any configured token: one credential per request.

import { sendWithAccess } from "./utils/api.js";
import { getProjects, resolveProjectId } from "./utils/projects-cache.js";

export interface ProjectConfig {
  name: string;
  token: string;
  apiBase: string;
}

// An OAuth access token is sent as `Authorization: Bearer`, the others as
// X-Rollbar-Access-Token.
export type AuthTokenType = "project" | "account" | "user" | "oauth";

/** Sends one API request: the global fetch, or one the host passes in. */
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** A token, what kind of token it is, and the API it's sent to. */
export interface ApiAccess {
  token: string;
  tokenType: AuthTokenType;
  apiBase: string;
  /** Sends the requests. The global fetch when absent. */
  fetch?: FetchLike;
  /**
   * A new token for one the API has just refused (401). Only a stored login
   * can get one; the request is then retried once.
   */
  renew?: (rejected: string) => Promise<string>;
  /**
   * The token to send now, when `renew` may have replaced `token` earlier in
   * this tool call: the call's later requests then send the new one at once.
   */
  currentToken?: () => string;
  /**
   * Set when the server is hosted. Its caller doesn't configure tokens, so
   * errors don't say where to.
   */
  hosted?: boolean;
}

/** Where an OAuth access token comes from: the stored login, or the caller. */
export interface OAuthSource {
  /**
   * The access to call the API with, or null when there's no login. Throws
   * when there is a login that can't be used, so the call fails instead of
   * quietly using a configured token.
   */
  access(): Promise<ApiAccess | null>;
  /**
   * The command that logs in, named when there's no login and no configured
   * token either.
   */
  readonly loginCommand?: string;
}

export interface RollbarAuthOptions {
  oauth?: OAuthSource;
  /**
   * Whether `oauth` had a login when the server was built. A login reaches
   * the whole account, so the `project` param then takes any project.
   */
  loggedIn?: boolean;
  /** Sends the requests made with configured tokens. */
  fetch?: FetchLike;
  /** Whether the server is hosted: see ApiAccess.hosted. */
  hosted?: boolean;
}

export interface AuthContext extends ApiAccess {
  projectId?: number;
}

/** The tokens a server can use, from the config file or the environment. */
export interface Credentials {
  projects: ProjectConfig[];
  accountToken?: string;
  userToken?: string;
  apiBase: string;
  // True only when the single project in `projects` came from the legacy
  // ROLLBAR_ACCESS_TOKEN env var, as opposed to a single-project config
  // file/shorthand config. Only that legacy path should ever trigger the lazy
  // GET /projects probe — a single-project config file is unambiguously
  // project-token-only and must never make an unsolicited network call.
  isLegacyEnvToken?: boolean;
}

export interface AccountModeInfo {
  active: boolean;
  access?: ApiAccess;
  /**
   * Number of enabled projects visible to the account token, fetched (and
   * cached) from GET /projects. Only present when `active` is true — undefined
   * otherwise. Callers that need to know "does this account resolve to
   * exactly one project" (e.g. the replay resource's single-vs-multi-project
   * guard) should use this instead of `projects.length`, which is always 0 in
   * account-token-only mode regardless of how many real projects exist.
   */
  enabledProjectCount?: number;
}

export interface ProjectScope extends ApiAccess {
  /**
   * Projects to restrict the request to. Undefined means no restriction:
   * every project an account or user token can read, or a project token's
   * own project.
   */
  projectIds?: number[];
}

// Why a configured project-token name a login can't find isn't used.
const LOGIN_IGNORES_PROJECT_TOKENS =
  "which isn't used while logged in to Rollbar: use the project's Rollbar name or id.";

// Whether the legacy ROLLBAR_ACCESS_TOKEN-only token turned out to be an
// account token.
type ProbeResult = "account" | "project";

// Sent like any other request, so it goes through the server's fetch.
async function probeTokenType(access: ApiAccess): Promise<ProbeResult> {
  try {
    const response = await sendWithAccess(
      `${access.apiBase}/projects`,
      access,
      {
        headers: { Accept: "application/json" },
      },
    );
    if (response.ok) {
      return "account";
    }
    return "project";
  } catch (error) {
    console.error(
      `Warning: failed to probe Rollbar token type (${
        error instanceof Error ? error.message : "unknown network error"
      }). Falling back to project-token behavior.`,
    );
    return "project";
  }
}

export class RollbarAuth {
  /**
   * Selectable project-token entries. User mode ignores these credentials,
   * so they must not count as additional projects for replay access.
   */
  readonly projects: ProjectConfig[];

  /**
   * Whether `project` can name any project the token reaches, not just the
   * configured names: an explicit account or user token (env var or config
   * file key) is configured, or there was a login when the server was built.
   * Used by buildProjectParam() to decide the `project` param's schema — a
   * hybrid config (explicit project tokens + an account token) must not
   * restrict `project` to just the explicitly-listed names, since the account
   * token can also reach any other project on the account.
   */
  readonly reachesAnyProject: boolean;

  private readonly oauth?: OAuthSource;
  private readonly fetch?: FetchLike;
  private readonly hosted: boolean;

  private readonly accountAuth?: {
    token: string;
    tokenType: "account" | "user";
  };
  private readonly apiBase: string;
  private readonly isLegacyEnvToken: boolean;

  // Lazy probe-fallback state for the legacy ROLLBAR_ACCESS_TOKEN-only path.
  // Determines, on first use, whether that single token is actually an
  // account token (masquerading as a project token) by calling GET
  // /projects. The result is kept for this instance's lifetime so it's never
  // probed twice.
  private probePromise?: Promise<ProbeResult>;

  constructor(credentials: Credentials, options: RollbarAuthOptions = {}) {
    this.projects = credentials.userToken ? [] : credentials.projects;
    this.accountAuth = credentials.userToken
      ? { token: credentials.userToken, tokenType: "user" }
      : credentials.accountToken
        ? { token: credentials.accountToken, tokenType: "account" }
        : undefined;
    this.reachesAnyProject =
      Boolean(this.accountAuth) || Boolean(options.loggedIn);
    this.oauth = options.oauth;
    this.fetch = options.fetch;
    this.hosted = options.hosted ?? false;
    this.apiBase = credentials.apiBase;
    this.isLegacyEnvToken = credentials.isLegacyEnvToken ?? false;
  }

  /** A configured token's access, sent with this server's fetch. */
  private access(
    token: string,
    tokenType: AuthTokenType,
    apiBase: string,
  ): ApiAccess {
    return {
      token,
      tokenType,
      apiBase,
      ...(this.fetch && { fetch: this.fetch }),
      ...(this.hosted && { hosted: true }),
    };
  }

  /**
   * Resolves the single legacy-token project's auth context, lazily probing
   * GET /projects the first time it's needed to determine whether that token
   * is actually an account token. Only called when `projects` has exactly
   * one entry AND that entry came from the legacy ROLLBAR_ACCESS_TOKEN env
   * var (isLegacyEnvToken) — a single project from a config file/shorthand
   * config is unambiguously project-token-only and must never reach here.
   */
  private async resolveLegacyTokenContext(
    legacyProject: ProjectConfig,
  ): Promise<AuthContext> {
    if (!this.probePromise) {
      this.probePromise = probeTokenType(
        this.access(legacyProject.token, "project", legacyProject.apiBase),
      );
    }
    const result = await this.probePromise;
    return this.access(legacyProject.token, result, legacyProject.apiBase);
  }

  /**
   * The configured project token for `name`, or the only one when `name` is
   * left out. Throws a helpful error when the name is missing or unknown.
   * Only called once requireCredentials() has passed with no account or user
   * token, so there's at least one project.
   */
  private resolveProject(name: string | undefined): ProjectConfig {
    const projects = this.projects;
    if (projects.length === 1 && name === undefined) {
      return projects[0];
    }
    if (name === undefined) {
      throw new Error(
        `Multiple projects configured. Specify a project name. Available: ${projects.map((p) => p.name).join(", ")}`,
      );
    }
    const found = projects.find((p) => p.name === name);
    if (!found) {
      throw new Error(
        `Unknown project "${name}". Available: ${projects.map((p) => p.name).join(", ")}`,
      );
    }
    return found;
  }

  /** Resolve connected-user credentials for account endpoints without project discovery. */
  async resolveUserAuthContext(
    scope: "read" | "write" = "write",
  ): Promise<AuthContext> {
    // A login acts as its user, like a user token.
    return (await this.oauthAccess()) ?? this.configuredUserAccess(scope);
  }

  /** The login's access, or null when there's none. */
  private async oauthAccess(): Promise<ApiAccess | null> {
    return this.oauth ? this.oauth.access() : null;
  }

  /**
   * Throws when there's nothing to call the API with: no login, and no
   * configured token. Only a server that started with just a login gets
   * here, once that login has ended or been logged out.
   */
  private requireCredentials(): void {
    if (this.accountAuth || this.projects.length > 0) {
      return;
    }
    const login = this.oauth?.loginCommand;
    throw new Error(
      `Not logged in to Rollbar, and no Rollbar token is configured.${login ? ` Run "${login}" to log in.` : ""}`,
    );
  }

  /** The configured user token's access, for when there's no login. */
  private configuredUserAccess(scope: "read" | "write"): ApiAccess {
    this.requireCredentials();
    if (this.accountAuth?.tokenType !== "user") {
      throw new Error(
        this.hosted
          ? `This operation requires a Rollbar user: an OAuth access token or a user-scoped account token, with ${scope} scope. A project token can't act as a user.`
          : `This operation requires a user-scoped account token. Set userToken in .rollbar-mcp.json or ROLLBAR_USER_ACCESS_TOKEN with ${scope} scope${scope === "write" ? " (and read scope for tools that resolve a project)" : ""}.`,
      );
    }
    return this.access(this.accountAuth.token, "user", this.apiBase);
  }

  /**
   * A configured token that reaches the whole account: an explicit account
   * or user token (env or config file key), or else the legacy
   * ROLLBAR_ACCESS_TOKEN when the lazy probe found it's an account token.
   * Null when the configured tokens are project tokens.
   *
   * The probe only runs when the single project actually came from that env
   * var; a single-project config file/shorthand config is unambiguously
   * project-token-only and must never trigger the probe's network call.
   */
  private async configuredAccountAccess(): Promise<ApiAccess | null> {
    if (this.accountAuth) {
      return this.access(
        this.accountAuth.token,
        this.accountAuth.tokenType,
        this.apiBase,
      );
    }
    if (this.projects.length === 1 && this.isLegacyEnvToken) {
      const legacy = await this.resolveLegacyTokenContext(this.projects[0]);
      if (legacy.tokenType === "account") {
        return legacy;
      }
    }
    return null;
  }

  /**
   * resolveProjectId() with `access`, which can't use the configured project
   * tokens. When `project` is a configured project-token name the lookup
   * can't find, the error says so and `why`: such a name only works when it's
   * also the project's Rollbar name.
   */
  private async resolveAccountProjectId(
    access: ApiAccess,
    project: string | undefined,
    why: string,
  ): Promise<number> {
    try {
      return await resolveProjectId(access, project);
    } catch (error) {
      if (
        project === undefined ||
        !this.projects.some((p) => p.name === project)
      ) {
        throw error;
      }
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `${reason}. "${project}" is a configured project-token name, ${why}`,
      );
    }
  }

  /**
   * Resolves the auth context (token + tokenType + resolved projectId) for a
   * given `project` request parameter. Callers that want project_id
   * injection support should use this.
   *
   * Precedence:
   *   A login, when there is one, is used for every project: configured
   *   tokens are ignored, so one request never carries two credentials.
   *   User mode always uses the connected user's credentials, even when
   *   project tokens are also configured. An account token and a user token
   *   cannot coexist.
   *   a. An explicitly configured project with its own token, matching by
   *      name — unchanged from today's project/account-token behavior.
   *   b. A configured token that reaches the account (see
   *      configuredAccountAccess()) — resolves `project` (name or numeric
   *      id) against the projects cache.
   *   c. Otherwise the configured project tokens, by name.
   *
   * A blank `project` counts as none: it can't name a project.
   */
  async resolveAuthContext(
    requested: string | undefined,
    options: { requireUserToken?: boolean } = {},
  ): Promise<AuthContext> {
    const project = requested || undefined;
    const oauth = await this.oauthAccess();
    if (oauth) {
      const projectId = await this.resolveAccountProjectId(
        oauth,
        project,
        LOGIN_IGNORES_PROJECT_TOKENS,
      );
      return { ...oauth, projectId };
    }

    this.requireCredentials();
    if (options.requireUserToken) this.configuredUserAccess("write");

    // (a) Selectable project tokens take precedence for a matching name.
    if (project !== undefined) {
      const explicit = this.projects.find((p) => p.name === project);
      if (explicit) {
        return this.access(explicit.token, "project", explicit.apiBase);
      }
    }

    // (b) A configured account or user token, or an account-scoped legacy
    // token.
    const account = await this.configuredAccountAccess();
    if (account) {
      const projectId = await resolveProjectId(account, project);
      return { ...account, projectId };
    }

    // (c) Project tokens only, including a legacy token the probe found to
    // be one: resolveProject() rejects an unknown or missing name, instead
    // of silently serving the one configured token regardless of what
    // project was actually requested.
    const configured = this.resolveProject(project);
    return this.access(configured.token, "project", configured.apiBase);
  }

  /**
   * Reports whether the server is currently operating in account-token mode
   * (a login, an explicit account/user token, or a legacy
   * ROLLBAR_ACCESS_TOKEN that the lazy probe determined is actually an
   * account token) — used by tools/resources that need to branch on "am I
   * addressing one project or a whole account" without needing to resolve a
   * specific project id (e.g. list-projects, the replay resource's
   * single-vs-multi-project guard).
   */
  async getAccountModeInfo(): Promise<AccountModeInfo> {
    const access =
      (await this.oauthAccess()) ?? (await this.configuredAccountAccess());
    if (access === null) {
      this.requireCredentials();
      return { active: false };
    }
    const projects = await getProjects(access);
    return { active: true, access, enabledProjectCount: projects.length };
  }

  /**
   * Whether leaving out `project` could mean more than one project: the
   * replay resource and get-replay's resource delivery have no `project`
   * param to choose with.
   */
  async reachesSeveralProjects(): Promise<boolean> {
    const accountMode = await this.getAccountModeInfo();
    if (!accountMode.active) {
      return this.projects.length > 1;
    }
    // A login ignores the configured project tokens.
    if (accountMode.access?.tokenType === "oauth") {
      return (accountMode.enabledProjectCount ?? 0) > 1;
    }
    // In a hybrid config (account token + explicit project tokens), each
    // explicit project entry is an additional addressable project beyond
    // whatever the account token itself can reach, so it must count toward
    // the single-project check too.
    return (accountMode.enabledProjectCount ?? 0) + this.projects.length > 1;
  }

  /**
   * Resolves a `project` param that may name several projects, for endpoints
   * that can query more than one project in a single request (POST
   * /metrics/<table>). Pair with buildProjectsParam().
   *
   * - One name or id, or a one-entry list: same as resolveAuthContext().
   * - Omitted: with an account or user token, every project the token can
   *   read. Otherwise resolveAuthContext()'s single configured project, or
   *   its "specify a project" error.
   * - Several: account or user token only, each resolved against the token's
   *   projects. A project token reaches only its own project.
   */
  async resolveProjectScope(
    project: string | string[] | undefined,
  ): Promise<ProjectScope> {
    const single =
      Array.isArray(project) && project.length === 1 ? project[0] : project;
    // A blank project counts as none, as in resolveAuthContext().
    const requested = single || undefined;

    if (typeof requested === "string") {
      const { projectId, ...access } = await this.resolveAuthContext(requested);
      return {
        ...access,
        projectIds: projectId === undefined ? undefined : [projectId],
      };
    }

    const { active, access } = await this.getAccountModeInfo();
    if (!active || access === undefined) {
      if (requested === undefined) {
        const { projectId, ...single } =
          await this.resolveAuthContext(undefined);
        return {
          ...single,
          projectIds: projectId === undefined ? undefined : [projectId],
        };
      }
      // A login reaches every project, so it's named where there can be one.
      const login = this.oauth?.loginCommand;
      throw new Error(
        `Querying several projects at once requires an account or user token. A project token only reaches its own project.${login ? ` Or run "${login}" to log in.` : ""}`,
      );
    }

    if (requested === undefined) {
      return access;
    }

    // A list is one request on the account token, so each entry is matched
    // against the projects that token can read. A configured project-token
    // name only matches when it's also the project's Rollbar name, even
    // though the same name works on its own (it then uses its project
    // token), unless there's a login.
    const why =
      access.tokenType === "oauth"
        ? LOGIN_IGNORES_PROJECT_TOKENS
        : "which can't be combined with other projects in one query: in a list, use each project's Rollbar name or id.";
    const ids = await Promise.all(
      requested.map((name) => this.resolveAccountProjectId(access, name, why)),
    );
    return { ...access, projectIds: [...new Set(ids)] };
  }
}
