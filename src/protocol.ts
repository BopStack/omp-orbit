import { Effect, Layer, Schema } from "effect";
import { HttpClient } from "effect/unstable/http";
import type {
	InternalResource,
	InternalUrl,
	ResolveContext,
} from "@oh-my-pi/pi-coding-agent/internal-urls";
import { resolveConfig } from "./config.ts";
import { type OrbitError, OrbitHttpError, OrbitInputError } from "./errors.ts";
import { type OrbitMcpShape, orbitMcpFor } from "./mcp.ts";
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

type Env = Readonly<Record<string, string | undefined>>;

export interface OrbitHandlerOptions {
	/** HTTP layer; the production default is the fetch client, tests inject a fake. */
	readonly layer: Layer.Layer<HttpClient.HttpClient>;
	/** Environment for the token lookup; defaults to the process environment. */
	readonly env?: Env;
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

interface ViewContext {
	readonly mcp: OrbitMcpShape;
	readonly baseUrl: string;
}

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
	estimate: Schema.optionalKey(Schema.NullOr(Schema.Number)),
	due_at: NullableString,
	created_at: NullableString,
	updated_at: NullableString,
	url: NullableString,
	version: Schema.optionalKey(Schema.NullOr(Schema.Number)),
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
			body: Schema.String,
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
	version: Schema.optionalKey(Schema.NullOr(Schema.Number)),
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
			position: Schema.optionalKey(Schema.NullOr(Schema.Number)),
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
	row_count: Schema.optionalKey(Schema.NullOr(Schema.Number)),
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

const shapeError = (op: string) =>
	new OrbitHttpError({ message: `Orbit's ${op} result has an unexpected shape.` });

/** The JSON text of a result, when Orbit answered with text only. */
const jsonText = (text: string): unknown => {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
};

/** Calls one op and decodes its structuredContent (or its JSON text) with the given schema. */
const callAs = <A>(
	mcp: OrbitMcpShape,
	op: string,
	args: Record<string, string | number>,
	schema: Schema.Codec<A, unknown>,
): Effect.Effect<A, OrbitError> =>
	mcp
		.callTool(op, args)
		.pipe(
			Effect.flatMap((outcome) =>
				Schema.decodeUnknownEffect(schema)(
					outcome.structuredContent ?? jsonText(outcome.text),
				).pipe(Effect.mapError(() => shapeError(op))),
			),
		);

/** A lookup that may fail without failing the whole view: the caller falls back to raw ids. */
const optional = <A>(effect: Effect.Effect<A, OrbitError>): Effect.Effect<A | undefined, never> =>
	effect.pipe(
		Effect.catchTags({
			OrbitConfigError: () => Effect.succeed(undefined),
			OrbitAuthError: () => Effect.succeed(undefined),
			OrbitHttpError: () => Effect.succeed(undefined),
			OrbitRpcError: () => Effect.succeed(undefined),
			OrbitToolError: () => Effect.succeed(undefined),
			OrbitInputError: () => Effect.succeed(undefined),
		}),
	);

const resolveProject = (
	ref: string,
	ctx: ViewContext,
): Effect.Effect<{ readonly id: string; readonly key: string }, OrbitError> =>
	Effect.gen(function* () {
		const page = yield* callAs(ctx.mcp, "list_projects", {}, ProjectPage);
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

const namesById = (
	items: ReadonlyArray<{ readonly id: string; readonly name: string }>,
): Map<string, string> => new Map(items.map((item) => [item.id, item.name]));

const statusNames = (ctx: ViewContext, projectId: string) =>
	optional(callAs(ctx.mcp, "list_task_statuses", { project_id: projectId }, NamedPage)).pipe(
		Effect.map((page) => (page === undefined ? new Map<string, string>() : namesById(page.items))),
	);

const labelNames = (ctx: ViewContext, projectId: string) =>
	optional(callAs(ctx.mcp, "list_labels", { project_id: projectId }, NamedPage)).pipe(
		Effect.map((page) => (page === undefined ? new Map<string, string>() : namesById(page.items))),
	);

const memberNames = (ctx: ViewContext) =>
	optional(callAs(ctx.mcp, "list_members", {}, MemberPage)).pipe(
		Effect.map((page) =>
			page === undefined
				? new Map<string, string>()
				: new Map(page.items.map((member) => [member.user_id, member.display_name])),
		),
	);

const tasksView = (
	route: Extract<OrbitRoute, { kind: "tasks" }>,
	ctx: ViewContext,
): Effect.Effect<View, OrbitError> =>
	Effect.gen(function* () {
		const project =
			route.project === undefined ? undefined : yield* resolveProject(route.project, ctx);
		const page = yield* callAs(
			ctx.mcp,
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
		const statuses = new Map<string, string>();
		for (const projectId of new Set(
			page.items.map((task) => task.project_id).filter((id) => id !== undefined),
		)) {
			for (const [id, name] of yield* statusNames(ctx, projectId)) statuses.set(id, name);
		}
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

const commentsOf = (taskId: string, ctx: ViewContext) =>
	Effect.gen(function* () {
		const all: Array<Schema.Schema.Type<typeof CommentPage>["items"][number]> = [];
		let cursor: string | undefined;
		for (let page = 0; page < 20 && all.length < 200; page++) {
			const result = yield* callAs(
				ctx.mcp,
				"list_comments",
				argsOf({ task_id: taskId, cursor }),
				CommentPage,
			);
			all.push(...result.items);
			if (result.next_cursor === null || result.next_cursor === undefined) break;
			cursor = result.next_cursor;
		}
		return all.sort((a, b) => a.created_at.localeCompare(b.created_at)).slice(0, 200);
	});

const taskView = (
	route: Extract<OrbitRoute, { kind: "task" }>,
	ctx: ViewContext,
): Effect.Effect<View, OrbitError> =>
	Effect.gen(function* () {
		const task: Task = yield* callAs(ctx.mcp, "get_task", { task_id: route.ref }, TaskSchema);
		const projectId = task.project_id;
		const statuses =
			projectId === undefined ? new Map<string, string>() : yield* statusNames(ctx, projectId);
		const labels =
			projectId === undefined ? new Map<string, string>() : yield* labelNames(ctx, projectId);
		const members = yield* memberNames(ctx);
		const parentIdent =
			task.parent_task_id === null || task.parent_task_id === undefined
				? undefined
				: yield* optional(
						callAs(ctx.mcp, "get_task", { task_id: task.parent_task_id }, TaskSchema),
					).pipe(Effect.map((parent) => parent?.identifier ?? task.parent_task_id ?? undefined));
		const comments = route.comments ? yield* commentsOf(task.id, ctx) : undefined;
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
			parent: parentIdent,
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
					body: comment.body,
				}),
			),
		};
		const notes = route.comments ? ["Live"] : ["Live", "Comments hidden"];
		return { content: renderTask(rendered), notes };
	});

const docView = (
	route: Extract<OrbitRoute, { kind: "doc" }>,
	ctx: ViewContext,
): Effect.Effect<View, OrbitError> =>
	Effect.gen(function* () {
		const doc = yield* callAs(ctx.mcp, "get_doc", { page_id: route.id }, DocSchema);
		const content = renderDoc({
			id: doc.id,
			title: doc.title,
			kind: doc.kind ?? "page",
			version: doc.version ?? undefined,
			updatedAt: doc.updated_at ?? undefined,
			webUrl: `${ctx.baseUrl}/docs/${doc.id}`,
			markdown: doc.markdown ?? "",
		});
		return { content, notes: ["Live"] };
	});

const docsView = (
	route: Extract<OrbitRoute, { kind: "docs" }>,
	ctx: ViewContext,
): Effect.Effect<View, OrbitError> =>
	Effect.gen(function* () {
		const project =
			route.project === undefined ? undefined : yield* resolveProject(route.project, ctx);
		const page = yield* callAs(ctx.mcp, "list_docs", argsOf({ project_id: project?.id }), DocPage);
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
		typeof source === "object" && source !== null && "options" in source
			? (source as { options: unknown }).options
			: source;
	if (!Array.isArray(list)) return "";
	return list
		.map((option: unknown) => {
			if (typeof option === "string") return option;
			if (typeof option === "object" && option !== null && "name" in option)
				return String((option as { name: unknown }).name);
			return "";
		})
		.filter((name) => name !== "")
		.join(", ");
};

const databaseView = (
	route: Extract<OrbitRoute, { kind: "database" }>,
	ctx: ViewContext,
): Effect.Effect<View, OrbitError> =>
	Effect.gen(function* () {
		const database = yield* callAs(
			ctx.mcp,
			"get_database",
			{ database_id: route.id },
			DatabaseSchema,
		);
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

const rowsView = (
	route: Extract<OrbitRoute, { kind: "rows" }>,
	ctx: ViewContext,
): Effect.Effect<View, OrbitError> =>
	Effect.gen(function* () {
		const database = yield* callAs(
			ctx.mcp,
			"get_database",
			{ database_id: route.id },
			DatabaseSchema,
		);
		const page = yield* callAs(
			ctx.mcp,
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
		const content = renderRows({
			title: database.title,
			columns: database.properties.map((property) => property.name),
			rows: page.items.map((row) => ({ title: row.title, values: row.values ?? {} })),
			nextUrl: next,
		});
		return { content, notes: ["Live"] };
	});

const meView = (ctx: ViewContext): Effect.Effect<View, OrbitError> =>
	Effect.gen(function* () {
		const me = yield* callAs(ctx.mcp, "get_me", {}, MePayload);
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

const projectsView = (ctx: ViewContext): Effect.Effect<View, OrbitError> =>
	Effect.gen(function* () {
		const page = yield* callAs(ctx.mcp, "list_projects", {}, ProjectPage);
		const projects = page.items.map((project) => ({
			key: project.key,
			name: project.name,
			id: project.id,
		}));
		return { content: renderProjects(projects), notes: ["Live"] };
	});

const viewFor = (route: OrbitRoute, ctx: ViewContext): Effect.Effect<View, OrbitError> => {
	if (route.kind === "index") return Effect.succeed({ content: INDEX });
	if (route.kind === "me") return meView(ctx);
	if (route.kind === "projects") return projectsView(ctx);
	if (route.kind === "tasks") return tasksView(route, ctx);
	if (route.kind === "task") return taskView(route, ctx);
	if (route.kind === "docs") return docsView(route, ctx);
	if (route.kind === "doc") return docView(route, ctx);
	if (route.kind === "database") return databaseView(route, ctx);
	return rowsView(route, ctx);
};

/** Builds the `orbit://` handler. Config and HTTP come from the layer; no request is sent until a view resolves. */
export const createOrbitHandler = async (
	options: OrbitHandlerOptions,
): Promise<OrbitProtocolHandler> => {
	const env = options.env ?? process.env;
	const fallbackCwd = options.fallbackCwd ?? (() => process.cwd());
	const tokenResolves = await Effect.runPromise(
		resolveConfig({ cwd: fallbackCwd(), env }).pipe(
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
		const cwd = context?.cwd ?? fallbackCwd();
		if (parsed.route.kind === "index") {
			return { url: url.href, content: INDEX, contentType: "text/markdown" };
		}
		const program = Effect.gen(function* () {
			const config = yield* resolveConfig({ cwd, env });
			const http = yield* HttpClient.HttpClient;
			const ctx: ViewContext = { mcp: orbitMcpFor(config, http), baseUrl: config.url };
			return yield* viewFor(parsed.route, ctx);
		}).pipe(Effect.provide(options.layer));
		const view = await Effect.runPromise(program, { signal: context?.signal }).catch(
			(error: unknown) => {
				throw new Error(error instanceof Error ? error.message : String(error));
			},
		);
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
