# omp-orbit

Work with [Orbit](https://orbit.bop.lat) (tasks, docs and databases) from inside [Oh My Pi](https://github.com/can1357/oh-my-pi) (omp).

Once installed, your omp agent can:

- **read** Orbit like files, by pointing at a URL such as `orbit://BOPSTACK-10` or `orbit://docs`, and get back clean Markdown;
- **act** on Orbit with a single `orbit` tool: create and update tasks, comment, write docs, add database rows, and everything else Orbit's MCP server offers.

It plays the same role for Orbit that omp's built-in `github` tool and `issue://` / `pr://` URLs play for GitHub.

---

## Contents

- [Quick start](#quick-start)
- [Getting an Orbit token](#getting-an-orbit-token)
- [Configuration](#configuration)
- [Reading Orbit: `orbit://` URLs](#reading-orbit-orbit-urls)
- [Changing Orbit: the `orbit` tool](#changing-orbit-the-orbit-tool)
- [Safety and approvals](#safety-and-approvals)
- [Limits and behaviour](#limits-and-behaviour)
- [Troubleshooting](#troubleshooting)
- [Development](#development)
- [How it works](#how-it-works)

---

## Quick start

You need omp 19.4.1 or newer and an Orbit API token ([how to get one](#getting-an-orbit-token)).

**From npm** (recommended):

```sh
omp plugin install omp-orbit
```

Then give it your token: either export `ORBIT_TOKEN` before starting omp, or put `ORBIT_TOKEN=…` in a `.env` file in your project folder or any folder above it (see [Configuration](#configuration)).

**From source** (to hack on it), with [Bun](https://bun.sh):

```sh
git clone git@github.com:BopStack/omp-orbit.git
cd omp-orbit
bun install
cp .env.example .env     # then put your token in ORBIT_TOKEN
```

and load it in one of these ways:

| How | When to use it |
| --- | --- |
| `omp plugin link /path/to/omp-orbit` | Everywhere, for your user. |
| Add `/path/to/omp-orbit/src/extension.ts` under `extensions:` in a project's `.omp/config.yml` | Only in that project. |
| `omp -e /path/to/omp-orbit/src/extension.ts` | One session, for trying it out. |

Restart omp. Then ask the agent something like *"read orbit://projects"* or *"what's the status of BOPSTACK-10?"*.

## Getting an Orbit token

1. In Orbit, open **Settings → API tokens** and choose **Create API token**. Only workspace owners and administrators can do this.
2. Give it a name you will recognise later (for example `omp`).
3. Pick the **scopes** it needs:
   - `tasks:read` and `docs:read` let the agent read tasks, docs and databases;
   - `tasks:write` and `docs:write` let it create and change them.
4. Choose which **projects** the token may see. The agent only ever sees tasks in those projects; everything else in your workspace stays invisible to it.

Read `orbit://me` at any time to see which user, workspace, scopes and projects the current token has.

## Configuration

Two settings, both optional except the token:

| Variable | Default | What it is |
| --- | --- | --- |
| `ORBIT_TOKEN` | — (required) | Your Orbit API token. |
| `ORBIT_URL` | `https://orbit.bop.lat` | Address of your Orbit server. Must be `https://`, except `http://localhost`, `http://127.0.0.1` and `http://[::1]` for local servers. |

**Where they are read from**, in order:

1. The environment omp was started with.
2. Otherwise, the nearest `.env` file: first in the directory the omp session runs in, then its parent, and so on up to `/`. The first `.env` that sets a non-empty `ORBIT_TOKEN` wins, and `ORBIT_URL` is taken from that same file.

So you can keep one `.env` at the root of a folder full of projects, and every session under it finds the token. The `.env` format is the usual one: `KEY=value`, optional `export `, optional quotes, `#` comments.

The token is never shown: not in errors, tool results or rendered pages. Keep `.env` out of git (this repo's `.gitignore` already does).

## Reading Orbit: `orbit://` URLs

Point the agent at any of these and it reads them like a file. Every page is Markdown, and nothing is ever changed by reading.

| URL | What you get |
| --- | --- |
| `orbit://` | A short guide to all the forms below. Works without a token. |
| `orbit://me` | Who the token belongs to, the workspace, the token's scopes and how many projects it can see. |
| `orbit://projects` | Every project the token can see: key, name and id. |
| `orbit://tasks?project=BOPSTACK` | Tasks of a project as a table: identifier, title, status, priority, last update. |
| `orbit://task/BOPSTACK-10` or simply `orbit://BOPSTACK-10` | One task in full. |
| `orbit://docs` | Every doc and database as a tree, each with its own `orbit://` link. |
| `orbit://doc/<id>` | One doc: a short header, then the doc's own Markdown. |
| `orbit://db/<id>` | A database's structure: its properties (with select options), its views and its row count. |
| `orbit://db/<id>/rows` | The database rows as a table. |

### Filtering and paging

- `orbit://tasks` takes `project` (key such as `bopstack`, any case, or the project id), `query` (free-text search), `milestone`, `cycle`, `parent` (the sub-issues of one task), `limit` and `cursor`.
- `orbit://docs?project=<KEY>` narrows the tree to the docs relevant to one project.
- `orbit://db/<id>/rows` takes `view` (only rows of one saved view), `limit` and `cursor`.
- `limit` is 1 to 100. Defaults: 30 tasks, 50 rows.
- When there is more, the page ends with a ready-made link: `Next page: orbit://…&cursor=…`.
- `orbit://task/<id>?comments=0` leaves the comments out.

### What a task looks like

```markdown
# BOPSTACK-10: Move recurring checks to scripts

- **Status:** In Progress
- **Priority:** high
- **Labels:** infra, cost
- **Assignees:** Bruno
- **Parent:** BOPSTACK-4
- **Created:** 2026-12-02T13:50:32.797Z
- **Updated:** 2026-12-02T15:21:41.481Z
- **URL:** https://orbit.bop.lat/tasks/…
- **Version:** 7202893245757167

## Description

…the task's own Markdown…

## Comments

### Bruno · 2026-12-02T22:45:08.224Z

…
```

Statuses, labels, assignees, comment authors and the parent task are shown by **name**, not by id. If one of those names cannot be looked up, the page still renders and shows the raw id in its place.

If Orbit ever answers with something this extension does not recognise, for example after an Orbit upgrade, you get Orbit's raw answer as JSON with an "Unrecognised shape" note instead of an error, so nothing becomes unreadable.

## Changing Orbit: the `orbit` tool

Everything else goes through one tool called `orbit`. The agent picks an operation with `op` and passes that operation's parameters next to it:

```json
{ "op": "create_comment", "task_id": "BOPSTACK-10", "body": "Done, see the linked MR." }
```

The tool answers with Orbit's own reply. You normally don't write these calls yourself; you ask the agent in plain language and it chooses the op.

### Operations

**Tasks**

| Op | What it does | Needs |
| --- | --- | --- |
| `list_projects` | Projects the token can see | — |
| `create_project` | New project with the default statuses | `key`, `name` |
| `list_tasks` | Search and list tasks, including done ones and sub-issues | — |
| `get_task` | One task | `task_id` |
| `create_task` | New task (or sub-issue with `parent_task_id`) | `project_id`, `status_id`, `title` |
| `update_task` | Change a task | `task_id`, `expected_version` |
| `delete_task` | Move a task to the trash for 30 days (`permanent: true` deletes forever) | `task_id`, `expected_version` |
| `list_comments` | A task's comments, oldest first | `task_id` |
| `create_comment` | Comment on a task (Markdown) | `task_id`, `body` |
| `list_task_statuses` | A project's workflow statuses (ids needed to create tasks) | `project_id` |
| `list_labels` | A project's labels | `project_id` |
| `list_milestones` | A project's milestones with progress | `project_id` |
| `list_cycles` | A project's cycles with progress | `project_id` |
| `list_members` | Workspace members (ids for assignees) | — |

**Docs**

| Op | What it does | Needs |
| --- | --- | --- |
| `list_docs` | Docs and databases you can see | — |
| `get_doc` | One doc | `page_id` |
| `create_doc` | New doc from Markdown | — |
| `update_doc` | Change a doc's title or Markdown | `page_id`, `expected_version` |

**Databases**

| Op | What it does | Needs |
| --- | --- | --- |
| `get_database` | Properties, views, templates, row count | `database_id` |
| `query_database` | Rows, with filter and sorts | `database_id` |
| `create_database` | New database with properties and views | — |
| `create_database_row` | Add a row | `database_id` |
| `update_database_row` | Change a row | `database_id`, `row_id` |
| `trash_database_rows` | Move rows to the trash for 30 days | `database_id`, `row_ids` |
| `create_database_property` | Add a column | `database_id`, `name`, `type` |
| `update_database_property` | Rename, retype or reconfigure a column | `database_id`, `property` |
| `delete_database_property` | Delete a column and all its values (cannot be undone) | `database_id`, `property` |
| `list_database_views` | A database's views | `database_id` |
| `create_database_view` | Add a table, board, list, calendar, gallery, timeline or form view | `database_id`, `name` |
| `update_database_view` | Change a view | `database_id`, `view_id` |
| `delete_database_view` | Delete a view | `database_id`, `view_id` |
| `create_database_link` | Show a database inside a doc | `database_id`, `host_page_id` |
| `delete_database_link` | Remove that embedded view | `database_id`, `link_id` |

**Other**

| Op | What it does |
| --- | --- |
| `get_me` | The current token's user, workspace, scopes and projects |
| `help` | Lists every op; `{"op": "help", "about": "create_task"}` shows one op's full parameter list. Works without a token or network. |

### Things worth knowing

- **Task ids.** Anywhere a task is expected you can use its identifier (`BOPSTACK-10`) or its UUID.
- **Versions.** Updating or deleting a task or doc needs its current `version`, which `get_task` / `get_doc` return. If someone changed it in the meantime, Orbit refuses the change instead of silently overwriting it; the agent reads it again and retries.
- **Checked before sending.** A missing required parameter, or one the op does not accept, is reported straight away with the op's parameter list, without contacting Orbit.
- **Paging.** List operations return `next_cursor`; pass it back as `cursor` for the next page.

## Safety and approvals

omp can ask you before a tool runs. This extension tells omp how risky each call is:

| Kind of call | Examples | What omp does |
| --- | --- | --- |
| Read | `get_task`, `list_docs`, `help`, every `orbit://` URL | Treated like reading a file. |
| Write | `create_task`, `create_comment`, `create_doc` | Treated like editing a file: follows your omp approval mode. |
| Changes or removes existing data | `update_*`, `delete_*`, `trash_database_rows` | **Always asks you**, even in modes that auto-approve writes. The prompt says what will happen, for example *"permanently deletes the task (irreversible)"*. |

Anything the extension cannot classify is treated as the riskiest kind and needs approval.

On top of that, Orbit itself only lets the token touch the projects and scopes you gave it.

## Limits and behaviour

- Each request to Orbit times out after 30 seconds; stopping the agent cancels the request in flight.
- A task page shows up to 200 comments.
- Name lookups (statuses, labels, members) read up to 20 pages each.
- The connection to Orbit is opened once per omp session and shared by the tool and the `orbit://` pages.
- Chat is not available: Orbit's MCP server does not offer it to API tokens.
- `orbit://` pages are read-only; there is no editing through them.

## Troubleshooting

| You see | What it means |
| --- | --- |
| *ORBIT_TOKEN is not set…* | No `ORBIT_TOKEN` in the environment nor in any `.env` from the session directory up. The message names the directory it searched from. |
| *Orbit rejected the request (HTTP 401)… Check ORBIT_TOKEN* | The token is wrong, revoked, or lacks the scope named in the message. Create a new one or add the scope. |
| *Task resource is not available* | The task does not exist or belongs to a project this token cannot see. |
| *Invalid tool arguments* followed by a parameter list | Orbit rejected a value (for example a wrong id format); the list shows what the op accepts. |
| *Orbit did not answer within 30 seconds* | Orbit is unreachable or slow. Check `ORBIT_URL` and that the server is up. |
| `orbit://` URLs are not recognised | The extension is not loaded: check your omp config and restart omp. omp only advertises `orbit://` to the agent when a token is found. |

## Development

```sh
bun install
bun run check          # formatting, lint, strict type check, tests
bun run test           # tests only
bun run format         # apply formatting
```

Tests run with vitest under Bun (`bun --bun vitest run`), because the suite uses Bun's file APIs. They never touch the network: Orbit is replaced by an in-memory fake.

To also test against a real Orbit (read-only):

```sh
ORBIT_LIVE=1 bunx --bun vitest run src/live.test.ts
```

Each test's name starts with the acceptance criterion it proves, such as `AC-7.3 given …: should …`.

### When Orbit adds or changes operations

The list of operations is a snapshot of Orbit's MCP server, kept in `src/catalog.ts`. To refresh it from your server:

```sh
bun run catalog:sync
```

It prints which operations were added or removed and rewrites `src/catalog.ts` and `test/fixtures/tools-list.json`. Don't edit `src/catalog.ts` by hand. Update the operation tables in this README to match.

### Releasing to npm

Releases are published by GitHub Actions (`.github/workflows/publish.yml`) when a version tag is pushed. The workflow runs `bun run check`, verifies the tag equals the `package.json` version, packs with Bun and publishes with npm, with a [provenance](https://docs.npmjs.com/generating-provenance-statements) attestation.

```sh
# bump "version" in package.json (e.g. 0.2.0), commit, then:
git tag v0.2.0
git push origin main v0.2.0
```

Running the workflow by hand (Actions → Publish to npm → Run workflow) does everything except the real upload: it stops at `npm publish --dry-run`.

**One-time setup.**

1. First release: npm only lets you configure trusted publishing for a package that exists, so the first publish uses a token. Create a granular npm access token with publish rights and save it as the repository secret `NPM_TOKEN` (Settings → Secrets and variables → Actions).
2. Then, on npmjs.com → `omp-orbit` → Settings → Trusted publishing, add GitHub Actions with organisation `BopStack`, repository `omp-orbit`, workflow `publish.yml`, and allow `npm publish`.
3. Delete the `NPM_TOKEN` secret and revoke the token. From then on releases authenticate with short-lived OIDC credentials only. Optionally set the package's publishing access to *Require two-factor authentication and disallow tokens*.

## How it works

The extension talks to Orbit's MCP server (`POST <ORBIT_URL>/mcp`, JSON-RPC over HTTP) with your token. The `orbit` tool forwards each op to the Orbit tool of the same name; `orbit://` pages call the same tools and turn their answers into Markdown.

It is written in TypeScript with [Effect](https://effect.website) v4.

```
src/extension.ts     entry point: registers the tool and orbit://
src/tool.ts          the orbit tool: description, help, dispatch
src/params.ts        the tool's parameters, per-op checks
src/approval.ts      how risky each call is
src/protocol.ts      orbit:// pages
src/url.ts           orbit:// URL grammar
src/render.ts        Markdown rendering
src/mcp.ts           Orbit MCP client
src/clients.ts       one shared client per Orbit server and token
src/config.ts        finding ORBIT_URL / ORBIT_TOKEN
src/catalog.ts       snapshot of Orbit's operations (generated)
scripts/catalog-sync.ts
```

## License

MIT. See [LICENSE](LICENSE).
