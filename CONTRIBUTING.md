# Contributing

Contributions are welcome.

## How to Develop

Install and build:

```bash
npm install
npm run build
```

You can run the server directly to confirm it starts (it will wait for stdin; Ctrl+C to stop):

```bash
node build/index.js
```

For local development, configure Rollbar through environment variables in your MCP client or a config file. Use `~/.rollbar-mcp.json`, or explicitly select a file with `ROLLBAR_CONFIG_FILE`. Files in the working directory are not loaded automatically—see the README Configuration section.

### Run your local installation from Claude Code

In your Claude Code MCP config (e.g. `.mcp.json`):

```json
{
  "mcpServers": {
    "rollbar": {
      "type": "stdio",
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/rollbar-mcp-server/build/index.js"],
      "env": {
        "ROLLBAR_ACCESS_TOKEN": "<project read/write access token>"
      }
    }
  }
}
```

To use a config file instead, set `"ROLLBAR_CONFIG_FILE": "/path/to/.rollbar-mcp.json"` in `env` (or omit it and leave the environment token variables unset to use `~/.rollbar-mcp.json`). Explicit paths must be absolute or start with `~/`, which is expanded from your home directory. Keep all tokens and the endpoint in the same configuration source. Files support HTTPS endpoints on `rollbar.com` subdomains, `api-staging.rollbardev.com`, and `devNN-moxapi.rollbar.dev` (two digits), plus HTTP(S) on `localhost`, `127.0.0.1` or `::1`. Other custom HTTPS endpoints require environment-only configuration: supply the token and `ROLLBAR_API_BASE` in `env` without setting `ROLLBAR_CONFIG_FILE`. The priority is an explicitly selected file, then environment credentials, then the home file; values from different sources are not combined.

### Run your local installation from your IDE

1. Open **Cursor Settings** (Cmd+, or File → Preferences).
2. Go to **Cursor Settings → Features → MCP** (or search for “MCP”).
3. Edit the MCP config and add a server that runs your local build:

```json
{
  "mcpServers": {
    "rollbar": {
      "type": "stdio",
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/rollbar-mcp-server/build/index.js"],
      "env": {
        "ROLLBAR_ACCESS_TOKEN": "<project read/write access token>"
      }
    }
  }
}
```

Replace `/ABSOLUTE/PATH/TO/rollbar-mcp-server` with the real path to your clone. To use a config file instead, set `"ROLLBAR_CONFIG_FILE": "/path/to/.rollbar-mcp.json"` in `env`. Save and restart Cursor (or reload the window) so the new server is picked up. In a new Agent/Composer chat, the Rollbar tools (e.g. `list-projects`, `get-item-details`) will be available.

### Run your local installation from VS Code

In your `.vscode/mcp.json`:

```json
{
  "servers": {
    "rollbar": {
      "type": "stdio",
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/rollbar-mcp-server/build/index.js"],
      "env": {
        "ROLLBAR_ACCESS_TOKEN": "<project read/write access token>"
      }
    }
  }
}
```

You can use `ROLLBAR_CONFIG_FILE` in `env` instead of `ROLLBAR_ACCESS_TOKEN` for config-file-based setup.

## Testing

### Live item history and comment check

`node tests/e2e/test-item-history.mjs` exercises the built server over stdio: list history, filter it, post one comment, and read it back with the expected author and `via_api` marker. This is an opt-in test that **leaves a comment on the selected item**. Use a staging or dedicated test item. It does not retry the POST.

Build with `npm run build`, then set these environment variables before running the script:

- `ROLLBAR_E2E_CONFIG_FILE`: absolute path to a local MCP config containing `userToken` (read and write scope), and `apiBase` if using staging (for example, `https://api-staging.rollbardev.com/api/1`) or local development. Do not commit this file.
- `ROLLBAR_E2E_PROJECT`: the test project's name or numeric ID.
- `ROLLBAR_E2E_ITEM_ID`: the test item's global ID, not its counter.
- `ROLLBAR_E2E_USER_ID`: the expected token owner's numeric Rollbar user ID.

The regular `npm test` suite uses mocked external API responses and does not post live comments. The live check is intentionally separate from it and from `npm run test:e2e`.

### Inspector and existing end-to-end checks

Test an individual tool with the MCP inspector. List tools:

```bash
npx @modelcontextprotocol/inspector --cli -e ROLLBAR_ACCESS_TOKEN=$TOKEN node build/index.js --method tools/list --debug
```

Call a tool (e.g. `list-projects` or `get-item-details`):

```bash
npx @modelcontextprotocol/inspector --cli -e ROLLBAR_ACCESS_TOKEN=$TOKEN node build/index.js --method tools/call --tool-name list-projects --debug
npx @modelcontextprotocol/inspector --cli -e ROLLBAR_ACCESS_TOKEN=$TOKEN node build/index.js --method tools/call --tool-name get-item-details --tool-arg counter=2455389 --debug
```

Replace `$TOKEN` with your Rollbar access token (or use a config file and set `ROLLBAR_CONFIG_FILE` in the env).

The full e2e suite (`npm run test:e2e`) runs two scripts: the npx-install test (no token needed) and the get-item-details test. If `ROLLBAR_E2E_READ_TOKEN` is not set, the get-item-details test is skipped and the suite still passes. To run that test, set `ROLLBAR_E2E_READ_TOKEN` to a read-scope project access token for a Rollbar project that has items, including an item with counter #8.
