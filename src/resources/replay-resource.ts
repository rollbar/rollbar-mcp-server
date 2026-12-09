import { ResourceTemplate } from "@modelcontextprotocol/server";
import type {
  McpServer,
  ReadResourceTemplateCallback,
  ScopeChallengeHandler,
} from "@modelcontextprotocol/server";
import type { ApiAccess, AuthContext, RollbarAuth } from "../auth.js";
import { makeRollbarRequest } from "../utils/api.js";
import { accessCacheKey } from "../utils/cache-key.js";
import { injectProjectIdQueryParam } from "../utils/params.js";
import { RollbarApiResponse } from "../types/index.js";

// A replay link names its project when get-replay was given one, so it can be
// read with several projects to choose from. A link without one can only be
// read while there's a single project. The two never match each other's
// links: a template variable never spans a "/".
const REPLAY_URI_TEMPLATE =
  "rollbar://replay/{environment}/{sessionId}/{replayId}";
const PROJECT_REPLAY_URI_TEMPLATE =
  "rollbar://replay/{project}/{environment}/{sessionId}/{replayId}";
const REPLAY_RESOURCE_NAME = "rollbar-session-replay";
const PROJECT_REPLAY_RESOURCE_NAME = "rollbar-project-session-replay";
const REPLAY_RESOURCE_TITLE = "Rollbar Session Replay";
const REPLAY_MIME_TYPE = "application/json";
const CACHE_TTL_MS = 5 * 60 * 1000;

type ReplayCacheEntry = {
  data: unknown;
  expiresAt: number;
};

// Keyed by token as well as URI, so a replay is only ever served to a caller
// whose token fetched it.
const replayCache = new Map<string, ReplayCacheEntry>();

function replayCacheKey(uri: string, access: ApiAccess): string {
  return `${accessCacheKey(access)}::${uri}`;
}
const registeredServers = new WeakSet<McpServer>();

function decodeTemplateVariable(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
  return raw ? decodeURIComponent(raw) : "";
}

function buildReplayApiUrl(
  apiBase: string,
  environment: string,
  sessionId: string,
  replayId: string,
): string {
  return `${apiBase}/environment/${encodeURIComponent(
    environment,
  )}/session/${encodeURIComponent(sessionId)}/replay/${encodeURIComponent(
    replayId,
  )}`;
}

/**
 * The replay's rollbar:// link. It names `project` when there is one, which
 * is the `project` param as the caller gave it, so reading the link resolves
 * it the same way.
 */
export function buildReplayResourceUri(
  environment: string,
  sessionId: string,
  replayId: string,
  project?: string,
): string {
  const replay = [environment, sessionId, replayId]
    .map(encodeURIComponent)
    .join("/");
  return project
    ? `rollbar://replay/${encodeURIComponent(project)}/${replay}`
    : `rollbar://replay/${replay}`;
}

export function cacheReplayData(uri: string, access: ApiAccess, data: unknown) {
  const now = Date.now();
  // An entry is otherwise only dropped when it's read after it expires, and
  // one kept under a token that's since been replaced (a login's access
  // token changes every 15 minutes) is never read again.
  for (const [key, entry] of replayCache) {
    if (entry.expiresAt < now) {
      replayCache.delete(key);
    }
  }
  replayCache.set(replayCacheKey(uri, access), {
    data,
    expiresAt: now + CACHE_TTL_MS,
  });
}

/** Test-only: how many replays are cached. */
export function __replayCacheSizeForTests(): number {
  return replayCache.size;
}

function getCachedReplayData(uri: string, access: ApiAccess) {
  const key = replayCacheKey(uri, access);
  const cached = replayCache.get(key);
  if (!cached) {
    return undefined;
  }

  if (cached.expiresAt < Date.now()) {
    replayCache.delete(key);
    return undefined;
  }

  return cached.data;
}

export async function fetchReplayData(
  environment: string,
  sessionId: string,
  replayId: string,
  auth: AuthContext,
): Promise<unknown> {
  const replayUrl = injectProjectIdQueryParam(
    buildReplayApiUrl(auth.apiBase, environment, sessionId, replayId),
    auth,
  );

  const replayResponse = await makeRollbarRequest<RollbarApiResponse<unknown>>(
    replayUrl,
    "get-replay",
    auth,
  );

  if (replayResponse.err !== 0) {
    const errorMessage =
      replayResponse.message || `Unknown error (code: ${replayResponse.err})`;
    throw new Error(`Rollbar API returned error: ${errorMessage}`);
  }

  return replayResponse.result;
}

const readReplayResource =
  (rollbarAuth: RollbarAuth, cache: boolean): ReadResourceTemplateCallback =>
  async (uri, variables) => {
    const environment = decodeTemplateVariable(variables.environment);
    const sessionId = decodeTemplateVariable(variables.sessionId);
    const replayId = decodeTemplateVariable(variables.replayId);
    // Only a link that names its project has one.
    const project = decodeTemplateVariable(variables.project) || undefined;

    if (!environment || !sessionId || !replayId) {
      throw new Error("Invalid replay resource URI");
    }

    if (project === undefined && (await rollbarAuth.reachesSeveralProjects())) {
      throw new Error(
        "This replay link doesn't name a project, and there are several. " +
          "Use the get-replay tool with the project parameter, for a link that names one.",
      );
    }
    const auth = await rollbarAuth.resolveAuthContext(project);

    const resourceUri = buildReplayResourceUri(
      environment,
      sessionId,
      replayId,
      project,
    );
    const cached = cache ? getCachedReplayData(resourceUri, auth) : undefined;

    const replayData =
      cached !== undefined
        ? cached
        : await fetchReplayData(environment, sessionId, replayId, auth);

    if (cache && cached === undefined) {
      cacheReplayData(resourceUri, auth, replayData);
    }

    return {
      contents: [
        {
          uri: uri.toString(),
          mimeType: REPLAY_MIME_TYPE,
          text: JSON.stringify(replayData),
        },
      ],
    };
  };

/**
 * Registers the replay resource. A hosted server (`cache: false`) fetches the
 * replay again on every read instead of keeping it in memory: its readers
 * are many users, on several replicas. With `scopeChallenge`, a read by a
 * caller without the scopes it needs is answered with a scope challenge.
 */
export function registerReplayResource(
  server: McpServer,
  rollbarAuth: RollbarAuth,
  {
    cache = true,
    scopeChallenge,
  }: { cache?: boolean; scopeChallenge?: ScopeChallengeHandler } = {},
) {
  if (registeredServers.has(server)) {
    return;
  }

  const read = readReplayResource(rollbarAuth, cache);
  const replay = server.registerResource(
    REPLAY_RESOURCE_NAME,
    new ResourceTemplate(REPLAY_URI_TEMPLATE, {
      list: () => ({ resources: [] }),
    }),
    {
      title: REPLAY_RESOURCE_TITLE,
      description:
        "Session replay payloads returned from the Rollbar Replay API.",
      mimeType: REPLAY_MIME_TYPE,
    },
    read,
  );
  const projectReplay = server.registerResource(
    PROJECT_REPLAY_RESOURCE_NAME,
    new ResourceTemplate(PROJECT_REPLAY_URI_TEMPLATE, {
      list: () => ({ resources: [] }),
    }),
    {
      title: REPLAY_RESOURCE_TITLE,
      description:
        "Session replay payloads returned from the Rollbar Replay API, for the project the link names.",
      mimeType: REPLAY_MIME_TYPE,
    },
    read,
  );
  if (scopeChallenge) {
    replay.update({ scopeChallenge });
    projectReplay.update({ scopeChallenge });
  }

  registeredServers.add(server);
}
