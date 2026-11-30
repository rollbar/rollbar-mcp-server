import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import type { OAuthSettings } from "./settings.js";

const StoredLoginSchema = z.object({
  version: z.literal(1),
  issuer: z.string(),
  clientId: z.string(),
  accessToken: z.string().min(1),
  // Epoch milliseconds.
  accessTokenExpiresAt: z.number(),
  refreshToken: z.string().min(1).optional(),
  scope: z.string().optional(),
  // The account chosen on the consent page; every token of the grant is
  // tied to it.
  accountId: z.number().int().optional(),
  user: z.object({
    id: z.string(),
    username: z.string().optional(),
    email: z.string().optional(),
  }),
  // Epoch milliseconds.
  createdAt: z.number(),
});

export type StoredLogin = z.infer<typeof StoredLoginSchema>;

/** ROLLBAR_CONFIG_DIR, or ~/.rollbar. */
export function getConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.ROLLBAR_CONFIG_DIR?.trim();
  return override ? path.resolve(override) : path.join(homedir(), ".rollbar");
}

type LoginOwner = Pick<OAuthSettings, "clientId" | "issuer">;

/**
 * One file per client and authorization server, so a login to another
 * environment is never sent to production, e.g.
 * ~/.rollbar/auth/rollbar-mcp@rollbar.com.json. The name holds the issuer's
 * host, port and path.
 */
export function getTokenFilePath(
  settings: LoginOwner,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const { host, pathname } = new URL(settings.issuer);
  const issuer = (pathname === "/" ? host : host + pathname).replace(
    /[^A-Za-z0-9.-]/g,
    "_",
  );
  return path.join(
    getConfigDir(env),
    "auth",
    `${settings.clientId}@${issuer}.json`,
  );
}

function isNotFound(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

/**
 * Keeps one login in a file only its owner can read: the directory is
 * created 0700 and the file 0600. Each write goes to a temp file that is
 * then renamed over the old one, so a reader never sees half a file.
 *
 * It reads back only a login of `owner`'s client and issuer, so a token is
 * never sent to a server other than the one that issued it.
 */
export class TokenStore {
  constructor(
    readonly filePath: string,
    private readonly owner: LoginOwner,
  ) {}

  private get dir(): string {
    return path.dirname(this.filePath);
  }

  // Creates missing directories 0700. An existing ~/.rollbar keeps its
  // permissions: people keep other files there.
  private async ensureDir(): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
  }

  private tempPath(): string {
    return `${this.filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  }

  /** The stored login, or null if there is none. Throws if the file is unreadable. */
  async read(): Promise<StoredLogin | null> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (isNotFound(error)) {
        return null;
      }
      throw error;
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new Error(
        `The stored Rollbar login in ${this.filePath} is not valid JSON.`,
      );
    }
    const parsed = StoredLoginSchema.safeParse(json);
    if (!parsed.success) {
      throw new Error(
        `The stored Rollbar login in ${this.filePath} is not in the expected format.`,
      );
    }
    const { issuer, clientId } = parsed.data;
    if (issuer !== this.owner.issuer || clientId !== this.owner.clientId) {
      throw new Error(
        `The stored Rollbar login in ${this.filePath} is for ${clientId} at ${issuer}, not ${this.owner.clientId} at ${this.owner.issuer}.`,
      );
    }
    return parsed.data;
  }

  async write(login: StoredLogin): Promise<void> {
    await this.ensureDir();
    const temp = this.tempPath();
    try {
      await writeFile(temp, `${JSON.stringify(login, null, 2)}\n`, {
        mode: 0o600,
        flag: "wx",
      });
      await rename(temp, this.filePath);
    } catch (error) {
      await unlink(temp).catch(() => undefined);
      throw error;
    }
  }

  /** Deletes the stored login. Returns false if there was none. */
  async delete(): Promise<boolean> {
    try {
      await unlink(this.filePath);
      return true;
    } catch (error) {
      if (isNotFound(error)) {
        return false;
      }
      throw error;
    }
  }

  /**
   * Fails unless a login could be saved here. Run before opening the browser,
   * so a login never succeeds only to be lost.
   */
  async assertWritable(): Promise<void> {
    await this.ensureDir();
    const probe = this.tempPath();
    await writeFile(probe, "", { mode: 0o600, flag: "wx" });
    await unlink(probe);
  }
}
