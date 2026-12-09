import { createHash } from "node:crypto";
import type { ApiAccess } from "../auth.js";

/**
 * The cache key for what `access` fetched: its API and a hash of its token.
 * A hosted server caches for many callers, and the hash keeps their tokens
 * out of the caches, and so out of a heap snapshot.
 */
export function accessCacheKey(
  access: Pick<ApiAccess, "apiBase" | "token">,
): string {
  const token = createHash("sha256").update(access.token).digest("hex");
  return `${access.apiBase}::${token}`;
}
