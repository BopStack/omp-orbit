import { Context, Effect, Layer, Redacted, Schema, Semaphore } from "effect";
import { HttpClient, HttpClientRequest, type HttpClientError } from "effect/unstable/http";
import { type ListToolsPayload, ListToolsPayloadSchema } from "./catalog-render.ts";
import { OrbitConfig, type OrbitConfigValue } from "./config.ts";
import {
	OrbitAuthError,
	type OrbitError,
	OrbitHttpError,
	OrbitRpcError,
	OrbitToolError,
	redact,
} from "./errors.ts";
import { signatureOf } from "./params.ts";

export const MCP_PROTOCOL_VERSION = "2025-06-18";
const REQUEST_TIMEOUT = "30 seconds";
const CLIENT_INFO = { name: "omp-orbit", version: "0.1.0" };
const INVALID_ARGUMENTS_CODE = -32602;

export type OrbitConnection = Pick<OrbitConfigValue, "url" | "token">;

export interface ToolOutcome {
	/** Text content parts joined by newlines, verbatim. */
	readonly text: string;
	readonly structuredContent?: unknown;
}

export interface OrbitMcpShape {
	readonly listTools: Effect.Effect<ListToolsPayload, OrbitError>;
	readonly callTool: (
		op: string,
		args: Readonly<Record<string, unknown>>,
	) => Effect.Effect<ToolOutcome, OrbitError>;
}

const RpcError = Schema.Struct({ code: Schema.Number, message: Schema.String });

const RpcEnvelope = Schema.Struct({
	id: Schema.optionalKey(Schema.Unknown),
	result: Schema.optionalKey(Schema.Unknown),
	error: Schema.optionalKey(RpcError),
});

const CallResult = Schema.Struct({
	content: Schema.optionalKey(
		Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optionalKey(Schema.String) })),
	),
	structuredContent: Schema.optionalKey(Schema.Unknown),
	isError: Schema.optionalKey(Schema.Boolean),
});

const isEnvelope = Schema.is(RpcEnvelope);
const isCallResult = Schema.is(CallResult);
const isListTools = Schema.is(ListToolsPayloadSchema);

/** The `data:` payloads of a text/event-stream body, one per event. */
const sseData = (text: string): string[] => {
	const events: string[] = [];
	let lines: string[] = [];
	for (const line of text.split(/\r?\n/)) {
		if (line === "") {
			if (lines.length > 0) events.push(lines.join("\n"));
			lines = [];
		} else if (line.startsWith("data:")) {
			lines.push(line.slice("data:".length).trimStart());
		}
	}
	if (lines.length > 0) events.push(lines.join("\n"));
	return events;
};

const parseJson = (text: string): unknown => {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
};

const describeTransport = (error: HttpClientError.HttpClientError): string => error.reason._tag;

const joinText = (
	content: ReadonlyArray<{ readonly type: string; readonly text?: string }>,
): string =>
	content
		.filter((part) => part.type === "text" && part.text !== undefined)
		.map((part) => part.text ?? "")
		.join("\n");

const cache = new Map<
	string,
	{ readonly http: HttpClient.HttpClient; readonly shape: OrbitMcpShape }
>();

const keyOf = (connection: OrbitConnection): string =>
	new Bun.CryptoHasher("sha256")
		.update(`${connection.url}\n${Redacted.value(connection.token)}`)
		.digest("hex");

/**
 * The Orbit MCP client for one connection. Shared per (url, token): the tool and the orbit:// handler get the
 * same instance, so initialize runs once per process. The key is a hash, never the token.
 */
export const orbitMcpFor = (
	connection: OrbitConnection,
	http: HttpClient.HttpClient,
): OrbitMcpShape => {
	const key = keyOf(connection);
	const cached = cache.get(key);
	if (cached !== undefined && cached.http === http) return cached.shape;
	const shape = makeClient(connection, http);
	cache.set(key, { http, shape });
	return shape;
};

const makeClient = (connection: OrbitConnection, http: HttpClient.HttpClient): OrbitMcpShape => {
	const token = Redacted.value(connection.token);
	const endpoint = `${connection.url}/mcp`;
	const scrub = (text: string) => redact(text, token);
	const initLock = Semaphore.makeUnsafe(1);
	let sessionId: string | undefined;
	let initialized = false;
	let nextId = 1;

	const exchange = (
		body: { readonly id?: number; readonly method: string; readonly params?: unknown },
		op: string | undefined,
	) =>
		Effect.gen(function* () {
			const headers: Record<string, string> = {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				"mcp-protocol-version": MCP_PROTOCOL_VERSION,
			};
			if (sessionId !== undefined) headers["mcp-session-id"] = sessionId;
			const request = HttpClientRequest.bodyText(
				HttpClientRequest.post(endpoint, { headers }),
				JSON.stringify({ jsonrpc: "2.0", ...body }),
				"application/json",
			);
			const response = yield* http.execute(request).pipe(
				Effect.mapError(
					(error) =>
						new OrbitHttpError({
							message: scrub(`Could not reach Orbit at ${endpoint} (${describeTransport(error)}).`),
						}),
				),
			);
			const { status } = response;
			if (status === 401 || status === 403) {
				const scope = /scope="([^"]+)"/.exec(response.headers["www-authenticate"] ?? "")?.[1];
				const hint = `Check ORBIT_TOKEN${scope === undefined ? "" : ` (the token needs the ${scope} scope)`}.`;
				const message = `Orbit rejected the request (HTTP ${status}). ${hint}`;
				return yield* new OrbitAuthError({
					status,
					hint,
					message,
					...(scope === undefined ? {} : { scope }),
				});
			}
			if (status < 200 || status > 299) {
				return yield* new OrbitHttpError({ status, message: `Orbit answered HTTP ${status}.` });
			}
			const newSession = response.headers["mcp-session-id"];
			if (newSession !== undefined) sessionId = newSession;
			if (body.id === undefined) return undefined;

			const raw = yield* response.text.pipe(
				Effect.mapError(
					() => new OrbitHttpError({ message: "Could not read Orbit's response body." }),
				),
			);
			const contentType = response.headers["content-type"] ?? "";
			const payloads = contentType.includes("text/event-stream") ? sseData(raw) : [raw];
			const matching = payloads.flatMap((payload) => {
				const value = parseJson(payload);
				return isEnvelope(value) && value.id === body.id ? [value] : [];
			});
			const envelope = matching[0];
			if (envelope === undefined) {
				return yield* new OrbitHttpError({
					message: "Orbit answered without a matching JSON-RPC response.",
				});
			}
			if (envelope.error !== undefined) {
				const { code, message } = envelope.error;
				if (
					code === INVALID_ARGUMENTS_CODE &&
					message === "Invalid tool arguments" &&
					op !== undefined
				) {
					return yield* new OrbitRpcError({
						code,
						message: scrub(`${message}. ${signatureOf(op)}`),
					});
				}
				return yield* new OrbitRpcError({ code, message: scrub(message) });
			}
			return envelope.result;
		});

	const rpc = (method: string, params: unknown, op?: string) =>
		Effect.suspend(() => {
			const id = nextId++;
			return exchange({ id, method, params }, op);
		}).pipe(
			Effect.timeoutOrElse({
				duration: REQUEST_TIMEOUT,
				orElse: () =>
					Effect.fail(
						new OrbitHttpError({ message: "Orbit did not answer within 30 seconds (timed out)." }),
					),
			}),
		);

	const notify = (method: string) =>
		exchange({ method }, undefined).pipe(
			Effect.timeoutOrElse({
				duration: REQUEST_TIMEOUT,
				orElse: () =>
					Effect.fail(
						new OrbitHttpError({ message: "Orbit did not answer within 30 seconds (timed out)." }),
					),
			}),
			Effect.asVoid,
		);

	const initialize = Effect.gen(function* () {
		yield* rpc("initialize", {
			protocolVersion: MCP_PROTOCOL_VERSION,
			capabilities: {},
			clientInfo: CLIENT_INFO,
		});
		yield* notify("notifications/initialized");
		initialized = true;
	});

	// Concurrent first calls queue on the lock; only the first one initializes.
	const ensureInitialized = Semaphore.withPermits(
		initLock,
		1,
	)(Effect.suspend(() => (initialized ? Effect.void : initialize)));

	const listTools = Effect.gen(function* () {
		yield* ensureInitialized;
		const result = yield* rpc("tools/list", {});
		if (!isListTools(result)) {
			return yield* new OrbitHttpError({
				message: "Orbit's tools/list result has an unexpected shape.",
			});
		}
		return result;
	});

	const callTool = (op: string, args: Readonly<Record<string, unknown>>) =>
		Effect.gen(function* () {
			yield* ensureInitialized;
			const result = yield* rpc("tools/call", { name: op, arguments: args }, op);
			if (!isCallResult(result)) {
				return yield* new OrbitHttpError({
					message: `Orbit's ${op} result has an unexpected shape.`,
				});
			}
			const text = scrub(joinText(result.content ?? []));
			if (result.isError === true) {
				return yield* new OrbitToolError({ op, message: text });
			}
			return {
				text,
				...(result.structuredContent === undefined
					? {}
					: { structuredContent: result.structuredContent }),
			};
		});

	return { listTools, callTool };
};

/** The OrbitMcp service: one client per resolved config and HTTP client. */
export class OrbitMcp extends Context.Service<OrbitMcp, OrbitMcpShape>()("omp-orbit/OrbitMcp") {
	static readonly layer = Layer.effect(
		OrbitMcp,
		Effect.gen(function* () {
			const config = yield* OrbitConfig;
			const http = yield* HttpClient.HttpClient;
			return orbitMcpFor(config, http);
		}),
	);
}
