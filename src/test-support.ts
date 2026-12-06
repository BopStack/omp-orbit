// Shared fakes for unit tests. No network: an in-memory HttpClient answers Orbit's JSON-RPC surface.
import { Effect, Layer, Redacted, Schema } from "effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/unstable/http";
import { afterAll } from "vitest";
import { dirname, join } from "node:path";
import type { OrbitConfigValue } from "./config.ts";

export const TOKEN = "tok-SECRET-123";
export const BASE_URL = "https://orbit.test";

export const connection = (overrides: Partial<OrbitConfigValue> = {}): OrbitConfigValue => ({
	url: BASE_URL,
	token: Redacted.make(TOKEN),
	source: "test",
	...overrides,
});

export interface RecordedRequest {
	readonly method: string;
	readonly url: string;
	readonly headers: Readonly<Record<string, string>>;
	readonly body: unknown;
	readonly signal: AbortSignal;
}

export type Responder = (request: RecordedRequest) => Response | Promise<Response>;

/** An in-memory HttpClient. Every request is recorded before `respond` answers it. */
export const fakeHttp = (respond: Responder) => {
	const requests: RecordedRequest[] = [];
	const client = HttpClient.make((request, url, signal) =>
		Effect.tryPromise({
			try: async () => {
				const recorded: RecordedRequest = {
					method: request.method,
					url: url.href,
					headers: { ...request.headers },
					body: parseBody(request.body),
					signal,
				};
				requests.push(recorded);
				return HttpClientResponse.fromWeb(request, await respond(recorded));
			},
			catch: (cause) =>
				new HttpClientError.HttpClientError({
					reason: new HttpClientError.TransportError({ request, cause }),
				}),
		}),
	);
	return { client, layer: Layer.succeed(HttpClient.HttpClient, client), requests };
};

const parseBody = (body: { readonly _tag: string }): unknown =>
	body._tag === "Uint8Array" && "text" in body && typeof body.text === "string"
		? JSON.parse(body.text)
		: undefined;

const RpcRequest = Schema.Struct({
	id: Schema.optionalKey(Schema.Finite),
	method: Schema.String,
	params: Schema.optionalKey(Schema.Unknown),
});

const CallParams = Schema.Struct({
	name: Schema.String,
	arguments: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
});

/** The JSON-RPC calls a recorded request carried, for assertions. */
export const rpcOf = (request: RecordedRequest) =>
	Schema.decodeUnknownSync(RpcRequest)(request.body);

export const callOf = (request: RecordedRequest) =>
	Schema.decodeUnknownSync(CallParams)(rpcOf(request).params);

export const toolCalls = (requests: ReadonlyArray<RecordedRequest>) =>
	requests
		.filter((request) => rpcOf(request).method === "tools/call")
		.map((request) => ({ ...callOf(request), headers: request.headers }));

export interface FakeToolReply {
	readonly text?: string;
	readonly texts?: ReadonlyArray<string>;
	readonly structuredContent?: unknown;
	readonly isError?: boolean;
}

export interface FakeRpcError {
	readonly code: number;
	readonly message: string;
}

export interface OrbitFakeOptions {
	/** Tool name → reply. Missing tools answer with JSON-RPC "Unknown tool". */
	readonly tools?: Readonly<
		Record<string, (args: Readonly<Record<string, unknown>>) => FakeToolReply>
	>;
	/** Method or tool name → JSON-RPC error. */
	readonly rpcErrors?: Readonly<Record<string, FakeRpcError>>;
	/** Answer every POST with this HTTP status and an empty body. */
	readonly status?: number;
	readonly headers?: Readonly<Record<string, string>>;
	readonly sse?: boolean;
	readonly toolsList?: unknown;
}

export const fixtureTools: unknown = await Bun.file(
	new URL("../test/fixtures/tools-list.json", import.meta.url),
).json();

const jsonResponse = (body: unknown, headers: Readonly<Record<string, string>>): Response =>
	new Response(JSON.stringify(body), {
		status: 200,
		headers: { "content-type": "application/json", ...headers },
	});

/** Answers Orbit's MCP surface: initialize, tools/list, tools/call, notifications. */
export const orbitResponder =
	(options: OrbitFakeOptions = {}): Responder =>
	(request) => {
		if (options.status !== undefined) {
			return new Response("", { status: options.status, headers: options.headers });
		}
		const rpc = rpcOf(request);
		if (rpc.id === undefined) {
			return new Response(null, { status: 202, headers: options.headers });
		}
		const outcome = dispatch(rpc.method, rpc.params, options);
		const message = { jsonrpc: "2.0", id: rpc.id, ...outcome };
		if (options.sse) {
			const noise = JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: {} });
			return new Response(
				`event: message\ndata: ${noise}\n\nevent: message\ndata: ${JSON.stringify(message)}\n\n`,
				{
					headers: { "content-type": "text/event-stream", ...options.headers },
				},
			);
		}
		return jsonResponse(message, options.headers ?? {});
	};

const dispatch = (
	method: string,
	params: unknown,
	options: OrbitFakeOptions,
): { result: unknown } | { error: FakeRpcError } => {
	const rpcError = options.rpcErrors?.[method];
	if (rpcError) return { error: rpcError };
	if (method === "initialize") {
		return {
			result: {
				protocolVersion: "2025-06-18",
				capabilities: { tools: {} },
				serverInfo: { name: "orbit", version: "0.4.1" },
				instructions: "fake orbit",
			},
		};
	}
	if (method === "tools/list") {
		return { result: options.toolsList ?? fixtureTools };
	}
	if (method === "tools/call") {
		const call = Schema.decodeUnknownSync(CallParams)(params);
		const toolError = options.rpcErrors?.[call.name];
		if (toolError) return { error: toolError };
		const handler = options.tools?.[call.name];
		if (!handler) return { error: { code: -32602, message: "Unknown tool" } };
		const reply = handler(call.arguments ?? {});
		const texts = reply.texts ?? [reply.text ?? ""];
		return {
			result: {
				content: texts.map((text) => ({ type: "text", text })),
				...(reply.structuredContent === undefined
					? {}
					: { structuredContent: reply.structuredContent }),
				isError: reply.isError ?? false,
			},
		};
	}
	return { error: { code: -32601, message: `Method not found: ${method}` } };
};

/** Every tree made by makeTree in this file; all are removed once the file's tests finish. */
const trees: string[] = [];

afterAll(async () => {
	await Promise.all(trees.map((root) => Bun.$`rm -rf ${root}`.quiet()));
});

/** Fails when a .env above the test trees exists: resolveConfig would read it in the no-token tests. Only stats the file. */
export const assertNoAncestorEnv = async (dir: string): Promise<void> => {
	for (let current = dirname(dir); ; current = dirname(current)) {
		const file = join(current, ".env");
		if (await Bun.file(file).exists()) {
			throw new Error(
				`${file} exists above the test trees; the no-token tests would read it. Move it aside to run them.`,
			);
		}
		if (dirname(current) === current) return;
	}
};

/** A temporary directory tree with the given files (relative path → content). */
export const makeTree = async (files: Readonly<Record<string, string>>): Promise<string> => {
	const root = `/tmp/omp-orbit-test-${crypto.randomUUID()}`;
	trees.push(root);
	for (const [path, content] of Object.entries(files)) {
		await Bun.write(`${root}/${path}`, content);
	}
	return root;
};

/** Environment with no ORBIT_* keys, so a test never reads the developer's real config. */
export const EMPTY_ENV: Readonly<Record<string, string | undefined>> = {};
