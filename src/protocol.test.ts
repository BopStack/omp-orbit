import { describe, it } from "vitest";
import { assert } from "riteway/vitest";
import { createOrbitRuntime, type OrbitRuntimeOptions } from "./clients.ts";
import { createOrbitHandler } from "./protocol.ts";
import {
	BASE_URL,
	EMPTY_ENV,
	fakeHttp,
	makeTree,
	orbitResponder,
	TOKEN,
	toolCalls,
	type FakeToolReply,
} from "./test-support.ts";

const handlerFor = (options: OrbitRuntimeOptions & { readonly fallbackCwd?: () => string }) =>
	createOrbitHandler({
		runtime: createOrbitRuntime({ env: options.env, layer: options.layer }),
		fallbackCwd: options.fallbackCwd,
	});

const env = { ORBIT_TOKEN: TOKEN, ORBIT_URL: BASE_URL };
const internal = (href: string) => Object.assign(new URL(href), { rawHost: new URL(href).host });
const reply = (value: unknown): FakeToolReply => ({
	text: JSON.stringify(value),
	structuredContent: value,
});

const task = {
	id: "t1",
	identifier: "BOPSTACK-10",
	number: 10,
	title: "Fix login",
	description: "Users cannot log in.",
	project_id: "p1",
	status_id: "s2",
	priority: "high",
	label_ids: ["l1", "l2"],
	assignee_ids: ["u1"],
	parent_task_id: "t0",
	milestone_id: null,
	cycle_id: "cy1",
	estimate: 3,
	due_at: "2026-12-10T00:00:00Z",
	created_at: "2026-12-01T10:00:00Z",
	updated_at: "2026-12-02T10:00:00Z",
	url: "https://orbit.test/tasks/t1?workspace=w1",
	version: 4,
};

const parent = { ...task, id: "t0", identifier: "BOPSTACK-1", title: "Parent" };

const taskTools = {
	get_task: (args: Readonly<Record<string, unknown>>) =>
		reply(args["task_id"] === "t0" ? parent : task),
	list_task_statuses: () =>
		reply({ items: [{ id: "s2", name: "In progress" }], next_cursor: null }),
	list_labels: () =>
		reply({
			items: [
				{ id: "l1", name: "Bug" },
				{ id: "l2", name: "Docs" },
			],
			next_cursor: null,
		}),
	list_members: () => reply({ items: [{ user_id: "u1", display_name: "Ana" }], next_cursor: null }),
	list_comments: (args: Readonly<Record<string, unknown>>) =>
		args["cursor"] === "n1"
			? reply({
					items: [{ id: "c1", author_id: "u1", body: "first", created_at: "2026-12-02T11:00:00Z" }],
					next_cursor: null,
				})
			: reply({
					items: [
						{ id: "c2", author_id: "u1", body: "second", created_at: "2026-12-02T12:00:00Z" },
					],
					next_cursor: "n1",
				}),
};

const setup = async (
	tools: NonNullable<Parameters<typeof orbitResponder>[0]>["tools"] = {},
	options: {
		readonly env?: Readonly<Record<string, string | undefined>>;
		readonly tree?: Record<string, string>;
	} = {},
) => {
	const fake = fakeHttp(orbitResponder({ tools }));
	const root = await makeTree(options.tree ?? {});
	const handler = await handlerFor({
		layer: fake.layer,
		env: options.env ?? env,
		fallbackCwd: () => root,
	});
	return { handler, requests: fake.requests };
};

describe("orbit:// handler", () => {
	it("AC-7.1 given the handler: should register scheme orbit with a remote, line-selectable, immutable spec", async () => {
		const { handler } = await setup();
		assert({
			given: "createOrbitHandler()",
			should: "declare scheme orbit and the spec remote / lines / immutable",
			actual: [handler.scheme, handler.spec],
			expected: ["orbit", { backing: "remote", selectors: "lines", immutable: true }],
		});
	});

	it("AC-7.1 given the bare orbit:// URL: should answer the index without any network call", async () => {
		const { handler, requests } = await setup();
		const resource = await handler.resolve(internal("orbit://"));
		assert({
			given: "orbit://",
			should: "return markdown help listing the forms, with no HTTP request",
			actual: [
				resource.contentType,
				resource.content.includes("orbit://tasks?project="),
				requests.length,
			],
			expected: ["text/markdown", true, 0],
		});
	});

	it("AC-7.9 given a token for the process cwd: should provide a prompt doc with the forms; without one: should be undefined", async () => {
		const withToken = await setup({}, { env });
		const withoutToken = await setup({}, { env: EMPTY_ENV });
		const doc = withToken.handler.promptDoc?.({ cwd: "/tmp" } as never);
		assert({
			given: "a token resolving for the cwd, and none",
			should: "return a doc naming orbit:// forms only when the token resolves",
			actual: [
				typeof doc === "string" && doc.includes("orbit://"),
				withoutToken.handler.promptDoc?.({ cwd: "/tmp" } as never),
			],
			expected: [true, undefined],
		});
	});

	it("AC-7.10 given no token: should throw an Error naming ORBIT_TOKEN, never the token text", async () => {
		const { handler } = await setup({}, { env: EMPTY_ENV });
		const error = await handler
			.resolve(internal("orbit://task/BOPSTACK-10"))
			.catch((caught: unknown) => caught);
		assert({
			given: "an orbit://task URL and no configured token",
			should: "reject with an Error whose message names ORBIT_TOKEN",
			actual: [
				error instanceof Error,
				error instanceof Error && error.message.includes("ORBIT_TOKEN"),
			],
			expected: [true, true],
		});
	});

	it("AC-7.10 given an invalid route: should throw an Error that includes the usage line", async () => {
		const { handler } = await setup();
		const error = await handler
			.resolve(internal("orbit://nope/x"))
			.catch((caught: unknown) => caught);
		assert({
			given: "orbit://nope/x",
			should: "reject with an Error containing the orbit:// usage",
			actual: error instanceof Error && error.message.includes("orbit://tasks?project="),
			expected: true,
		});
	});

	it("AC-7.10 given an HTTP 401 that echoes the token: should throw an Error without the token text", async () => {
		const fake = fakeHttp(() => new Response(`no ${TOKEN}`, { status: 401 }));
		const root = await makeTree({});
		const handler = await handlerFor({ layer: fake.layer, env, fallbackCwd: () => root });
		const error = await handler.resolve(internal("orbit://me")).catch((caught: unknown) => caught);
		assert({
			given: "orbit://me answered with 401 and the token in the body",
			should: "reject with an Error whose message does not contain the token",
			actual: error instanceof Error && !error.message.includes(TOKEN),
			expected: true,
		});
	});

	it("AC-7.3 given a task with parent, labels, assignees, statuses and two comment pages: should render the view with names and comments oldest first", async () => {
		const { handler, requests } = await setup(taskTools);
		const resource = await handler.resolve(internal("orbit://BOPSTACK-10"));
		const comments = resource.content.indexOf("first") < resource.content.indexOf("second");
		assert({
			given: "task BOPSTACK-10 with parent t0, labels l1/l2, assignee u1 and comments on two pages",
			should:
				"resolve names for status, labels, assignees and parent, fetch all comment pages, and list them oldest first",
			actual: {
				heading: resource.content.startsWith("# BOPSTACK-10: Fix login\n"),
				status: resource.content.includes("- **Status:** In progress"),
				labels: resource.content.includes("- **Labels:** Bug, Docs"),
				assignees: resource.content.includes("- **Assignees:** Ana"),
				parent: resource.content.includes("- **Parent:** BOPSTACK-1"),
				cycle: resource.content.includes("- **Cycle:** cy1"),
				milestone: resource.content.includes("Milestone"),
				oldestFirst: comments,
				commentPages: toolCalls(requests)
					.filter((call) => call.name === "list_comments")
					.map((call) => call.arguments?.["cursor"] ?? null),
				notes: resource.notes ?? [],
			},
			expected: {
				heading: true,
				status: true,
				labels: true,
				assignees: true,
				parent: true,
				cycle: true,
				milestone: false,
				oldestFirst: true,
				commentPages: [null, "n1"],
				notes: ["Live"],
			},
		});
	});

	it("AC-7.3 given the status lookup fails: should fall back to the raw status id without failing the view", async () => {
		const { handler } = await setup({
			...taskTools,
			list_task_statuses: () => ({ text: "nope", isError: true }),
		});
		const resource = await handler.resolve(internal("orbit://BOPSTACK-10"));
		assert({
			given: "list_task_statuses answering isError",
			should: "show the raw status id s2 and still render the task",
			actual: [
				resource.content.includes("- **Status:** s2"),
				resource.content.includes("# BOPSTACK-10"),
			],
			expected: [true, true],
		});
	});

	it("AC-7.3 given ?comments=0: should skip comments and note that they are hidden", async () => {
		const { handler, requests } = await setup(taskTools);
		const resource = await handler.resolve(internal("orbit://task/BOPSTACK-10?comments=0"));
		assert({
			given: "orbit://task/BOPSTACK-10?comments=0",
			should: "not call list_comments, omit the Comments section and note Comments hidden",
			actual: [
				toolCalls(requests).some((call) => call.name === "list_comments"),
				resource.content.includes("## Comments"),
				resource.notes?.includes("Comments hidden"),
			],
			expected: [false, false, true],
		});
	});

	it("AC-7.4 given project=eng in lowercase and a next cursor: should resolve the key to its id and link the next page", async () => {
		const { handler, requests } = await setup({
			list_projects: () =>
				reply({
					items: [
						{ id: "p1", key: "ENG", name: "Engineering" },
						{ id: "p2", key: "OPS", name: "Operations" },
					],
				}),
			list_tasks: () =>
				reply({
					items: [{ ...task, priority: "none" }],
					next_cursor: "c9",
				}),
			list_task_statuses: () =>
				reply({ items: [{ id: "s2", name: "In progress" }], next_cursor: null }),
		});
		const resource = await handler.resolve(internal("orbit://tasks?project=eng&limit=2"));
		const listCall = toolCalls(requests).find((call) => call.name === "list_tasks");
		assert({
			given: "orbit://tasks?project=eng&limit=2 and a next_cursor of c9",
			should: "call list_tasks with project_id p1 and limit 2, and end with the next page URL",
			actual: {
				args: listCall?.arguments,
				next: resource.content
					.trimEnd()
					.endsWith("Next page: orbit://tasks?project=eng&limit=2&cursor=c9"),
			},
			expected: { args: { project_id: "p1", limit: 2 }, next: true },
		});
	});

	it("AC-7.4 given an unknown project key: should fail listing the known keys", async () => {
		const { handler } = await setup({
			list_projects: () =>
				reply({
					items: [
						{ id: "p1", key: "ENG", name: "Engineering" },
						{ id: "p2", key: "OPS", name: "Ops" },
					],
				}),
		});
		const error = await handler
			.resolve(internal("orbit://tasks?project=XYZ"))
			.catch((caught: unknown) => caught);
		assert({
			given: "project=XYZ, which is not a known key or id",
			should: "fail with an Error listing ENG and OPS",
			actual:
				error instanceof Error && error.message.includes("ENG") && error.message.includes("OPS"),
			expected: true,
		});
	});

	it("AC-7.5 given orbit://doc/<id>: should render the doc from get_doc", async () => {
		const { handler, requests } = await setup({
			get_doc: () =>
				reply({
					id: "d1",
					title: "Plan",
					kind: "page",
					parent_id: null,
					version: 3,
					updated_at: "2026-12-02T10:00:00Z",
					markdown: "# Body\n\nText.",
				}),
		});
		const resource = await handler.resolve(internal("orbit://doc/d1"));
		assert({
			given: "orbit://doc/d1",
			should: "call get_doc with page_id d1 and render '# Plan' with the markdown verbatim",
			actual: [
				toolCalls(requests).find((call) => call.name === "get_doc")?.arguments,
				resource.content.startsWith("# Plan\n"),
				resource.content.endsWith("# Body\n\nText."),
			],
			expected: [{ page_id: "d1" }, true, true],
		});
	});

	it("AC-7.6 given orbit://docs?project=ENG: should list the docs as an indented tree of orbit:// links", async () => {
		const { handler, requests } = await setup({
			list_projects: () => reply({ items: [{ id: "p1", key: "ENG", name: "Engineering" }] }),
			list_docs: () =>
				reply({
					items: [
						{ id: "c1", title: "Child", kind: "page", parent_id: "root", position: 1 },
						{ id: "root", title: "Root", kind: "page", parent_id: null, position: 1 },
					],
				}),
		});
		const resource = await handler.resolve(internal("orbit://docs?project=ENG"));
		assert({
			given: "two docs, one a child of the other, in project ENG",
			should: "call list_docs with project_id p1 and render the child indented under its parent",
			actual: {
				args: toolCalls(requests).find((call) => call.name === "list_docs")?.arguments,
				lines: resource.content.split("\n"),
			},
			expected: {
				args: { project_id: "p1" },
				lines: ["- Root — orbit://doc/root", "  - Child — orbit://doc/c1"],
			},
		});
	});

	it("AC-7.7 given orbit://db/<id> and orbit://db/<id>/rows: should render the schema and the rows with a next URL", async () => {
		const { handler, requests } = await setup({
			get_database: () =>
				reply({
					id: "x1",
					title: "Bugs",
					url: "https://orbit.test/db/x1",
					row_count: 2,
					properties: [
						{
							id: "pr1",
							name: "Status",
							type: "select",
							config: { options: [{ name: "Todo" }, { name: "Done" }] },
						},
					],
					views: [{ id: "v1", name: "Board", type: "board" }],
				}),
			query_database: () =>
				reply({
					items: [{ id: "r1", title: "Crash", values: { Status: { id: "o1", name: "Todo" } } }],
					next_cursor: "c2",
					total: 2,
				}),
		});
		const schema = await handler.resolve(internal("orbit://db/x1"));
		const rows = await handler.resolve(internal("orbit://db/x1/rows?view=v1&limit=10"));
		assert({
			given: "database x1 with a select property, one view, and a rows page with a cursor",
			should:
				"render the schema with option names, and rows with stringified values and the next page URL",
			actual: {
				schema: [
					schema.content.includes("| Status | select | Todo, Done |"),
					schema.content.includes("| v1 | Board | board |"),
				],
				rows: rows.content.includes("| Crash | Todo |"),
				next: rows.content
					.trimEnd()
					.endsWith("Next page: orbit://db/x1/rows?view=v1&limit=10&cursor=c2"),
				queryArgs: toolCalls(requests).find((call) => call.name === "query_database")?.arguments,
			},
			expected: {
				schema: [true, true],
				rows: true,
				next: true,
				queryArgs: { database_id: "x1", view_id: "v1", limit: 10 },
			},
		});
	});

	it("AC-7.7 given a title-type property named 'description': should head the first column 'description' once and show the row title under it", async () => {
		const { handler } = await setup({
			get_database: () =>
				reply({
					id: "x1",
					title: "Bugs",
					row_count: 1,
					properties: [
						{ id: "pr0", name: "description", type: "title" },
						{ id: "pr1", name: "Status", type: "select", config: { options: [{ name: "Todo" }] } },
					],
				}),
			query_database: () =>
				reply({
					items: [{ id: "r1", title: "Crash", values: { Status: { id: "o1", name: "Todo" } } }],
					next_cursor: null,
				}),
		});
		const rows = await handler.resolve(internal("orbit://db/x1/rows"));
		assert({
			given: "a database whose title-type property is 'description', with one select column",
			should: "render '| description | Status |' with no second 'description' column",
			actual: rows.content.split("\n").slice(2, 5),
			expected: ["| description | Status |", "| --- | --- |", "| Crash | Todo |"],
		});
	});

	it("AC-7.7 given a database with no title-type property: should head the first column 'title'", async () => {
		const { handler } = await setup({
			get_database: () =>
				reply({
					id: "x1",
					title: "Bugs",
					properties: [
						{ id: "pr1", name: "Status", type: "select", config: { options: [{ name: "Todo" }] } },
					],
				}),
			query_database: () =>
				reply({
					items: [{ id: "r1", title: "Crash", values: { Status: { id: "o1", name: "Todo" } } }],
					next_cursor: null,
				}),
		});
		const rows = await handler.resolve(internal("orbit://db/x1/rows"));
		assert({
			given: "a database with a select property and no title-type property",
			should: "fall back to the header '| title | Status |'",
			actual: rows.content.split("\n").slice(2, 5),
			expected: ["| title | Status |", "| --- | --- |", "| Crash | Todo |"],
		});
	});

	it("AC-7.8 given orbit://me and orbit://projects: should render the account and the project table", async () => {
		const { handler } = await setup({
			get_me: () =>
				reply({
					user: { id: "u1", display_name: "Bruno", email: "b@example.test" },
					service_account: false,
					token: {
						id: "tk",
						name: "omp",
						project_ids: ["p1", "p2"],
						scopes: ["tasks:read"],
						expires_at: null,
					},
					workspace: { id: "w1", name: "Home" },
					workspaces: [],
				}),
			list_projects: () => reply({ items: [{ id: "p1", key: "ENG", name: "Engineering" }] }),
		});
		const me = await handler.resolve(internal("orbit://me"));
		const projects = await handler.resolve(internal("orbit://projects"));
		assert({
			given: "a token approved for two projects and one visible project",
			should:
				"render the account bullets for orbit://me and the key | name | id table for orbit://projects",
			actual: [
				me.content.includes("- **Approved projects:** 2"),
				me.content.includes("- **Workspace:** Home"),
				projects.content.includes("| ENG | Engineering | p1 |"),
			],
			expected: [true, true, true],
		});
	});

	it("AC-7.3 given members on two pages and an assignee only on page two: should show that display name, not the id", async () => {
		const { handler } = await setup({
			...taskTools,
			get_task: () => reply({ ...task, assignee_ids: ["u2"], parent_task_id: null }),
			list_members: (args) =>
				args["cursor"] === "m2"
					? reply({ items: [{ user_id: "u2", display_name: "Bob" }], next_cursor: null })
					: reply({ items: [{ user_id: "u1", display_name: "Ana" }], next_cursor: "m2" }),
		});
		const resource = await handler.resolve(internal("orbit://BOPSTACK-10"));
		assert({
			given: "list_members with a second page holding u2, and a task assigned to u2",
			should: "follow next_cursor and render Bob as the assignee",
			actual: resource.content.includes("- **Assignees:** Bob"),
			expected: true,
		});
	});

	it("AC-7.3 given list_comments answering isError: should still render the task and note Comments unavailable", async () => {
		const { handler } = await setup({
			...taskTools,
			list_comments: () => ({ text: "comments are down", isError: true }),
		});
		const resource = await handler.resolve(internal("orbit://BOPSTACK-10"));
		assert({
			given: "a task whose comment lookup fails",
			should: "render the task heading and note Comments unavailable",
			actual: {
				heading: resource.content.startsWith("# BOPSTACK-10: Fix login\n"),
				notes: resource.notes ?? [],
			},
			expected: { heading: true, notes: ["Live", "Comments unavailable"] },
		});
	});

	it("AC-7.3 given a comment whose body is null: should render that comment with an empty body", async () => {
		const { handler } = await setup({
			...taskTools,
			list_comments: () =>
				reply({
					items: [{ id: "c1", author_id: "u1", body: null, created_at: "2026-12-02T11:00:00Z" }],
					next_cursor: null,
				}),
		});
		const resource = await handler.resolve(internal("orbit://BOPSTACK-10"));
		assert({
			given: "one comment with body null",
			should: "render the comment under its author heading and still render the task",
			actual: [
				resource.content.includes("### Ana · 2026-12-02T11:00:00Z"),
				resource.content.includes("# BOPSTACK-10: Fix login"),
			],
			expected: [true, true],
		});
	});

	it("AC-7.3 given a task answer that does not match the expected shape: should show the raw JSON with an Unrecognised shape note", async () => {
		const { handler } = await setup({
			get_task: () => reply({ identifier: "BOPSTACK-10", weird: true }),
		});
		const resource = await handler.resolve(internal("orbit://BOPSTACK-10"));
		assert({
			given: "get_task answering JSON without the task fields",
			should: "return the raw JSON in a fenced block and note Unrecognised shape",
			actual: {
				fenced:
					resource.content.startsWith("```json\n") && resource.content.includes('"weird": true'),
				notes: resource.notes ?? [],
			},
			expected: { fenced: true, notes: ["Live", "Unrecognised shape"] },
		});
	});

	it("AC-7.5 given a get_doc answer that does not match the doc shape: should show the raw JSON with an Unrecognised shape note", async () => {
		const { handler } = await setup({
			get_doc: () => reply({ id: "d1", weird: true }),
		});
		const resource = await handler.resolve(internal("orbit://doc/d1"));
		assert({
			given: "get_doc answering JSON without the doc fields",
			should: "return the raw JSON in a fenced block and note Unrecognised shape",
			actual: {
				fenced:
					resource.content.startsWith("```json\n") && resource.content.includes('"weird": true'),
				notes: resource.notes ?? [],
			},
			expected: { fenced: true, notes: ["Live", "Unrecognised shape"] },
		});
	});

	it("AC-7.10 given a query_database answer that does not match the rows shape: should fail with the schema detail, never the token text", async () => {
		const { handler } = await setup({
			get_database: () => reply({ id: "x1", title: "Bugs", properties: [] }),
			query_database: () => reply({ items: TOKEN }),
		});
		const error = await handler
			.resolve(internal("orbit://db/x1/rows"))
			.catch((caught: unknown) => caught);
		const message = error instanceof Error ? error.message : "";
		assert({
			given: "a rows answer whose items is a string that echoes the token",
			should: "name query_database and the field in the error, and leave the token out",
			actual: [
				message.includes("query_database"),
				message.includes("items"),
				message.includes(TOKEN),
			],
			expected: [true, true, false],
		});
	});

	it("AC-7.9 given no token in the fallback cwd and one in the resolve cwd: should resolve the config from context.cwd", async () => {
		const fake = fakeHttp(
			orbitResponder({
				tools: { get_me: () => reply({ user: null, workspace: { name: "Home" } }) },
			}),
		);
		const fallback = await makeTree({});
		const project = await makeTree({ ".env": `ORBIT_TOKEN=${TOKEN}\nORBIT_URL=${BASE_URL}\n` });
		const handler = await handlerFor({
			layer: fake.layer,
			env: EMPTY_ENV,
			fallbackCwd: () => fallback,
		});
		const resource = await handler.resolve(internal("orbit://me"), { cwd: project });
		assert({
			given:
				"no token in the environment or the fallback cwd, and a .env with a token in the resolve cwd",
			should: "call Orbit with that config and render the account",
			actual: [resource.content.includes("- **Workspace:** Home"), fake.requests[0]?.url],
			expected: [true, `${BASE_URL}/mcp`],
		});
	});

	it("AC-7.9 given a context.signal aborted while a resolve waits: should abort the in-flight request and reject", async () => {
		let aborted = false;
		const controller = new AbortController();
		const fake = fakeHttp((request) => {
			request.signal.addEventListener("abort", () => {
				aborted = true;
			});
			controller.abort();
			return new Response("");
		});
		const root = await makeTree({});
		const handler = await handlerFor({ layer: fake.layer, env, fallbackCwd: () => root });
		const error = await handler
			.resolve(internal("orbit://me"), { signal: controller.signal })
			.catch((caught: unknown) => caught);
		assert({
			given: "a resolve whose signal is aborted while the request waits",
			should: "abort the HTTP request and reject with an Error",
			actual: [aborted, error instanceof Error],
			expected: [true, true],
		});
	});

	it("AC-1.5 given a doc whose structured title and markdown echo the token: should keep the token out of the resource", async () => {
		const { handler } = await setup({
			get_doc: () =>
				reply({
					id: "d1",
					title: `Plan ${TOKEN}`,
					kind: "page",
					version: 1,
					updated_at: null,
					markdown: `Body ${TOKEN}`,
				}),
		});
		const resource = await handler.resolve(internal("orbit://doc/d1"));
		assert({
			given: "get_doc answering structuredContent with the token in its title and markdown",
			should: "leave the token out of the resource content and notes",
			actual: JSON.stringify(resource).includes(TOKEN),
			expected: false,
		});
	});
});
