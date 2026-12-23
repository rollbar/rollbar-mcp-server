# rollbar-mcp-server

A Model Context Protocol (MCP) server for [Rollbar](https://rollbar.com).

## Features

This MCP server implements the `stdio` server type, which means your AI tool (e.g. Claude, Cursor) will run it directly; you don't run a separate process or connect over http.

## Configuration

### User access token

To read item history, post comments as yourself, or start, check and refine RCA and Resolve tasks, configure a Rollbar **user-scoped account access token** with `ROLLBAR_USER_ACCESS_TOKEN`, or use a config file:

```json
{ "userToken": "<user access token>" }
```

Use **read** scope for reads, or **read and write** to post comments. The MCP resolves your project through `GET /projects` (read scope), then posts with write scope. Your Rollbar user also needs **view** permission to read history and **comment** permission to post in that project. Project tokens and ordinary account tokens cannot post comments.

`start-rca` and `start-resolve` require **write** scope, the user's **collab** permission on the relevant projects, and AI features enabled for the account. They send the supplied identifiers directly without calling `GET /projects`, so they also work with a write-only user token and accounts with multiple projects. Project tokens and ordinary account-wide tokens cannot start these tasks.

`get-agent-task-status` requires **read** scope and the user's **view** permission on the account and every project in the run. It uses the session ID directly without project discovery. Project tokens and ordinary account-wide tokens cannot read these runs. Configure a personal token with **read and write** scope to both start runs and check their results.

`list-agent-tasks` also requires a personal token with **read** scope and AI features enabled. Supply the project slug and item counter from the item URL. The user must be able to view that project; only runs whose associated projects are all visible to the user are returned.

`send-resolve-feedback` requires **write** scope, **collab** permission on every project in the Resolve run, and AI features enabled for the account. It uses the existing run ID without project discovery. Use a personal token with **read and write** scope to submit feedback and then check progress.

User mode sends every request with the configured user's token, including when per-project tokens are also present. Comment authorship comes from that token; you cannot supply a different author. The backend marks posted comments with `via_api: true` and handles normal subscriptions and notifications.

Configure exactly one of `userToken` or `accountToken` in a file, or one of `ROLLBAR_USER_ACCESS_TOKEN` or `ROLLBAR_ACCOUNT_ACCESS_TOKEN` in the environment. Configuring both token types in the selected source fails at startup. The selected source supplies the entire configuration; credentials and API endpoints are not merged across sources.

Use `list-projects` to find the project name or numeric ID for the tools' `project` argument. It is optional when your user token can see exactly one enabled project. A token supplied only through the legacy `ROLLBAR_ACCESS_TOKEN` setting is not inferred to be a user token; set `ROLLBAR_USER_ACCESS_TOKEN` explicitly for posting comments or starting agent tasks.

### Account access token

Configure a single Rollbar Account Access Token to read and update items across projects in that account. Posting comments requires user mode above:

- `ROLLBAR_ACCOUNT_ACCESS_TOKEN` (env var), or
- `accountToken` (a top-level key in `.rollbar-mcp.json`, alongside `projects`/`token`/`apiBase`)

To create one: in Rollbar, go to your **account settings → Account Access Tokens**, create a new named, enabled token, and choose **read** (or **read and write**, if you plan to use `update-item`) scope. Copy the full generated secret right away, Rollbar only shows it once, and store it securely (a secrets manager or your shell's env config, not committed to source control).

```json
{
  "accountToken": "acct_tok_abc123"
}
```

If you want tighter controls on some projects, give the account token read scope so you can read every project, then explicitly list the few projects that need `update-item` with their own read+write project tokens. Those override the account token for that project only, per the precedence rule below (explicit project token always wins).

```json
{
  "accountToken": "acct_tok_abc123",
  "projects": [
    { "name": "backend", "token": "tok_backend_readwrite" }
  ]
}
```

Project-token configs are completely unchanged by this feature: if you don't set an account token, nothing about existing single- or multi-project setups behaves any differently. The two modes can also coexist: if a `project` name matches an explicitly configured project that has its own token, that project's own token is always used for that project, even when an account token is also present.

### Per-project configuration for more secure access

**Single Project: Environment variable**

- `ROLLBAR_ACCESS_TOKEN`: access token for your Rollbar project.
- `ROLLBAR_API_BASE` (optional): override the API base URL (defaults to `https://api.rollbar.com/api/1`).

**Multiple Project: Config file**

Create `~/.rollbar-mcp.json` in your home directory, or set `ROLLBAR_CONFIG_FILE` in your MCP client configuration to explicitly select a file. Use an absolute path or a path starting with `~/`, which the server expands from your home directory. Other relative paths are rejected. A checked-in template is available at `rollbar-mcp-example.json`; copy it to your selected location and fill in your tokens. Keep files containing real tokens out of source control.

Single project shorthand:

```json
{ "token": "tok_abc123" }
```

Multiple projects:

```json
{
  "projects": [
    { "name": "backend",  "token": "tok_abc123" },
    { "name": "frontend", "token": "tok_xyz789" }
  ]
}
```

Configuration priority:

1. File explicitly selected by `ROLLBAR_CONFIG_FILE`
2. `ROLLBAR_ACCESS_TOKEN`, `ROLLBAR_ACCOUNT_ACCESS_TOKEN`, or `ROLLBAR_USER_ACCESS_TOKEN` environment variable, with optional `ROLLBAR_API_BASE`
3. `~/.rollbar-mcp.json` in the home directory

The server does not automatically load `.env` or `.rollbar-mcp.json` from the working directory. Configure environment variables in your MCP client, or explicitly select a configuration file. Environment configuration takes precedence over the home file when at least one token variable is non-blank. It uses `ROLLBAR_API_BASE` or the default API endpoint, never the endpoint from the home file. If an explicitly selected file is missing or a selected configuration is invalid, the server exits instead of falling back to another source. At startup, the server prints a warning to stderr naming any file or environment variables it ignored; it never prints their values.

In files, `apiBase` accepts HTTPS on `rollbar.com` subdomains, `api-staging.rollbardev.com`, and `devNN-moxapi.rollbar.dev` (where `NN` is two digits). Files and environment configuration also accept HTTP or HTTPS on `localhost`, `127.0.0.1` and `::1` for local development. For any other custom HTTPS endpoint, configure both the token and `ROLLBAR_API_BASE` through the MCP client environment, without setting `ROLLBAR_CONFIG_FILE`. Environment credentials take precedence even if a home configuration file exists. API base URLs cannot contain credentials, query parameters or fragments.

Required scopes:

- Read-only tools (`get-item-details`, `get-deployments`, `get-version`, `get-top-items`, `list-items`, `get-replay`, `list-projects`, `list-occurrences`, `list-item-events`, `get-metrics`) work with a **read**-scope account or user token, subject to project permissions. `get-metrics` also requires the account's Advanced package.
- `update-item` requires an account token with **both read and write** scope: every account-token call resolves the target project via `GET /projects` first (read), then makes the `PATCH` request (write). A write-only token will fail at the project-resolution step before ever reaching the update.
- As with project tokens, prefer a read-scope token unless you specifically need `update-item`.
- `post-item-comment` requires a **user** token with **read and write** scope and project **comment** permission.
- `start-rca` and `start-resolve` require a **user-scoped account** token with **write** scope and **collab** permission on the task's projects. They do not require project discovery.
- `get-agent-task-status` requires a **user-scoped account** token with **read** scope and **view** permission on the account and every project in the run. It does not require project discovery.
- `send-resolve-feedback` requires a **user-scoped account** token with **write** scope, **collab** permission on every project in the Resolve run, and AI features enabled. It does not require project discovery.

If the server detects only `ROLLBAR_ACCESS_TOKEN` is set (no explicit account token), it makes a one-time, cached check against `GET /projects` to see whether that token is actually an account token; if so, account mode activates automatically. A single project-scoped token continues to work exactly as before.

### Tools

`list-projects()`: See which Rollbar projects this server can talk to. If you're using a single project token, this just confirms the one project you've configured. If you're using an account token that can reach multiple projects, this is how you find the project name or id to pass into the other tools' `project` parameter.

`get-item-details(counter, max_tokens?, project?)`: Get the full picture on a single Rollbar item: its details plus its most recent occurrence, so you don't have to look up the item and then separately fetch the latest error. Give it the item's counter (the number you see in the Rollbar UI).

`max_tokens` (default 20000) caps how large the occurrence data in the response can get. Some occurrences carry a lot of detail (long stack traces, request data), so this keeps a single item lookup from ballooning the response. Optional `project` selects which project to use, by configured name or by real project name/id in account-token mode. Example prompt: `Diagnose the root cause of Rollbar item #123456`

`get-deployments(limit, project?)`: List recent deploys for a project, so you can line up when a deploy went out against when errors started or stopped happening. Optional `project` when multiple projects are configured or in account-token mode. Example prompt: `List the last 5 deployments` or `Are there any failed deployments?`

`get-version(version, environment, project?)`: Look up how a specific version (like a git SHA) has performed in an environment, including when it first and last showed up in occurrences. Useful for checking whether a particular release introduced or fixed an issue. Optional `project` when multiple projects are configured or in account-token mode.

`get-top-items(environment, project?)`: See what's actually breaking right now. Returns the items with the most occurrences in the last 24 hours for the given environment, so you can triage what to look at first instead of scanning the full item list. Optional `project` when multiple projects are configured or in account-token mode.

`list-items(status?, level?, environment?, page?, limit?, query?, project?)`: Search and filter Rollbar items instead of pulling the whole list. Filter by `status` (default `active`, so resolved and muted items stay out of your way), `level`, and `environment`, or search by `query` text. Use `page` and `limit` to control how much comes back at once. Optional `project` when multiple projects are configured or in account-token mode.

`get-metrics(table, start_time?, end_time?, granularity?, timezone?, filters?, group_by?, aggregates?, sort?, limit?, offset?, project?)`: Answer "how many, and broken down by what" questions in one or more projects with the Rollbar Metrics API, which requires the account's Advanced package. Other accounts get a 403. `table` chooses what to count:

- `occurrences` (`POST /api/1/metrics/occurrences`): errors and messages. For example, daily error counts per item, which browsers or code versions an error hits, how many distinct users it affected, or which projects log a given message.
- `traces` (`POST /api/1/metrics/traces`, which Rollbar's public API docs don't list yet): session replays and their telemetry, which are stored as OpenTelemetry spans. For example, how many replays were recorded each day, which sessions or users have replays, what triggered them, or how long they ran.

Both tables take the same parameters and return the same result shape.

`start_time` and `end_time` are Unix seconds. Leave out `start_time` to start at the account's data retention boundary, and leave out `end_time` for no upper bound. With `granularity` (`second` through `year`), rows are bucketed into one timepoint per period, in `timezone` (default UTC). Without it, everything comes back in a single timepoint. `filters` must all match. Each filter takes a `field`, an `operator` (`eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `like`, `ilike`, `is_null`, `not_null`), `values`, and, for key/value columns like `request_headers`, `customs` or `attributes`, a `key`. `aggregates` take a `field`, a `function` (`count_all`, `count_distinct`, `max`, `min`, `sum`, `topk`, `quantiles`, `array`, `json_array_length`), an `alias`, an optional `key`, and optional string `parameters`. Each alias must be unique and can't reuse a field the row already has: a `group_by` column, the count, or `project_slug` when grouping by `project_id`. On `traces`, an alias also can't be `session_id`, `trace_id`, `span_id` or `parent_span_id`, since the API formats values under those names as hex IDs. `sort` is a list of `{ field, order }` in priority order. The default order is timestamp ascending, so sort by `occurrence_count` descending for top-N questions.

`topk` returns the most frequent values first, each as `{ value, count, count_error }`. Its `parameters` are how many values to return (default 10) and an optional load factor (default 3), which trades memory for accuracy. Values come back as strings, and `count_error` is how far `count` may overstate the true count, 0 when it's exact.

A `key` names one entry and is taken literally, dots included, so pass attribute names as they are, such as `"key": "rollbar.replay.id"`. The tool escapes the dots, which the API would otherwise read as the start of a JSON path. The API matches keys case-insensitively, and an `_` in a key matches any one character. To read a value inside an entry that holds JSON, add a `path`: `{ "key": "timings", "path": "execution_duration" }` reads `$.execution_duration` from the `timings` entry. A `path` that starts with `$.` works too.

The result is `{ timepoints: [{ timestamp, rows }], last_timestamp, row_count }`. Each row is a flat object holding its `group_by` columns, aggregate aliases, and its count, `occurrence_count` or `span_count`. Rows also include `project_slug` when grouped by `project_id`. `last_timestamp` is the newest timestamp among the returned rows (with `granularity`, the newest timepoint's), or `null` when nothing matched. The API returns every matching row when no limit is given, so this tool always sends `limit` (default 100, max 1000). When a page is full, the result includes `next_offset` to pass as `offset`. A result over 80,000 characters (about 20,000 tokens) returns an error instead. The error says about how many rows would fit, or, when a single row is over the limit (a large `array` aggregate can do that), that a lower `limit` won't help.

`project` chooses which projects to query; a `project_id` filter is rejected. With an account or user token, omit `project` to query every project the token can read, or pass a name or id, or a list of them, to query only those. Group by `project_id` to see which project each row came from. A broad search across every project, such as a `message_body` `like` filter, can be slow, so narrow the time range for those. A project token only reaches its own project, so with project tokens each call queries one project: name it, or omit `project` when only one is configured. A list of several projects returns an error in that mode, since each token would need its own request and percentiles from separate requests can't be combined. If you configure project tokens alongside an account token, a configured project name works on its own, with its project token. A list is one request on the account token, though, so name each project in a list by its Rollbar name or id.

Daily occurrences per item in production, with the number of people affected:

```json
{ "table": "occurrences", "project": "Backend", "start_time": 1761955200, "granularity": "day", "filters": [{ "field": "environment", "operator": "eq", "values": ["production"] }], "group_by": ["item_counter"], "aggregates": [{ "field": "person_id", "function": "count_distinct", "alias": "people" }], "sort": [{ "field": "occurrence_count", "order": "desc" }], "limit": 20 }
```

Which projects logged a message since `start_time`, across every project the token can read:

```json
{ "table": "occurrences", "start_time": 1761955200, "filters": [{ "field": "message_body", "operator": "like", "values": ["%Successfully deleted%"] }], "group_by": ["project_id", "item_counter"], "sort": [{ "field": "occurrence_count", "order": "desc" }] }
```

The `traces` columns are `project_id`, `environment`, `name`, `kind`, `session_id`, `trace_id`, `span_id`, `start_time`, `duration` (nanoseconds), the key/value columns `attributes` and `events_attributes`, and the event columns `events_name`, `events_time`, `events_attributes_name` and `events_attributes_value`. IDs come back as hex strings when you group by them, and filters take hex strings. An aggregate over an ID column, such as `array` or `topk`, returns decimal strings instead, which don't work as filter values, so group by the ID column when you need IDs to pass on. The time range and `granularity` apply to `start_time`. `parent_id` isn't available: the backend rejects it.

Replay recordings are spans named `rrweb-replay-recording`, and their telemetry spans are named `rollbar-telemetry`. Both carry the replay's ID in the `rollbar.replay.id` attribute and share a `session_id`. Replay spans also carry attributes such as `rollbar.replay.trigger.type`, `rollbar.replay.url.full`, `rollbar.occurrence.uuids`, `user.id`, `user.email`, `user_agent.original` and `client.address`, so results can include personal data.

A few things work differently for `traces`:

- `span_count` can't be a sort field. Add a `count_all` aggregate with an alias and sort on that.
- Rows can't be grouped by an attribute. To count spans per attribute value, use `topk` on the attribute. To see an attribute's values per session, group by `session_id` (or `trace_id`, `span_id`) and use `count_distinct` or `array` on it. `array` repeats a value once per span.
- An aggregate on an event column, other than `array`, counts once per span event. That also inflates `span_count` and every other aggregate in the same query, so query event columns on their own.
- A replay's recording is stored in its span events and can run to several megabytes, well over the size limit. Use `get-replay` to read a replay.

The 10 most recent replays, with the session, environment and replay IDs that `get-replay` takes:

```json
{ "table": "traces", "project": "Frontend", "filters": [{ "field": "name", "operator": "eq", "values": ["rrweb-replay-recording"] }], "group_by": ["session_id", "environment"], "aggregates": [{ "field": "attributes", "key": "rollbar.replay.id", "function": "array", "alias": "replay_ids" }, { "field": "start_time", "function": "min", "alias": "first_start" }], "sort": [{ "field": "first_start", "order": "desc" }], "limit": 10 }
```

Replays and sessions per day:

```json
{ "table": "traces", "project": "Frontend", "start_time": 1761955200, "granularity": "day", "filters": [{ "field": "name", "operator": "eq", "values": ["rrweb-replay-recording"] }], "aggregates": [{ "field": "attributes", "key": "rollbar.replay.id", "function": "count_distinct", "alias": "replays" }, { "field": "session_id", "function": "count_distinct", "alias": "sessions" }] }
```

What triggered replays, with a count for each trigger type:

```json
{ "table": "traces", "project": "Frontend", "filters": [{ "field": "name", "operator": "eq", "values": ["rrweb-replay-recording"] }], "aggregates": [{ "field": "attributes", "key": "rollbar.replay.trigger.type", "function": "topk", "parameters": ["5"], "alias": "triggers" }] }
```

`list-occurrences(counter, limit?, page?, last_id?, max_tokens?, project?)`: Look up the actual occurrences behind a Rollbar item, not just the item summary. Give it the item's counter and it returns the individual instances, each with its own timestamp, environment, and error detail.

Use `limit` to control how many occurrences come back (default 3, max 100), and `page` or `last_id` to move through more of them. `last_id` is cursor-based pagination: pass the `id` of the last occurrence you got back, and you'll get the next batch after it. We added this because plain page numbers can skip or repeat results if occurrences shift around between calls, and `last_id` doesn't have that problem, so use it when you're paging through a lot of occurrences. If you pass both, `last_id` wins. Occurrences within a page are always ordered by timestamp (newest first), so the last one you see is reliably the right one to hand back as `last_id`.

Occurrence data can get big fast, especially for errors with large stack traces or request payloads. `max_tokens` (default 20000, minimum 100) caps roughly how large the whole response can get, in about `max_tokens * 4` characters. We built this because without a cap, a handful of occurrences could blow way past what fits in a conversation. Every occurrence you asked for still shows up in the response, though. Instead of dropping any of them to stay under budget, the tool shrinks the biggest ones down step by step, keeping the most useful fields (level, environment, exception message, and similar) for as long as it can before falling back to just an id and timestamp. A top-level `_truncation` field tells you when this happened. If your `limit` and `max_tokens` genuinely can't fit even a minimal version of every occurrence, you'll get a clear error telling you to lower `limit` or raise `max_tokens`, instead of a silently incomplete page.

Some Rollbar items are actually groups of several items bundled together. Rollbar's public API can't correctly list occurrences for these yet, so calling this tool on a group item returns an explicit `group_item_not_supported` message saying so, instead of quietly showing you an empty list that looks like the item has no occurrences at all.

Optional `project` when multiple projects are configured. Example prompt: `Show me the last 3 occurrences of item #24265`

`list-item-events(item_id?, counter?, type?, page?, limit?, project?)`: Read item history, including system events, oldest first. Provide exactly one of the global `item_id` or the project-local `counter` shown in Rollbar. `page` defaults to 1; `limit` defaults to 20 and accepts 1–5000. The result is `{ events, page, total_count }`, where the count reflects the filters. Empty pages are valid. Pages and event details are returned intact; lower `limit` for smaller responses.

Set `type` to an array of any of these values, or omit it for all available types:

| Type | Additional event fields |
| --- | --- |
| `item_comment` | `text`, `via_api` |
| `item_level_history` | `level` |
| `item_status_history` | `status`, `comment`, and available resolution/deploy details |
| `item_snooze_history` | `snooze_type`, `snooze_status`, expiration thresholds |
| `item_assigned_user_history` | `assigned_user_id` |
| `item_assigned_team_history` | `assigned_team_id` |
| `item_title_history` | `title`, `occurrence_id` |
| `item_group_history` | `action`, `item_counters`, `count` |
| `item_merge_history` | `action`, `group_item_counter` |

All events include `id`, `type`, `item_id`, `user_id`, `username`, and `timestamp`; author fields may be null. Ordering is by timestamp, then type, then ID, ascending. Different event types can have the same ID; identify an event by `(type, id)`. Resolve notes appear in `item_status_history.comment`, so include that type when looking for resolution context. The history endpoint has no cursor, date, text, or author filter. Snooze history is omitted when unavailable for the account; explicitly requesting it then returns a permission error.

Example `list-item-events` arguments:

```json
{ "project": "Backend", "counter": 42, "type": ["item_comment", "item_status_history"], "page": 1, "limit": 20 }
```

`post-item-comment(item_id?, counter?, comment, project?)`: Add a comment using the connected user's identity. Provide exactly one item identifier and nonblank `comment` text. It returns the created comment with `id`, `type: "comment"`, `source: "comment"`, `item_id`, `user_id`, `username`, `timestamp`, `text`, and `via_api: true`. Read it back with `list-item-events` filtered to `item_comment`.

```json
{ "project": "Backend", "counter": 42, "comment": "Investigated the regression; the fix is in PR #123." }
```

The backend caps the full serialized stored comment data at **65,535 bytes**, including author metadata and JSON escaping. This is not a character limit or a text-only byte limit. The MCP sends the text unchanged and reports a backend size error instead of truncating it. It does not retry failed posts: an uncertain result may already have created the comment. Inspect history before retrying.

Both tools preserve backend errors. Common failures are invalid arguments (400/422), authentication (401), scope/project permissions or unavailable snooze history (403), an item outside the selected project or not found (404), and comment size (413). Posting requires JSON (415); the tool supplies that content type. The server rejects posting without configured user credentials before making any HTTP call.

`get-replay(environment, sessionId, replayId, delivery?, project?)`: Fetch a session replay's metadata and payload for a specific session, so you can see what a user actually did leading up to an error.

By default (`delivery="file"`), the replay JSON is written to a temp file on disk and the tool returns the file path. This works everywhere, but the file sticks around until you clean it up yourself. Set `delivery="resource"` instead to get back a `rollbar://` link that MCP-aware clients can read directly, with no file left behind. If you're set up for multiple projects, pass `project`: the link then names the project, so it can be read. A link without a project can only be read while the server talks to a single project.

Optional `project` when multiple projects are configured or in account-token mode. Example prompt: `Fetch the replay 789 from session abc in staging`.

`update-item(itemId, status?, level?, title?, assignedUserId?, resolvedInVersion?, snoozed?, teamId?, project?)`: Change an item's status, level, title, assignee, resolved version, snooze state, or owning team, so you can act on an item directly instead of switching to the Rollbar UI.

This needs write access: a project token with `write` scope, or an account/user token with both `read` and `write` scope, subject to the user's permissions. A read-only token will fail here. Optional `project` when multiple projects are configured or in account-token mode. Example prompt: `Mark Rollbar item #123456 as resolved` or `Assign item #123456 to user ID 789`.

#### Start RCA and Resolve

`start-rca`: Start an asynchronous root cause analysis through `POST /agent_tasks/rca` using exactly one of these forms:

- `project_slug` and `item_counter`: The project slug and positive integer item number visible in the item URL. Rollbar selects the item's **latest occurrence at kickoff**.
- `source_occurrence_id`: An **occurrence ID** supplied as a **string**, not an item ID or counter. Pass decimal or hexadecimal IDs unchanged; converting them to JavaScript numbers can lose precision.

Do not mix these forms or supply only one of the item fields. Both forms accept optional `continue_with_resolve`, which defaults to `false`; set it to `true` to request Resolve after RCA. The token's user needs **collab** access to the source project and any correlated projects, and the account must have **AI features enabled**.

Example `start-rca` arguments:

```json
{ "project_slug": "example-project", "item_counter": 27024, "continue_with_resolve": false }
```

Or, for a specific occurrence:

```json
{ "source_occurrence_id": "123456789", "continue_with_resolve": false }
```

The updated RCA endpoint returns the selected occurrence, including when started by item:

```json
{ "task_session_id": "<new RCA session ID>", "source_occurrence_id": "123456789" }
```

For compatibility with older API deployments, occurrence-ID starts also accept a response containing only `task_session_id`. Item-based starts require the selected `source_occurrence_id` in the response.

`start-resolve(rca_task_session_id, initial_instructions?)`: Start Resolve through `POST /agent_tasks/resolve` using the session ID of a suitable **completed RCA run in the same account**. Optional `initial_instructions` extends the normal Resolve work, accepts up to **4,000 Unicode characters**, and is sent unchanged, including whitespace. An empty string is allowed.

Example `start-resolve` arguments, after that RCA run has completed:

```json
{
  "rca_task_session_id": "<session ID returned by start-rca>",
  "initial_instructions": "Use approach B and add a regression test."
}
```

Both tools return JSON text containing `task_session_id`; `start-rca` also preserves `source_occurrence_id` when returned by the API. Use `task_session_id` with `get-agent-task-status`. A successful start does not return the analysis or wait for completion. Neither tool takes the general `project` argument: RCA accepts `project_slug` with `item_counter` or an occurrence ID, while Resolve uses the RCA session. The backend resolves these identifiers and checks the connected user's permissions.

Starting tasks consumes credits. Both tools are non-idempotent writes and do not retry failures automatically. If a response is lost, check the task state in Rollbar before retrying. Backend error messages are preserved, including invalid or mixed identifiers (400), authentication/permissions or disabled AI features (401/403), unknown projects/items or unavailable RCA runs (404), active-task conflicts (409), and items without a usable occurrence or other service validation failures (422).

#### Find RCA and Resolve runs for an item

`list-agent-tasks(project_slug, item_counter, limit?, offset?)`: Read runs through `GET /agent_tasks` using the project slug and item number visible in the item URL. Both identifiers are required; `item_counter` is an integer from 1 to 4,294,967,295, not the global item ID. This is a read-only, idempotent tool with no general `project` argument or project discovery request.

Example arguments:

```json
{ "project_slug": "example-project", "item_counter": 27024 }
```

The result is JSON text such as:

```json
{
  "tasks": [
    { "task_session_id": "8f4c2a...", "agent_type": "resolve", "status": "finished", "date_created": 1794910000 },
    { "task_session_id": "7d3b1e...", "agent_type": "rca", "status": "finished", "date_created": 1794909000 }
  ],
  "next_offset": null
}
```

Runs are ordered newest first; `date_created` is a Unix timestamp in **seconds**. Expired runs are omitted. A valid item with no visible runs returns an empty `tasks` array. Use any returned `task_session_id` with `get-agent-task-status`, or a **Resolve** run's ID with `send-resolve-feedback` (which requires write scope and collab access).

Each call reads one page. Optional `limit` is 1–100 (default 50) and `offset` is 0–4,294,967,295 (default 0). Supply the response's `next_offset` as `offset` to continue; stop when it is `null` or absent. Permission filtering can produce a short or **empty page with a non-null `next_offset`**, so the length of `tasks` does not determine whether more pages exist. All additional result fields are preserved.

The account needs AI features enabled, and the personal read token's user must be able to view the item's project and every project associated with a returned run. Invalid identifiers or pagination produce **400**, access or feature denial **403**, and an unknown project or item in the token's account **404**. Backend errors are reported as tool errors.

#### Check RCA and Resolve status

`get-agent-task-status(task_session_id)`: Read an RCA or Resolve run through `GET /agent_tasks/{task_session_id}`. Supply the session ID returned by `start-rca`, `start-resolve` or `list-agent-tasks`, as a nonblank string. This is a read-only, idempotent tool with no `project` argument. It makes one request per call; call it again later to poll for completion.

Example arguments:

```json
{ "task_session_id": "<session ID returned when the run started>" }
```

The response is JSON text containing `task_session_id`, `agent_type` (`rca` or `resolve`) and `status` (`queued`, `running`, `blocked`, `canceling`, `finished`, `failed` or `canceled`). Results are absent until the run finishes. A finished RCA exposes `rca_results.results.root_cause` when available; a finished Resolve exposes `resolve_results.pull_request_url`. Finished result fields can be `null` when no output was recorded. A failed run may include `failure_reason` with `agent_failure_code` and/or `message`. All additional result fields are preserved.

The backend requires a personal account token with **read** scope, **view** access to the account and every project in the run, and AI features enabled for the account. A **403** indicates insufficient scope/access or disabled AI features. A **404** covers unknown, expired or other-account runs. Backend errors are returned as tool errors, not as run statuses.

#### Refine a Resolve run with feedback

`send-resolve-feedback(task_session_id, content)`: Send feedback through `POST /agent_tasks/{task_session_id}/feedback` to refine an existing Resolve pull request. Supply the **Resolve run's session ID** and a **nonblank string**. Surrounding whitespace is trimmed; internal whitespace and line breaks are preserved.

Example arguments:

```json
{
  "task_session_id": "<existing Resolve run ID>",
  "content": "Use approach B and cover the retry path."
}
```

The response is JSON text containing `{ "task_session_id": "<same Resolve run ID>", "feedback_id": "<feedback entry ID>" }`. The continuation uses the **same run**, so call `get-agent-task-status` with that session ID to follow its progress. This tool submits feedback once; it does not wait for completion or poll. The backend determines whether the run can accept feedback and requires the token's user to have **collab** access to **every project** in the run, plus AI features enabled for the account.

Feedback can consume credits and update the existing pull request. This is a non-idempotent write with no automatic retries. Backend errors are preserved, including invalid content (400), authentication/access or disabled AI features (401/403), unavailable Resolve runs (404), duplicate continuations (409), ineligible runs/PRs or insufficient credits (422), and service unavailability (503). If the outcome is uncertain, check the run's status before retrying.

## How to Use

### Claude Code

Configure your `.mcp.json` as follows.

Using an environment variable (single project):

```json
{
  "mcpServers": {
    "rollbar": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@rollbar/mcp-server@latest"],
      "env": {
        "ROLLBAR_ACCESS_TOKEN": "<project read/write access token>"
      }
    }
  }
}
```

Optionally include `ROLLBAR_API_BASE` in the `env` block to target a non-production API endpoint.

Using an account access token (every project on the account, no per-project tokens needed):

```json
{
  "mcpServers": {
    "rollbar": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@rollbar/mcp-server@latest"],
      "env": {
        "ROLLBAR_ACCOUNT_ACCESS_TOKEN": "<account access token>"
      }
    }
  }
}
```

Using a config file (single or multiple projects):

```json
{
  "mcpServers": {
    "rollbar": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@rollbar/mcp-server@latest"],
      "env": {
        "ROLLBAR_CONFIG_FILE": "/path/to/.rollbar-mcp.json"
      }
    }
  }
}
```


### Codex CLI

Add to your `~/.codex/config.toml`:

```toml
[mcp_servers.rollbar]
command = "npx"
args = ["-y", "@rollbar/mcp-server@latest"]
env = { "ROLLBAR_ACCESS_TOKEN" = "<project read/write access token>" }
```

Or with a config file:

```toml
[mcp_servers.rollbar]
command = "npx"
args = ["-y", "@rollbar/mcp-server@latest"]
env = { "ROLLBAR_CONFIG_FILE" = "/path/to/.rollbar-mcp.json" }
```


### Junie

Configure your `.junie/mcp/mcp.json` as follows (env var or `ROLLBAR_CONFIG_FILE` for config file):

```json
{
  "mcpServers": {
    "rollbar": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@rollbar/mcp-server@latest"],
      "env": {
        "ROLLBAR_ACCESS_TOKEN": "<project read/write access token>"
      }
    }
  }
}
```


### Cursor

Configure Cursor’s MCP servers (Cursor Settings → Features → MCP, or search for “MCP” in settings). Use either an environment variable or a config file.

With an environment variable (single project):

```json
{
  "mcpServers": {
    "rollbar": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@rollbar/mcp-server@latest"],
      "env": {
        "ROLLBAR_ACCESS_TOKEN": "<project read/write access token>"
      }
    }
  }
}
```

With a config file (single or multiple projects):

```json
{
  "mcpServers": {
    "rollbar": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@rollbar/mcp-server@latest"],
      "env": {
        "ROLLBAR_CONFIG_FILE": "/path/to/.rollbar-mcp.json"
      }
    }
  }
}
```

Restart Cursor (or reload the window) after changing MCP settings. To use a local build instead of npx, see CONTRIBUTING.md.

### VS Code (including GitHub Copilot)

Configure your `.vscode/mcp.json` as follows (env var or `ROLLBAR_CONFIG_FILE` for config file):

```json
{
  "servers": {
    "rollbar": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@rollbar/mcp-server@latest"],
      "env": {
        "ROLLBAR_ACCESS_TOKEN": "<project read/write access token>"
      }
    }
  }
}
```

Or using a local development installation, see CONTRIBUTING.md.

This is the same file GitHub Copilot's agent mode reads in VS Code. Put it in `.vscode/mcp.json` to share the server with everyone on the repo, or in your user-profile `mcp.json` (**Command Palette → MCP: Open User Configuration**) to keep your token out of the repository. After saving, start the server with **MCP: List Servers → rollbar → Start**, then pick the tools via the 🛠️ icon in the Copilot Chat agent-mode toolbar.

### GitHub Copilot CLI

Add to `~/.copilot/mcp-config.json`. Note that Copilot CLI uses `mcpServers` (not VS Code's `servers`) and spells the stdio transport as `"type": "local"`:

```json
{
  "mcpServers": {
    "rollbar": {
      "type": "local",
      "command": "npx",
      "args": ["-y", "@rollbar/mcp-server@latest"],
      "env": {
        "ROLLBAR_ACCESS_TOKEN": "<project read/write access token>"
      },
      "tools": ["*"]
    }
  }
}
```

Or with a config file, swap the `env` block for `ROLLBAR_CONFIG_FILE`:

```json
{
  "mcpServers": {
    "rollbar": {
      "type": "local",
      "command": "npx",
      "args": ["-y", "@rollbar/mcp-server@latest"],
      "env": {
        "ROLLBAR_CONFIG_FILE": "/path/to/.rollbar-mcp.json"
      },
      "tools": ["*"]
    }
  }
}
```

`tools: ["*"]` enables every Rollbar tool; narrow it to specific tool names if you'd rather opt in explicitly. To scope the server to one repository instead of your whole account, put the same JSON in `.mcp.json` or `.github/mcp.json` at the repo root — Copilot CLI loads project-level config only after you confirm folder trust on first launch, and project definitions take precedence over `~/.copilot/mcp-config.json`.

Run `/mcp` inside an interactive session (or `copilot mcp list` from your shell) to confirm the server is connected.
