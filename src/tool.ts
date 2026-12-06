import { Effect, Layer, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/unstable/http";
import type { AgentToolResult } from "@oh-my-pi/pi-coding-agent";
import { approvalFor, type ApprovalDecision } from "./approval.ts";
import { type CatalogTool, type JsonObject } from "./catalog-render.ts";
import { catalog } from "./catalog.ts";
import { resolveConfig } from "./config.ts";
import { type OrbitError } from "./errors.ts";
import { checkArgs, HELP_OP, mergedParameters, OP_NAMES, paramsOf } from "./params.ts";
import { orbitMcpFor } from "./mcp.ts";

export const ORBIT_TOOL_NAME = "orbit";
export const ORBIT_TOOL_LABEL = "Orbit";

type Env = Readonly<Record<string, string | undefined>>;

const isParamsRecord = Schema.is(Schema.Record(Schema.String, Schema.Unknown));

export interface ExecuteOptions {
	/** Directory the `.env` search starts from (the session cwd). */
	readonly cwd: string;
	/** Environment for the token lookup; defaults to the process environment. */
	readonly env?: Env;
	/** HTTP layer; defaults to the fetch-based client. Tests inject a fake. */
	readonly layer?: Layer.Layer<HttpClient.HttpClient>;
	readonly signal?: AbortSignal;
}

export interface OrbitDetails {
	readonly op: string;
	readonly structuredContent?: unknown;
}

export type OrbitToolResult = AgentToolResult<OrbitDetails | undefined>;

const failure = (text: string): OrbitToolResult => ({
	content: [{ type: "text", text }],
	isError: true,
});

const TIER_LABEL = (tool: CatalogTool): string => {
	const decision = approvalFor({ op: tool.name });
	if (decision === "read") return "read";
	if (typeof decision === "object") return "destructive";
	return decision;
};

const requiredOf = (tool: CatalogTool): ReadonlyArray<string> => paramsOf(tool).required;

const compactLine = (tool: CatalogTool): string => {
	const required = requiredOf(tool);
	return `- ${tool.name} [${TIER_LABEL(tool)}] required: ${required.length === 0 ? "none" : required.join(", ")}`;
};

const helpList = (): string =>
	[
		"# orbit op help",
		"",
		"Tiers: read (no change), write (changes data), destructive (deletes or trashes data; needs approval).",
		"",
		...catalog.map(compactLine),
		"",
		`Use op "help" with about "<op>" for one op's full schema. Known ops: ${OP_NAMES.join(", ")}.`,
	].join("\n");

const helpFor = (name: string): OrbitToolResult => {
	const tool = catalog.find((candidate) => candidate.name === name);
	if (tool === undefined) {
		return failure(`Unknown op "${name}". Known ops: ${OP_NAMES.join(", ")}.`);
	}
	const body = [
		`# ${tool.name}`,
		"",
		tool.description,
		"",
		`Tier: ${TIER_LABEL(tool)}`,
		`Annotations: ${JSON.stringify(tool.annotations)}`,
		"",
		JSON.stringify(tool.inputSchema, null, 2),
	].join("\n");
	return { content: [{ type: "text", text: body }], details: { op: "help" } };
};

/** Executes one `orbit` op. Never rejects: every failure is an isError text result. */
export const executeOrbit = async (
	params: unknown,
	options: ExecuteOptions,
): Promise<OrbitToolResult> => {
	const input = isParamsRecord(params) ? params : {};
	const op = input["op"];
	if (typeof op !== "string" || op === "") {
		return failure(`Missing "op". Use one of: ${OP_NAMES.join(", ")}, or "${HELP_OP}".`);
	}
	if (op === HELP_OP) {
		const about = input["about"];
		if (typeof about !== "string" || about === "")
			return { content: [{ type: "text", text: helpList() }] };
		return helpFor(about);
	}
	const checked = checkArgs(op, input);
	if (!checked.ok) return failure(checked.message);

	const env = options.env ?? process.env;
	const layer = options.layer ?? FetchHttpClient.layer;
	const program = Effect.gen(function* () {
		const config = yield* resolveConfig({ cwd: options.cwd, env });
		const http = yield* HttpClient.HttpClient;
		return yield* orbitMcpFor(config, http).callTool(op, checked.args);
	}).pipe(Effect.provide(layer));

	return Effect.runPromise(
		Effect.match(program, {
			onFailure: (error: OrbitError) => failure(error.message),
			onSuccess: (result): OrbitToolResult => ({
				content: [{ type: "text", text: result.text }],
				...(result.structuredContent === undefined
					? {}
					: { details: { op, structuredContent: result.structuredContent } }),
			}),
		}),
		{ signal: options.signal },
	).catch((cause: unknown) => failure(cause instanceof Error ? cause.message : String(cause)));
};

const groupOf = (name: string): string => {
	if (name.includes("doc")) return "Docs";
	if (/database|row|propert|view|template/u.test(name)) return "Databases";
	if (/task|comment|cycle|milestone|label|status|member/u.test(name)) return "Tasks";
	return "Meta";
};

const description = (): string => {
	const lines = ["Tasks", "Docs", "Databases", "Meta"].map((group) => {
		const members = catalog
			.filter((tool) => groupOf(tool.name) === group)
			.map((tool) => {
				const required = requiredOf(tool).map((name) => `${name}*`);
				return `- ${tool.name}(${required.join(", ")})`;
			});
		return [`${group}:`, ...members].join("\n");
	});
	return [
		"Orbit (tasks, docs, databases) as ops. Select the op with `op`; `*` marks a required param.",
		'`op:"help"` lists ops; `op:"help", about:"<op>"` gives one op\'s full schema.',
		"Conventions: task_id accepts the UUID or the identifier (BOPSTACK-10). update_*, delete_task and update_doc need expected_version from the matching get_*. List ops page with cursor (next_cursor). Destructive ops ask for approval.",
		"Read views: orbit:// (index), orbit://tasks?project=, orbit://task/<id>, orbit://docs?project=, orbit://doc/<id>, orbit://db/<id>, orbit://me, orbit://projects.",
		"",
		...lines,
	].join("\n");
};

/** The tool's description, generated from the catalog. At most 4000 characters. */
export const orbitDescription = (): string => description();

/** The merged JSON Schema of the tool's parameters (wrapped by the host with its TypeBox helper). */
export const orbitParameters = (): JsonObject => mergedParameters();

export interface OrbitToolDefinitionShape {
	readonly name: string;
	readonly label: string;
	readonly description: string;
	readonly loadMode: "discoverable";
	readonly parameters: JsonObject;
	readonly approval: (args: unknown) => ApprovalDecision;
	readonly execute: (
		toolCallId: string,
		args: unknown,
		signal: AbortSignal | undefined,
		onUpdate: unknown,
		ctx: { readonly cwd: string },
	) => Promise<OrbitToolResult>;
}

/** The `orbit` tool, without host wrapping. `execute` reads the session cwd from its context. */
export const orbitToolDefinition = (
	options: Omit<ExecuteOptions, "cwd" | "signal"> = {},
): OrbitToolDefinitionShape => ({
	name: ORBIT_TOOL_NAME,
	label: ORBIT_TOOL_LABEL,
	description: orbitDescription(),
	loadMode: "discoverable",
	parameters: orbitParameters(),
	approval: (args: unknown) => approvalFor(args),
	execute: (_toolCallId, args, signal, _onUpdate, ctx) =>
		executeOrbit(args, { ...options, cwd: ctx.cwd, signal: signal ?? undefined }),
});
