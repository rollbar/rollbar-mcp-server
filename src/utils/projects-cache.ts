import type { ApiAccess } from "../auth.js";
import { RollbarApiResponse } from "../types/index.js";
import { sendWithAccess } from "./api.js";

export interface RollbarProject {
  id: number;
  name: string;
  status: string;
  account_id?: number;
  [key: string]: unknown;
}

interface CacheEntry {
  projects: RollbarProject[];
  fetchPromise?: Promise<RollbarProject[]>;
}

// Cache is keyed by `${apiBase}::${token}` so different tokens or api bases
// don't collide, and is intentionally process-lifetime: we never refetch on
// our own initiative, only on an explicit lookup miss.
const cache = new Map<string, CacheEntry>();

// A hosted server sees a new token for every caller, and an OAuth access
// token lasts 15 minutes, so the oldest tokens' entries are dropped past
// this many.
const MAX_CACHED_TOKENS = 1000;

function remember(key: string, entry: CacheEntry): void {
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > MAX_CACHED_TOKENS) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function cacheKey(access: ApiAccess): string {
  return `${access.apiBase}::${access.token}`;
}

async function fetchProjects(access: ApiAccess): Promise<RollbarProject[]> {
  const response = await sendWithAccess(`${access.apiBase}/projects`, access, {
    headers: { Accept: "application/json" },
  });

  if (!response.ok) {
    throw new Error(
      `Failed to fetch Rollbar projects: ${response.status} ${response.statusText}`,
    );
  }

  const body = (await response.json()) as RollbarApiResponse<RollbarProject[]>;
  if (body.err !== 0) {
    throw new Error(
      `Rollbar API returned error fetching projects: ${
        body.message || `Unknown error (code: ${body.err})`
      }`,
    );
  }

  return (body.result || []).filter((p) => p.status === "enabled");
}

async function getOrFetch(
  access: ApiAccess,
  forceRefresh: boolean,
): Promise<RollbarProject[]> {
  const key = cacheKey(access);
  let entry = cache.get(key);

  if (forceRefresh || !entry) {
    const fetchPromise = fetchProjects(access);
    const previousProjects = entry?.projects ?? [];
    entry = { projects: previousProjects, fetchPromise };
    remember(key, entry);
    try {
      const projects = await fetchPromise;
      remember(key, { projects });
      return projects;
    } catch (error) {
      // Fetch failed: drop the rejected promise from the cache so the next
      // call retries against the API instead of replaying this same
      // rejection forever, while preserving any previously successful
      // project list for the caller to fall back on.
      remember(key, { projects: previousProjects });
      throw error;
    }
  }

  if (entry.fetchPromise) {
    return entry.fetchPromise;
  }

  return entry.projects;
}

/**
 * Returns the cached list of enabled projects for this account token,
 * fetching from GET /projects on first use. Never refetches automatically
 * on subsequent calls — only refreshOnce() (used internally by
 * resolveProjectId on a lookup miss) forces a refetch.
 */
export async function getProjects(
  access: ApiAccess,
): Promise<RollbarProject[]> {
  return getOrFetch(access, false);
}

function matchProject(
  projects: RollbarProject[],
  identifier: string,
): RollbarProject | undefined {
  const trimmed = identifier.trim();
  if (/^\d+$/.test(trimmed)) {
    const numericId = Number(trimmed);
    const byId = projects.find((p) => p.id === numericId);
    if (byId) return byId;
  }
  const lower = trimmed.toLowerCase();
  return projects.find((p) => p.name.toLowerCase() === lower);
}

/**
 * Resolves a `project` request param (name, case-insensitive, or numeric id)
 * to a Rollbar project id using the cached project list for this account
 * token. If there's no match, the cache is refreshed once (in case a new
 * project was added since the last fetch) and the match retried before
 * throwing an error listing the available project names.
 *
 * If `project` is undefined and the account has exactly one enabled
 * project, that project is auto-selected as the default.
 */
export async function resolveProjectId(
  access: ApiAccess,
  project: string | undefined,
): Promise<number> {
  let projects = await getProjects(access);

  if (project === undefined) {
    if (projects.length === 1) {
      return projects[0].id;
    }
    if (projects.length === 0) {
      // Give the refresh-once behavior a chance in case the cache was
      // populated before any projects existed on the account.
      projects = await getOrFetch(access, true);
      if (projects.length === 1) {
        return projects[0].id;
      }
    }
    throw new Error(
      projects.length === 0
        ? "No enabled Rollbar projects found for this account token."
        : `Multiple projects available on this account token. Specify a project. Available: ${projects.map((p) => p.name).join(", ")}`,
    );
  }

  const match = matchProject(projects, project);
  if (match) {
    return match.id;
  }

  // Lookup miss: refresh once in case a new project was added, then retry.
  const refreshed = await getOrFetch(access, true);
  const retryMatch = matchProject(refreshed, project);
  if (retryMatch) {
    return retryMatch.id;
  }

  throw new Error(
    `Unknown project "${project}". Available: ${refreshed.map((p) => p.name).join(", ")}`,
  );
}

/** Test-only: how many tokens have an entry. */
export function __cachedTokenCountForTests(): number {
  return cache.size;
}

/** Test-only helper to reset the process-lifetime cache between tests. */
export function __resetProjectsCacheForTests(): void {
  cache.clear();
}
