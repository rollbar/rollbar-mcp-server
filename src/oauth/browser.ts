import { spawn } from "node:child_process";

/** Opens a URL; resolves false if no browser could be started. */
export type BrowserOpener = (url: string) => Promise<boolean>;

function browserCommand(url: string): [string, string[]] {
  switch (process.platform) {
    case "darwin":
      return ["open", [url]];
    case "win32":
      // Unlike `cmd /c start`, this passes the URL through untouched: cmd
      // would treat the & between query parameters as a command separator.
      return ["rundll32", ["url.dll,FileProtocolHandler", url]];
    default:
      return ["xdg-open", [url]];
  }
}

/** Opens the system browser, never an embedded web view (RFC 8252). */
export const openSystemBrowser: BrowserOpener = (url) =>
  new Promise((resolve) => {
    const [command, args] = browserCommand(url);
    try {
      const child = spawn(command, args, { stdio: "ignore", detached: true });
      child.once("error", () => resolve(false));
      child.once("spawn", () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
