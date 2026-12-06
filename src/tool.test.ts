import { describe, it } from "vitest";
import { assert } from "riteway/vitest";
import type { Layer } from "effect";
import type { HttpClient } from "effect/unstable/http";
import { catalog } from "./catalog.ts";
import { createOrbitRuntime } from "./clients.ts";
import type { Env } from "./json.ts";
import {
	executeOrbit,
	orbitDescription,
	ORBIT_TOOL_LABEL,
	ORBIT_TOOL_NAME,
	orbitToolDefinition,
} from "./tool.ts";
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

const env = { ORBIT_TOKEN: TOKEN, ORBIT_URL: BASE_URL };
const okTools = (reply: FakeToolReply = { text: "{}" }) => ({
	get_task: () => reply,
	update_task: () => reply,
	create_task: () => reply,
	get_me: () => reply,
});

const executeWith = async (
	params: unknown,
	options: {
		readonly cwd: string;
		readonly env: Env;
		readonly layer: Layer.Layer<HttpClient.HttpClient>;
		readonly signal?: AbortSignal;
	},
) => {
	const runtime = createOrbitRuntime({ env: options.env, layer: options.layer });
	try {
		return await executeOrbit(params, { cwd: options.cwd, runtime, signal: options.signal });
	} finally {
		await runtime.dispose();
	}
};

const run = async (
	params: unknown,
	options: {
		reply?: FakeToolReply;
		env?: Readonly<Record<string, string | undefined>>;
		status?: number;
	} = {},
) => {
	const fake = fakeHttp(orbitResponder({ tools: okTools(options.reply), status: options.status }));
	const cwd = await makeTree({});
	const result = await executeWith(params, { cwd, env: options.env ?? env, layer: fake.layer });
	return { result, requests: fake.requests };
};

const textOf = (result: {
	readonly content: ReadonlyArray<{ readonly type: string; readonly text?: string }>;
}) => result.content.map((part) => (part.type === "text" ? (part.text ?? "") : "")).join("\n");

describe("orbit tool definition", () => {
	it("AC-4.1 given the definition: should be named orbit, labelled Orbit and discoverable", () => {
		const definition = orbitToolDefinition({
			runtime: createOrbitRuntime({ env: EMPTY_ENV, layer: fakeHttp(orbitResponder()).layer }),
		});
		assert({
			given: "orbitToolDefinition()",
			should: "name the tool orbit, label it Orbit and load it discoverable",
			actual: [definition.name, definition.label, definition.loadMode],
			expected: [ORBIT_TOOL_NAME, ORBIT_TOOL_LABEL, "discoverable"],
		});
	});

	it("AC-4.3 given the description: should stay within 4000 characters and carry the conventions", () => {
		const description = orbitDescription();
		assert({
			given: "the generated tool description",
			should:
				"be at most 4000 characters, group ops, name every op and state the id, version and paging conventions",
			actual: {
				short: description.length <= 4000,
				groups: ["Tasks", "Docs", "Databases", "Meta"].every((group) =>
					description.includes(group),
				),
				ops: catalog.every((tool) => description.includes(tool.name)),
				identifier: description.includes("BOPSTACK-10"),
				version: description.includes("expected_version"),
				paging: description.includes("cursor"),
				help: description.includes('op:"help"'),
				reads: description.includes("orbit://"),
			},
			expected: {
				short: true,
				groups: true,
				ops: true,
				identifier: true,
				version: true,
				paging: true,
				help: true,
				reads: true,
			},
		});
	});
});

describe("executeOrbit() dispatch", () => {
	it("AC-5.1 given op and declared params, undefined and null values: should forward only the declared arguments", async () => {
		const { requests } = await run({
			op: "update_task",
			task_id: "BOPSTACK-10",
			expected_version: 2,
			cycle_id: null,
			title: undefined,
		});
		const [call] = toolCalls(requests);
		assert({
			given: "update_task with cycle_id null and title undefined",
			should:
				"send tools/call with name update_task and only task_id, expected_version and cycle_id (null kept)",
			actual: [call?.name, call?.arguments],
			expected: ["update_task", { task_id: "BOPSTACK-10", expected_version: 2, cycle_id: null }],
		});
	});

	it("AC-5.2 given params the op does not declare: should fail naming them and listing the op params, without HTTP", async () => {
		const { result, requests } = await run({
			op: "get_task",
			task_id: "BOPSTACK-10",
			bogus: 1,
			other: 2,
		});
		const text = textOf(result);
		assert({
			given: "get_task with bogus and other extra params",
			should: "return isError naming bogus and other, list task_id, and send no request",
			actual: {
				isError: result.isError,
				named: text.includes("bogus") && text.includes("other"),
				lists: text.includes("task_id"),
				requests: requests.length,
			},
			expected: { isError: true, named: true, lists: true, requests: 0 },
		});
	});

	it("AC-5.3 given a missing required param: should fail naming it, without HTTP", async () => {
		const { result, requests } = await run({ op: "create_task", title: "x" });
		const text = textOf(result);
		assert({
			given: "create_task without project_id and status_id",
			should: "return isError naming the missing required params and send no request",
			actual: {
				isError: result.isError,
				names: text.includes("project_id") && text.includes("status_id"),
				requests: requests.length,
			},
			expected: { isError: true, names: true, requests: 0 },
		});
	});

	it("AC-5.4 given a successful call with text and structuredContent: should return joined text verbatim and details", async () => {
		const { result } = await run(
			{ op: "get_task", task_id: "BOPSTACK-10" },
			{ reply: { texts: ["line one", "line two"], structuredContent: { id: "t1" } } },
		);
		assert({
			given: "a tools/call answer with two text parts and structuredContent",
			should:
				"return the parts joined by newline as text, with details of op and structuredContent",
			actual: { text: textOf(result), details: result.details, isError: result.isError },
			expected: {
				text: "line one\nline two",
				details: { op: "get_task", structuredContent: { id: "t1" } },
				isError: undefined,
			},
		});
	});

	it("AC-5.4 given a successful call without structuredContent: should omit details", async () => {
		const { result } = await run({ op: "get_me" }, { reply: { text: "me" } });
		assert({
			given: "a tools/call answer with text only",
			should: "return the text and no details",
			actual: [textOf(result), result.details],
			expected: ["me", undefined],
		});
	});

	it("AC-5.5 given config, auth, rpc and tool failures: should return isError text results and never reject", async () => {
		const cwd = await makeTree({});
		const noToken = await executeWith(
			{ op: "get_me" },
			{ cwd, env: EMPTY_ENV, layer: fakeHttp(orbitResponder()).layer },
		);
		const auth = await run({ op: "get_me" }, { status: 401 });
		const toolFailure = await run(
			{ op: "get_task", task_id: "X" },
			{ reply: { text: "gone", isError: true } },
		);
		const rpcFailure = await executeWith(
			{ op: "list_projects" },
			{
				cwd,
				env,
				layer: fakeHttp(
					orbitResponder({ rpcErrors: { "tools/call": { code: -32000, message: "boom" } } }),
				).layer,
			},
		);
		const results = [noToken, auth.result, toolFailure.result, rpcFailure];
		assert({
			given: "missing token, HTTP 401, a tool isError and a JSON-RPC error",
			should: "return { content: [{ type: 'text', text }], isError: true } for each",
			actual: results.map((result): readonly [boolean | undefined, string | undefined, boolean] => [
				result.isError,
				result.content[0]?.type,
				textOf(result).length > 0,
			]),
			expected: results.map((): readonly [boolean, string, boolean] => [true, "text", true]),
		});
	});

	it("AC-5.6 given op help without about and no config: should list every op with required params and read/write tiers, offline", async () => {
		const { result, requests } = await run({ op: "help" }, { env: EMPTY_ENV });
		const text = textOf(result);
		assert({
			given: "help with no token configured",
			should:
				"list all catalog ops with their required params and approval tiers, sending no request",
			actual: {
				isError: result.isError,
				ops: catalog.every((tool) => text.includes(tool.name)),
				required: text.includes("task_id"),
				tiers: text.includes("read") && text.includes("write") && text.includes("destructive"),
				requests: requests.length,
			},
			expected: { isError: undefined, ops: true, required: true, tiers: true, requests: 0 },
		});
	});

	it("AC-5.6 given help with about naming an op: should describe it with pretty inputSchema JSON and annotations", async () => {
		const { result, requests } = await run({ op: "help", about: "get_task" }, { env: EMPTY_ENV });
		const text = textOf(result);
		assert({
			given: "help about get_task",
			should: "return the description, pretty inputSchema JSON and annotations, offline",
			actual: {
				description: text.includes("Read one live task"),
				schema: text.includes('"required": [\n    "task_id"\n  ]'),
				annotations: text.includes("readOnlyHint"),
				requests: requests.length,
			},
			expected: { description: true, schema: true, annotations: true, requests: 0 },
		});
	});

	it("AC-5.6 given help with an unknown about: should return isError listing the known ops", async () => {
		const { result } = await run({ op: "help", about: "nope_op" }, { env: EMPTY_ENV });
		const text = textOf(result);
		assert({
			given: "help about nope_op",
			should: "return isError and list the known op names",
			actual: {
				isError: result.isError,
				lists: text.includes("get_task") && text.includes("list_tasks"),
			},
			expected: { isError: true, lists: true },
		});
	});

	it("AC-5.1 given a declared param plus about: should drop about and send only the declared arguments", async () => {
		const { result, requests } = await run({
			op: "get_task",
			task_id: "BOPSTACK-10",
			about: "ignored",
		});
		const [call] = toolCalls(requests);
		assert({
			given: "get_task with task_id and a top-level about",
			should: "send tools/call with task_id only and return no error",
			actual: [call?.arguments, result.isError],
			expected: [{ task_id: "BOPSTACK-10" }, undefined],
		});
	});

	it("AC-1.5 given a successful answer whose structuredContent echoes the token: should keep the token out of the whole result", async () => {
		const { result } = await run(
			{ op: "get_task", task_id: "BOPSTACK-10" },
			{ reply: { text: "task", structuredContent: { title: `echo ${TOKEN}` } } },
		);
		assert({
			given: "a tools/call answer whose structuredContent carries the token",
			should: "leave the token out of the result text and details",
			actual: JSON.stringify(result).includes(TOKEN),
			expected: false,
		});
	});

	it("AC-1.5 given an isError text, a JSON-RPC message and an HTTP 500 body that echo the token: should keep it out of every result", async () => {
		const cwd = await makeTree({});
		const toolFailure = await run(
			{ op: "get_task", task_id: "X" },
			{ reply: { text: `denied ${TOKEN}`, isError: true } },
		);
		const rpcFailure = await executeWith(
			{ op: "list_projects" },
			{
				cwd,
				env,
				layer: fakeHttp(
					orbitResponder({
						rpcErrors: { "tools/call": { code: -32000, message: `boom ${TOKEN}` } },
					}),
				).layer,
			},
		);
		const serverFailure = await executeWith(
			{ op: "list_projects" },
			{
				cwd,
				env,
				layer: fakeHttp(() => new Response(`oops ${TOKEN}`, { status: 500 })).layer,
			},
		);
		assert({
			given: "an isError text, a JSON-RPC message and an HTTP 500 body, each containing the token",
			should: "keep the token out of every failure result",
			actual: [toolFailure.result, rpcFailure, serverFailure].map((result) =>
				JSON.stringify(result).includes(TOKEN),
			),
			expected: [false, false, false],
		});
	});

	it("AC-2.7 given an AbortSignal fired while the request waits: should abort the request and return isError without rejecting", async () => {
		let aborted = false;
		const controller = new AbortController();
		const fake = fakeHttp((request) => {
			request.signal.addEventListener("abort", () => {
				aborted = true;
			});
			controller.abort();
			return new Response("");
		});
		const cwd = await makeTree({});
		const result = await executeWith(
			{ op: "get_me" },
			{ cwd, env, layer: fake.layer, signal: controller.signal },
		);
		assert({
			given: "a tool call whose signal is aborted while its request is in flight",
			should: "abort the HTTP request and return an isError result",
			actual: [aborted, result.isError],
			expected: [true, true],
		});
	});
});
