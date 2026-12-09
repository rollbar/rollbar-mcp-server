import { ResourceTemplate } from "@modelcontextprotocol/server";
import type {
  McpServer,
  ReadResourceTemplateCallback,
} from "@modelcontextprotocol/server";
import type { ApiAccess, AuthContext, RollbarAuth } from "../auth.js";
import { makeRollbarRequest } from "../utils/api.js";
import { injectProjectIdQueryParam } from "../utils/params.js";
import { RollbarApiResponse } from "../types/index.js";

const REPLAY_URI_TEMPLATE =
  "rollbar://replay/{environment}/{sessionId}/{replayId}";
const REPLAY_RESOURCE_NAME = "rollbar-session-replay";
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
  return `${access.apiBase}::${access.token}::${uri}`;
}
const registeredServers = new WeakSet<McpServer>();

function normalizeTemplateVariable(
  value: string | string[] | undefined,
): string {
  if (Array.isArray(value)) {
    return value[0] ?? "";
  }

  return value ?? "";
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

export function buildReplayResourceUri(
  environment: string,
  sessionId: string,
  replayId: string,
): string {
  return `rollbar://replay/${encodeURIComponent(
    environment,
  )}/${encodeURIComponent(sessionId)}/${encodeURIComponent(replayId)}`;
}

export function cacheReplayData(uri: string, access: ApiAccess, data: unknown) {
  replayCache.set(replayCacheKey(uri, access), {
    data,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });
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
    if (await rollbarAuth.reachesSeveralProjects()) {
      throw new Error(
        "Direct replay resource access is not supported when multiple projects are configured. " +
          "Use the get-replay tool with a project parameter instead.",
      );
    }
    const auth = await rollbarAuth.resolveAuthContext(undefined);

    const environmentValue = normalizeTemplateVariable(variables.environment);
    const sessionValue = normalizeTemplateVariable(variables.sessionId);
    const replayValue = normalizeTemplateVariable(variables.replayId);

    const environment = environmentValue
      ? decodeURIComponent(environmentValue)
      : "";
    const sessionId = sessionValue ? decodeURIComponent(sessionValue) : "";
    const replayId = replayValue ? decodeURIComponent(replayValue) : "";

    if (!environment || !sessionId || !replayId) {
      throw new Error("Invalid replay resource URI");
    }

    const resourceUri = buildReplayResourceUri(
      environment,
      sessionId,
      replayId,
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
 * are many users, on several replicas.
 */
export function registerReplayResource(
  server: McpServer,
  rollbarAuth: RollbarAuth,
  { cache = true }: { cache?: boolean } = {},
) {
  if (registeredServers.has(server)) {
    return;
  }

  const template = new ResourceTemplate(REPLAY_URI_TEMPLATE, {
    list: () => ({ resources: [] }),
  });

  server.registerResource(
    REPLAY_RESOURCE_NAME,
    template,
    {
      title: REPLAY_RESOURCE_TITLE,
      description:
        "Session replay payloads returned from the Rollbar Replay API.",
      mimeType: REPLAY_MIME_TYPE,
    },
    readReplayResource(rollbarAuth, cache),
  );

  registeredServers.add(server);
}
