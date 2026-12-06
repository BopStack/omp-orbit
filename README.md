# omp-orbit

An [Oh My Pi](https://github.com/can1357/oh-my-pi) extension for [Orbit](https://orbit.bop.lat) (tasks, docs, databases). It gives agents:

- one `orbit` tool: every Orbit MCP tool is an `op` (parity with the Orbit MCP, like omp's `github` tool multiplexes its ops);
- one `orbit://` internal URL scheme: read-only rendered views (like `issue://` and `pr://`).

Token authentication only. No OAuth, no chat ops, no `orbit://` writes, no REST `/api/v1`.

## Install

```sh
bun install
```

Then load the extension into omp, either by adding `src/extension.ts` to the `extensions` list in your omp configuration, or with `omp plugin link` from this directory.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `ORBIT_TOKEN` | (none, required) | Orbit API token, sent as `Authorization: Bearer`. |
| `ORBIT_URL` | `https://orbit.bop.lat` | Server base URL. `http://` is only allowed for `localhost`, `127.0.0.1` and `[::1]`. Any query, fragment or trailing slash is dropped, so `/mcp` is appended to the origin and path. |

The process environment wins. Without `ORBIT_TOKEN` there, the extension reads the nearest `.env` from the session directory upward (the directory itself, its parent, and so on) that defines a non-empty `ORBIT_TOKEN`. `ORBIT_URL` is read from that same file, or defaults. The token is never printed in errors, tool results or `orbit://` content.

Copy `.env.example` to `.env` and fill it in. `.env` is gitignored.

## The `orbit` tool

Select the op with `op`. `op: "help"` works offline: without `about` it lists every op with its required params and tier; with `about: "<op>"` it prints that op's description, input schema and annotations.

Only the params an op declares are sent. An undeclared param, or a missing required one, fails before any request. `task_id` accepts the UUID or the identifier (`BOPSTACK-10`). `update_*`, `delete_task` and `update_doc` need `expected_version` from the matching `get_*`. List ops page with `cursor`.

| Op | Tier | Required params |
| --- | --- | --- |
| `create_comment` | write | task_id, body |
| `create_database` | write | - |
| `create_database_link` | write | database_id, host_page_id |
| `create_database_property` | write | database_id, name, type |
| `create_database_row` | write | database_id |
| `create_database_view` | write | database_id, name |
| `create_doc` | write | - |
| `create_project` | write | name, key |
| `create_task` | write | project_id, status_id, title |
| `delete_database_link` | destructive | database_id, link_id |
| `delete_database_property` | destructive | database_id, property |
| `delete_database_view` | destructive | database_id, view_id |
| `delete_task` | destructive | task_id, expected_version |
| `get_database` | read | database_id |
| `get_doc` | read | page_id |
| `get_me` | read | - |
| `get_task` | read | task_id |
| `list_comments` | read | task_id |
| `list_cycles` | read | project_id |
| `list_database_views` | read | database_id |
| `list_docs` | read | - |
| `list_labels` | read | project_id |
| `list_members` | read | - |
| `list_milestones` | read | project_id |
| `list_projects` | read | - |
| `list_task_statuses` | read | project_id |
| `list_tasks` | read | - |
| `query_database` | read | database_id |
| `trash_database_rows` | destructive | database_id, row_ids |
| `update_database_property` | destructive | database_id, property |
| `update_database_row` | destructive | database_id, row_id |
| `update_database_view` | destructive | database_id, view_id |
| `update_doc` | destructive | page_id, expected_version |
| `update_task` | destructive | task_id, expected_version |

The table mirrors `src/catalog.ts`. After `bun run catalog:sync` adds or removes ops, update this table by hand.

## `orbit://` views

Read-only, rendered as markdown. Each view that has more results ends with a `Next page: orbit://...` line.

- `orbit://` — index of these forms (no network)
- `orbit://me` — user, workspace, token name, scopes, approved project count
- `orbit://projects` — `key | name | id` table
- `orbit://tasks?project=<KEY|id>&query=&limit=&cursor=&milestone=&cycle=&parent=` — list (`limit` 1..100, default 30; `project` matches a key case-insensitively or an id)
- `orbit://task/<IDENT|uuid>`, or shorthand `orbit://<IDENT>` — one task with its comments; `?comments=0` hides comments
- `orbit://docs?project=<KEY|id>` — doc tree, each line linking `orbit://doc/<id>` (databases link `orbit://db/<id>`)
- `orbit://doc/<id>` — one doc with its markdown
- `orbit://db/<id>` — schema: properties (name, type, options), views, row count
- `orbit://db/<id>/rows?view=&limit=&cursor=` — rows (`limit` 1..100, default 50)

## Approval tiers

Each call is classified from the op's catalog annotations:

- `read` — `readOnlyHint` ops and `help`. Runs without a prompt.
- `write` — changes data but is not destructive.
- `destructive` — `destructiveHint` ops (deletes and trashes). Always asks for approval. The reason names the op and states its effect; `delete_task` with `permanent: true`, `delete_database_property` and `trash_database_rows` say so explicitly.
- An unknown or missing `op` fails closed to `exec`.

## Development

```sh
bun install
bun run check          # format:check, lint, typecheck, test
bun run test           # bun --bun vitest run (the suite uses Bun globals)
bun run catalog:sync   # fetch the live tools/list and rewrite src/catalog.ts
```

Live read-only checks run only when asked:

```sh
ORBIT_LIVE=1 bunx --bun vitest run src/live.test.ts
```

`src/catalog.ts` is generated by `src/catalog-render.ts` from the live `tools/list`. `bun run catalog:sync` rewrites it and `test/fixtures/tools-list.json` (both sorted by name); do not edit `src/catalog.ts` by hand. Unit tests never touch the network: they use an in-memory `HttpClient` and a fake pi host.

Intended deviation from the plan (DOD-2): the `test` script is `bun --bun vitest run`, not `vitest run`, because the suite uses Bun globals.

## Layout

```
src/extension.ts       default export: registers the tool and the orbit:// scheme
src/tool.ts            the orbit tool: description, help, dispatch
src/params.ts          merged parameter schema, per-op argument checks
src/approval.ts        approval tier per call
src/protocol.ts        orbit:// handler
src/url.ts             orbit:// grammar (pure)
src/render.ts          markdown renderers (pure)
src/mcp.ts             Orbit MCP client (JSON-RPC over HTTP)
src/clients.ts         OrbitClients: resolved config and one shared MCP client per url+token; the runtime
src/json.ts            shared JSON and env helpers
src/config.ts          ORBIT_URL / ORBIT_TOKEN resolution
src/catalog.ts         generated catalog of the 34 tools
scripts/catalog-sync.ts
```

## License

MIT. See [LICENSE](LICENSE).
