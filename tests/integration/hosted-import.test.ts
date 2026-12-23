import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

// moxapi loads the hosted entry into its own process, so loading it must do
// nothing: no .env, no config, no global fetch dispatcher, no exit. Runs the
// build, as moxapi would, in a child process with nothing configured.
describe("importing @rollbar/mcp-server/hosted", () => {
  it("has no side effects, and CommonJS can require() it", async () => {
    const repo = fileURLToPath(new URL("../..", import.meta.url));
    const dir = await mkdtemp(path.join(tmpdir(), "rollbar-hosted-import-"));
    try {
      // A .env nothing should load, and a proxy the stdio server would install.
      await writeFile(
        path.join(dir, ".env"),
        "ROLLBAR_ACCESS_TOKEN=from-dotenv\n",
      );
      const script = path.join(dir, "load.cjs");
      await writeFile(
        script,
        `
const undici = require(require.resolve("undici", { paths: [${JSON.stringify(repo)}] }));
const dispatcher = undici.getGlobalDispatcher();
const entry = ${JSON.stringify(path.join(repo, "build", "hosted.js"))};
// require(), never import(): moxapi loads it from CommonJS, which a Node
// without require(esm) can't do, and this test must then fail.
const hosted = require(entry);
console.log(JSON.stringify({
  exports: Object.keys(hosted).filter((name) => name !== "default").sort(),
  sameDispatcher: undici.getGlobalDispatcher() === dispatcher,
  token: process.env.ROLLBAR_ACCESS_TOKEN ?? null,
}));
`,
      );
      const env: NodeJS.ProcessEnv = { PATH: process.env.PATH };
      env.HTTPS_PROXY = "http://127.0.0.1:9";
      env.HOME = dir;

      const { stdout, stderr } = await promisify(execFile)(
        process.execPath,
        [script],
        { cwd: dir, env },
      );

      expect(stderr).toBe("");
      expect(JSON.parse(stdout)).toEqual({
        exports: [
          "TOOL_SCOPES",
          "callerFromAuthInfo",
          "createHostedHandler",
          "createHostedServer",
        ],
        sameDispatcher: true,
        token: null,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
