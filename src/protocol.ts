import { Data, Effect, Schema } from "effect";
import type {
	InternalResource,
	InternalUrl,
	ResolveContext,
} from "@oh-my-pi/pi-coding-agent/internal-urls";
import { OrbitClients, type OrbitRuntime, withSession } from "./clients.ts";
import { OrbitConfig } from "./config.ts";
import { type OrbitError, OrbitHttpError, OrbitInputError, redact } from "./errors.ts";
import { parseJson } from "./json.ts";
import { OrbitMcp, type ToolOutcome } from "./mcp.ts";
import { type OrbitRoute, parseOrbitUrl, USAGE } from "./url.ts";
import {
	renderDatabase,
	renderDoc,
	renderDocsTree,
	renderMe,
	renderProjects,
	renderRows,
	renderTask,
	renderTaskList,
	type DocTreeNode,
	type RenderedComment,
	type RenderedTask,
} from "./render.ts";

export const SCHEME = "orbit";

/** Upper bounds for paged lookups: pages followed, and comments kept. */
const MAX_PAGES = 20;
const COMMENT_LIMIT = 200;

export interface OrbitHandlerOptions {
	/** The extension's runtime: its services and the MCP clients they share. */
	readonly runtime: OrbitRuntime;
	/** Directory used when a resolve carries no cwd. */
	readonly fallbackCwd?: () => string;
}

/** The `orbit://` protocol handler. `resolve` accepts an optional context so callers may omit it. */
export interface OrbitProtocolHandler {
	readonly scheme: typeof SCHEME;
	readonly spec: {
		readonly backing: "remote";
		readonly selectors: "lines";
		readonly immutable: true;
	};
	readonly resolve: (
		url: InternalUrl,
		context?: Partial<ResolveContext>,
	) => Promise<InternalResource>;
	/** One paragraph naming the orbit:// forms, only when a token resolves for the fallback cwd. */
	readonly promptDoc: (host?: { readonly cwd?: string }) => string | undefined;
}

interface View {
	readonly content: string;
	readonly notes?: ReadonlyArray<string>;
}

/** A view's main payload does not match its schema: the view ends with the raw answer instead. */
class RawAnswer extends Data.TaggedError("RawAnswer")<{ readonly view: View }> {}

type ViewEffect = Effect.Effect<View, OrbitError | RawAnswer, OrbitMcp | OrbitConfig>;

const INDEX = [
	"# orbit://",
	"",
	"Read-only views of Orbit (tasks, docs, databases). Forms:",
	"",
	"- `orbit://me` — account, workspace, token scopes",
	"- `orbit://projects` — projects you can read",
	"- `orbit://tasks?project=<KEY|id>&query=&limit=&cursor=&milestone=&cycle=&parent=` — task list (limit 1..100, default 30)",
	"- `orbit://task/<IDENT|uuid>` or `orbit://<IDENT>` — one task with comments (`?comments=0` hides them)",
	"- `orbit://docs?project=<KEY|id>` — docs as a tree",
	"- `orbit://doc/<id>` — one doc with its markdown",
	"- `orbit://db/<id>` — database schema; `orbit://db/<id>/rows?view=&limit=&cursor=` — rows (limit 1..100, default 50)",
	"",
	"Each view ends with a `Next page:` line when more results exist.",
	"",
	"Usage:",
	"",
	USAGE,
	"",
].join("\n");

// Schemas decode only the fields this module renders; everything else is ignored.
const NullableString = Schema.optionalKey(Schema.NullOr(Schema.String));

const TaskSchema = Schema.Struct({
	id: Schema.String,
	identifier: Schema.String,
	title: Schema.String,
	description: NullableString,
	project_id: Schema.optionalKey(Schema.String),
	status_id: NullableString,
	priority: NullableString,
	label_ids: Schema.optionalKey(Schema.Array(Schema.String)),
	assignee_ids: Schema.optionalKey(Schema.Array(Schema.String)),
	parent_task_id: NullableString,
	milestone_id: NullableString,
	cycle_id: NullableString,
	estimate: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
	due_at: NullableString,
	created_at: NullableString,
	updated_at: NullableString,
	url: NullableString,
	version: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
});

const TaskPage = Schema.Struct({
	items: Schema.Array(TaskSchema),
	next_cursor: NullableString,
});

const NamedPage = Schema.Struct({
	items: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
	next_cursor: NullableString,
});

const MemberPage = Schema.Struct({
	items: Schema.Array(Schema.Struct({ user_id: Schema.String, display_name: Schema.String })),
	next_cursor: NullableString,
});

const CommentPage = Schema.Struct({
	items: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			author_id: NullableString,
			body: NullableString,
			created_at: Schema.String,
		}),
	),
	next_cursor: NullableString,
});

const ProjectPage = Schema.Struct({
	items: Schema.Array(
		Schema.Struct({ id: Schema.String, key: Schema.String, name: Schema.String }),
	),
});

const MePayload = Schema.Struct({
	user: Schema.NullOr(
		Schema.Struct({
			display_name: Schema.optionalKey(Schema.String),
			email: Schema.optionalKey(Schema.String),
		}),
	),
	token: Schema.optionalKey(
		Schema.Struct({
			name: Schema.optionalKey(Schema.String),
			scopes: Schema.optionalKey(Schema.Array(Schema.String)),
			project_ids: Schema.optionalKey(Schema.Array(Schema.String)),
		}),
	),
	workspace: Schema.optionalKey(Schema.Struct({ name: Schema.optionalKey(Schema.String) })),
});

const DocSchema = Schema.Struct({
	id: Schema.String,
	title: Schema.String,
	kind: Schema.optionalKey(Schema.String),
	version: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
	updated_at: NullableString,
	markdown: Schema.optionalKey(Schema.String),
});

const DocPage = Schema.Struct({
	items: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			title: Schema.String,
			kind: Schema.optionalKey(Schema.String),
			parent_id: NullableString,
			position: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
		}),
	),
});

const PropertySchema = Schema.Struct({
	name: Schema.String,
	type: Schema.String,
	config: Schema.optionalKey(Schema.Unknown),
	options: Schema.optionalKey(Schema.Unknown),
});

const DatabaseSchema = Schema.Struct({
	id: Schema.String,
	title: Schema.String,
	row_count: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
	properties: Schema.Array(PropertySchema),
	views: Schema.optionalKey(
		Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, type: Schema.String })),
	),
});

const RowsPage = Schema.Struct({
	items: Schema.Array(
		Schema.Struct({
			title: Schema.String,
			values: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
		}),
	),
	next_cursor: NullableString,
});

type Task = Schema.Schema.Type<typeof TaskSchema>;

/** Keeps only the arguments that have a value, so the request carries exactly what the route gave. */
const argsOf = (
	entries: Record<string, string | number | undefined>,
): Record<string, string | number> =>
	Object.fromEntries(
		Object.entries(entries).filter(
			(entry): entry is [string, string | number] => entry[1] !== undefined,
		),
	);

const queryOf = (
	entries: ReadonlyArray<readonly [string, string | number | undefined]>,
): string => {
	const params = new URLSearchParams();
	for (const [key, value] of entries) {
		if (value !== undefined) params.set(key, String(value));
	}
	return params.toString();
};

/** Calls one op on the OrbitMcp provided for this call. */
const callOp = Effect.fnUntraced(function* (op: string, args: Record<string, string | number>) {
	const mcp = yield* OrbitMcp;
	return yield* mcp.callTool(op, args);
});

/** Decodes an answer's structuredContent, or its JSON text when Orbit sent text only. */
const decodeOutcome = <A>(schema: Schema.Codec<A, unknown>, outcome: ToolOutcome) =>
	Schema.decodeUnknownEffect(schema)(outcome.structuredContent ?? parseJson(outcome.text));

/** Calls one op and decodes its answer; a shape mismatch fails with the op, the schema detail and no token text. */
const callAs = <A>(
	op: string,
	args: Record<string, string | number>,
	schema: Schema.Codec<A, unknown>,
): Effect.Effect<A, OrbitError, OrbitMcp | OrbitConfig> =>
	Effect.gen(function* () {
		const outcome = yield* callOp(op, args);
		const config = yield* OrbitConfig;
		return yield* decodeOutcome(schema, outcome).pipe(
			Effect.mapError(
				(error) =>
					new OrbitHttpError({
						message: redact(
							`Orbit's ${op} result has an unexpected shape: ${error.message}`,
							config.token,
						),
					}),
			),
		);
	});

/** A lookup that may fail without failing the view: its caller falls back to raw ids or a note. */
const optional = <A>(
	effect: Effect.Effect<A, OrbitError, OrbitMcp | OrbitConfig>,
): Effect.Effect<A | undefined, never, OrbitMcp | OrbitConfig> =>
	effect.pipe(Effect.orElseSucceed(() => undefined));

interface Page<A> {
	readonly items: ReadonlyArray<A>;
	readonly next_cursor?: string | null;
}

/** The items of a list op across its pages, stopping at MAX_PAGES pages or `limit` items. */
const allPages = <A>(
	op: string,
	args: Record<string, string>,
	schema: Schema.Codec<Page<A>, unknown>,
	limit = Number.POSITIVE_INFINITY,
): Effect.Effect<A[], OrbitError, OrbitMcp | OrbitConfig> =>
	Effect.gen(function* () {
		const items: A[] = [];
		let cursor: string | undefined;
		for (let page = 0; page < MAX_PAGES && items.length < limit; page++) {
			const result = yield* callAs(op, argsOf({ ...args, cursor }), schema);
			items.push(...result.items);
			if (result.next_cursor === null || result.next_cursor === undefined) break;
			cursor = result.next_cursor;
		}
		return items;
	});

const resolveProject = (
	ref: string,
): Effect.Effect<
	{ readonly id: string; readonly key: string },
	OrbitError,
	OrbitMcp | OrbitConfig
> =>
	Effect.gen(function* () {
		const page = yield* callAs("list_projects", {}, ProjectPage);
		const lower = ref.toLowerCase();
		const match = page.items.find(
			(project) => project.id === ref || project.key.toLowerCase() === lower,
		);
		if (match !== undefined) return match;
		const known = page.items.map((project) => project.key).join(", ");
		return yield* new OrbitInputError({
			message: `Unknown project "${ref}". Known project keys: ${known === "" ? "none" : known}.`,
		});
	});

const namesOf = (
	items: ReadonlyArray<{ readonly id: string; readonly name: string }>,
): Map<string, string> => new Map(items.map((item) => [item.id, item.name] as const));

/** Status names by id, for one project. Empty when the lookup fails. */
const statusNames = (projectId: string) =>
	optional(allPages("list_task_statuses", { project_id: projectId }, NamedPage)).pipe(
		Effect.map((items) => namesOf(items ?? [])),
	);

/** Label names by id, for one project. Empty when the lookup fails. */
const labelNames = (projectId: string) =>
	optional(allPages("list_labels", { project_id: projectId }, NamedPage)).pipe(
		Effect.map((items) => namesOf(items ?? [])),
	);

/** Member display names by user id, across every page. Empty when the lookup fails. */
const memberNames = optional(allPages("list_members", {}, MemberPage)).pipe(
	Effect.map(
		(items) =>
			new Map((items ?? []).map((member) => [member.user_id, member.display_name] as const)),
	),
);

const tasksView = (route: Extract<OrbitRoute, { kind: "tasks" }>): ViewEffect =>
	Effect.gen(function* () {
		const project = route.project === undefined ? undefined : yield* resolveProject(route.project);
		const page = yield* primaryAs(
			"list_tasks",
			argsOf({
				project_id: project?.id,
				query: route.query,
				limit: route.limit,
				cursor: route.cursor,
				milestone_id: route.milestone,
				cycle_id: route.cycle,
				parent_task_id: route.parent,
			}),
			TaskPage,
		);
		const projectIds = [
			...new Set(
				page.items.flatMap((task) => (task.project_id === undefined ? [] : [task.project_id])),
			),
		];
		const statusMaps = yield* Effect.forEach(projectIds, (projectId) => statusNames(projectId), {
			concurrency: "unbounded",
		});
		const statuses = new Map(statusMaps.flatMap((names) => [...names]));
		const rows = page.items.map((task) => ({
			identifier: task.identifier,
			title: task.title,
			status:
				(task.status_id === null || task.status_id === undefined
					? undefined
					: statuses.get(task.status_id)) ??
				task.status_id ??
				"",
			priority: task.priority ?? "",
			updated: task.updated_at ?? "",
		}));
		const next =
			page.next_cursor === null || page.next_cursor === undefined
				? undefined
				: `orbit://tasks?${queryOf([
						["project", route.project],
						["query", route.query],
						["limit", route.limit],
						["cursor", page.next_cursor],
						["milestone", route.milestone],
						["cycle", route.cycle],
						["parent", route.parent],
					])}`;
		return { content: renderTaskList({ rows, nextUrl: next }), notes: ["Live"] };
	});

/** Up to COMMENT_LIMIT comments of a task, oldest first. */
const commentsOf = (taskId: string) =>
	allPages("list_comments", { task_id: taskId }, CommentPage, COMMENT_LIMIT).pipe(
		Effect.map((items) =>
			items.sort((a, b) => a.created_at.localeCompare(b.created_at)).slice(0, COMMENT_LIMIT),
		),
	);

/** The comments of a task, or undefined when they are hidden (`?comments=0`) or cannot be read. */
const commentsFor = (show: boolean, taskId: string) =>
	Effect.gen(function* () {
		if (!show) return undefined;
		return yield* optional(commentsOf(taskId));
	});

/** The identifier of the parent task: its identifier from get_task, else the raw id. */
const parentIdentifier = (task: Task) =>
	Effect.gen(function* () {
		const parentId = task.parent_task_id;
		if (parentId === null || parentId === undefined) return undefined;
		const parent = yield* optional(callAs("get_task", { task_id: parentId }, TaskSchema));
		return parent?.identifier ?? parentId;
	});

/** The raw answer of a view whose payload does not match its schema: fenced JSON, or the text. */
const rawView = (outcome: ToolOutcome): string =>
	[
		"```json",
		outcome.structuredContent === undefined
			? outcome.text
			: JSON.stringify(outcome.structuredContent, null, 2),
		"```",
		"",
	].join("\n");

/** Calls a view's main op. A payload that does not match ends the view with the raw answer instead of failing. */
const primaryAs = <A>(
	op: string,
	args: Record<string, string | number>,
	schema: Schema.Codec<A, unknown>,
): Effect.Effect<A, OrbitError | RawAnswer, OrbitMcp | OrbitConfig> =>
	Effect.gen(function* () {
		const outcome = yield* callOp(op, args);
		return yield* decodeOutcome(schema, outcome).pipe(
			Effect.mapError(
				() =>
					new RawAnswer({
						view: { content: rawView(outcome), notes: ["Live", "Unrecognised shape"] },
					}),
			),
		);
	});

const taskView = (route: Extract<OrbitRoute, { kind: "task" }>): ViewEffect =>
	Effect.gen(function* () {
		const outcome = yield* callOp("get_task", { task_id: route.ref });
		const task = yield* decodeOutcome(TaskSchema, outcome).pipe(
			Effect.orElseSucceed(() => undefined),
		);
		if (task === undefined) {
			return { content: rawView(outcome), notes: ["Live", "Unrecognised shape"] };
		}
		const projectId = task.project_id;
		const [statuses, labels, members, parent, comments] = yield* Effect.all(
			[
				projectId === undefined
					? Effect.succeed(new Map<string, string>())
					: statusNames(projectId),
				projectId === undefined ? Effect.succeed(new Map<string, string>()) : labelNames(projectId),
				memberNames,
				parentIdentifier(task),
				commentsFor(route.comments, task.id),
			],
			{ concurrency: "unbounded" },
		);
		const rendered: RenderedTask = {
			identifier: task.identifier,
			title: task.title,
			statusName:
				task.status_id === null || task.status_id === undefined
					? undefined
					: (statuses.get(task.status_id) ?? task.status_id),
			priority: task.priority ?? undefined,
			labels: (task.label_ids ?? []).map((id) => labels.get(id) ?? id),
			assignees: (task.assignee_ids ?? []).map((id) => members.get(id) ?? id),
			parent,
			milestoneId: task.milestone_id ?? undefined,
			cycleId: task.cycle_id ?? undefined,
			estimate: task.estimate ?? undefined,
			dueAt: task.due_at ?? undefined,
			createdAt: task.created_at ?? undefined,
			updatedAt: task.updated_at ?? undefined,
			url: task.url ?? undefined,
			version: task.version ?? undefined,
			description: task.description ?? undefined,
			comments: comments?.map(
				(comment): RenderedComment => ({
					author: members.get(comment.author_id ?? "") ?? comment.author_id ?? "unknown",
					createdAt: comment.created_at,
					body: comment.body ?? "",
				}),
			),
		};
		const notes = ["Live"];
		if (!route.comments) notes.push("Comments hidden");
		else if (comments === undefined) notes.push("Comments unavailable");
		return { content: renderTask(rendered), notes };
	});

const docView = (route: Extract<OrbitRoute, { kind: "doc" }>): ViewEffect =>
	Effect.gen(function* () {
		const config = yield* OrbitConfig;
		const doc = yield* primaryAs("get_doc", { page_id: route.id }, DocSchema);
		const content = renderDoc({
			id: doc.id,
			title: doc.title,
			kind: doc.kind ?? "page",
			version: doc.version ?? undefined,
			updatedAt: doc.updated_at ?? undefined,
			webUrl: `${config.url}/docs/${doc.id}`,
			markdown: doc.markdown ?? "",
		});
		return { content, notes: ["Live"] };
	});

const docsView = (route: Extract<OrbitRoute, { kind: "docs" }>): ViewEffect =>
	Effect.gen(function* () {
		const project = route.project === undefined ? undefined : yield* resolveProject(route.project);
		const page = yield* primaryAs("list_docs", argsOf({ project_id: project?.id }), DocPage);
		const nodes: DocTreeNode[] = page.items.map((doc) => ({
			id: doc.id,
			title: doc.title,
			kind: doc.kind ?? "page",
			parentId: doc.parent_id ?? null,
			position: doc.position ?? 0,
		}));
		return { content: renderDocsTree(nodes), notes: ["Live"] };
	});

const optionsOf = (property: Schema.Schema.Type<typeof PropertySchema>): string => {
	const source = property.config ?? property.options;
	const list =
		typeof source === "object" && source !== null && "options" in source ? source.options : source;
	if (!Array.isArray(list)) return "";
	return list
		.map((option: unknown) => {
			if (typeof option === "string") return option;
			if (typeof option === "object" && option !== null && "name" in option)
				return String(option.name);
			return "";
		})
		.filter((name) => name !== "")
		.join(", ");
};

const databaseView = (route: Extract<OrbitRoute, { kind: "database" }>): ViewEffect =>
	Effect.gen(function* () {
		const database = yield* primaryAs("get_database", { database_id: route.id }, DatabaseSchema);
		const content = renderDatabase({
			id: database.id,
			title: database.title,
			rowCount: database.row_count ?? 0,
			properties: database.properties.map((property) => ({
				name: property.name,
				type: property.type,
				options: optionsOf(property),
			})),
			views: (database.views ?? []).map((view) => ({
				id: view.id,
				name: view.name,
				type: view.type,
			})),
		});
		return { content, notes: ["Live"] };
	});

const rowsView = (route: Extract<OrbitRoute, { kind: "rows" }>): ViewEffect =>
	Effect.gen(function* () {
		const database = yield* primaryAs("get_database", { database_id: route.id }, DatabaseSchema);
		const page = yield* callAs(
			"query_database",
			argsOf({
				database_id: route.id,
				view_id: route.view,
				limit: route.limit,
				cursor: route.cursor,
			}),
			RowsPage,
		);
		const next =
			page.next_cursor === null || page.next_cursor === undefined
				? undefined
				: `orbit://db/${route.id}/rows?${queryOf([
						["view", route.view],
						["limit", route.limit],
						["cursor", page.next_cursor],
					])}`;
		const titleProperty = database.properties.find((property) => property.type === "title");
		const content = renderRows({
			title: database.title,
			titleColumn: titleProperty?.name ?? "title",
			columns: database.properties
				.filter((property) => property.type !== "title")
				.map((property) => property.name),
			rows: page.items.map((row) => ({ title: row.title, values: row.values ?? {} })),
			nextUrl: next,
		});
		return { content, notes: ["Live"] };
	});

const meView = (): ViewEffect =>
	Effect.gen(function* () {
		const me = yield* primaryAs("get_me", {}, MePayload);
		const content = renderMe({
			user: {
				displayName: me.user?.display_name ?? "service account",
				email: me.user?.email ?? "",
			},
			workspace: me.workspace?.name ?? "",
			tokenName: me.token?.name ?? "",
			scopes: me.token?.scopes ?? [],
			approvedProjects: (me.token?.project_ids ?? []).length,
		});
		return { content, notes: ["Live"] };
	});

const projectsView = (): ViewEffect =>
	Effect.gen(function* () {
		const page = yield* primaryAs("list_projects", {}, ProjectPage);
		const projects = page.items.map((project) => ({
			key: project.key,
			name: project.name,
			id: project.id,
		}));
		return { content: renderProjects(projects), notes: ["Live"] };
	});

const routeView = (route: OrbitRoute): ViewEffect => {
	if (route.kind === "index") return Effect.succeed({ content: INDEX });
	if (route.kind === "me") return meView();
	if (route.kind === "projects") return projectsView();
	if (route.kind === "tasks") return tasksView(route);
	if (route.kind === "task") return taskView(route);
	if (route.kind === "docs") return docsView(route);
	if (route.kind === "doc") return docView(route);
	if (route.kind === "database") return databaseView(route);
	return rowsView(route);
};

/** The view for a route. A payload that does not match ends the view with the raw answer. */
const viewFor = (route: OrbitRoute): Effect.Effect<View, OrbitError, OrbitMcp | OrbitConfig> =>
	routeView(route).pipe(Effect.catchTag("RawAnswer", (raw) => Effect.succeed(raw.view)));

/** Builds the `orbit://` handler. No request is sent until a view resolves. */
export const createOrbitHandler = async (
	options: OrbitHandlerOptions,
): Promise<OrbitProtocolHandler> => {
	const fallbackCwd = options.fallbackCwd ?? (() => process.cwd());
	const tokenResolves = await options.runtime.runPromise(
		OrbitClients.use((clients) => clients.forCwd(fallbackCwd())).pipe(
			Effect.as(true),
			Effect.catchTag("OrbitConfigError", () => Effect.succeed(false)),
		),
	);

	const resolve = async (
		url: InternalUrl,
		context?: Partial<ResolveContext>,
	): Promise<InternalResource> => {
		const parsed = parseOrbitUrl(url.href);
		if (!parsed.ok) throw new Error(parsed.message);
		if (parsed.route.kind === "index") {
			return { url: url.href, content: INDEX, contentType: "text/markdown" };
		}
		const cwd = context?.cwd ?? fallbackCwd();
		const view = await options.runtime
			.runPromise(withSession(cwd, viewFor(parsed.route)), { signal: context?.signal })
			.catch((error: unknown) => {
				throw new Error(error instanceof Error ? error.message : String(error));
			});
		return {
			url: url.href,
			content: view.content,
			contentType: "text/markdown",
			notes: view.notes ? [...view.notes] : undefined,
		};
	};

	return {
		scheme: SCHEME,
		spec: { backing: "remote", selectors: "lines", immutable: true },
		resolve,
		promptDoc: () =>
			tokenResolves
				? `\`orbit://\` reads Orbit views: orbit://me, orbit://projects, orbit://tasks?project=<KEY>, orbit://task/<IDENT>, orbit://docs?project=<KEY>, orbit://doc/<id>, orbit://db/<id> (rows at /rows). Read \`orbit://\` for every form.`
				: undefined,
	};
};
