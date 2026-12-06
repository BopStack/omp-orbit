import { Context, Effect, Layer, Redacted, Ref, Schema, Semaphore } from "effect";
import { McpSchema } from "effect/unstable/ai";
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
import { isRecord, parseJson } from "./json.ts";
import { signatureOf } from "./params.ts";

export const MCP_PROTOCOL_VERSION = "2025-06-18";
const REQUEST_TIMEOUT = "30 seconds";
const CLIENT_INFO = { name: "omp-orbit", version: "0.1.0" };
const INVALID_ARGUMENTS_CODE = -32602;

export type OrbitConnection = Pick<OrbitConfigValue, "url" | "token">;

/** The cache key of a connection: a hash of its url and token, so the token is never key text. */
export const connectionKey = (connection: OrbitConnection): string =>
	new Bun.CryptoHasher("sha256")
		.update(`${connection.url}\n${Redacted.value(connection.token)}`)
		.digest("hex");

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

/** The Orbit MCP client of the current call's connection, provided per call by the session. */
export class OrbitMcp extends Context.Service<OrbitMcp, OrbitMcpShape>()("omp-orbit/OrbitMcp") {
	/** Builds the client from the OrbitConfig and HttpClient in scope. Production provides OrbitMcp per call (see withSession); this layer serves tests and composition. */
	static readonly layer = Layer.effect(
		OrbitMcp,
		Effect.gen(function* () {
			const config = yield* OrbitConfig;
			const http = yield* HttpClient.HttpClient;
			return orbitMcpFor(config, http);
		}),
	);
}

const RpcEnvelope = Schema.Struct({
	id: Schema.optionalKey(Schema.Unknown),
	result: Schema.optionalKey(Schema.Unknown),
	error: Schema.optionalKey(Schema.Struct({ code: Schema.Finite, message: Schema.String })),
});

const isEnvelope = Schema.is(RpcEnvelope);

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

const describeTransport = (error: HttpClientError.HttpClientError): string => {
	const { reason } = error;
	const cause = "cause" in reason ? reason.cause : undefined;
	return cause instanceof Error ? `${reason._tag}: ${cause.message}` : reason._tag;
};

const joinText = (content: ReadonlyArray<McpSchema.ContentBlock>): string =>
	content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");

/** Applies `scrub` to every string in a JSON value, so structured answers are redacted too. */
const scrubDeep = (value: unknown, scrub: (text: string) => string): unknown => {
	if (typeof value === "string") return scrub(value);
	if (Array.isArray(value)) return value.map((item) => scrubDeep(item, scrub));
	if (isRecord(value)) {
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [key, scrubDeep(item, scrub)]),
		);
	}
	return value;
};

/** Fails with an OrbitHttpError when a request runs past REQUEST_TIMEOUT. */
const withTimeout = <A>(effect: Effect.Effect<A, OrbitError>) =>
	effect.pipe(
		Effect.timeoutOrElse({
			duration: REQUEST_TIMEOUT,
			orElse: () =>
				Effect.fail(
					new OrbitHttpError({ message: "Orbit did not answer within 30 seconds (timed out)." }),
				),
		}),
	);

/**
 * An Orbit MCP client for one connection. Session state lives in Refs; the token stays Redacted and is
 * unwrapped only where a request header is built. Callers share clients through OrbitClients.
 */
export const orbitMcpFor = (
	connection: OrbitConnection,
	http: HttpClient.HttpClient,
): OrbitMcpShape => {
	const endpoint = `${connection.url}/mcp`;
	const scrub = (text: string): string => redact(text, connection.token);
	const initLock = Semaphore.makeUnsafe(1);
	const sessionId = Ref.makeUnsafe<string | undefined>(undefined);
	const initialized = Ref.makeUnsafe(false);
	const nextId = Ref.makeUnsafe(1);

	const decodeResult = <A>(schema: Schema.Codec<A, unknown>, value: unknown, what: string) =>
		Schema.decodeUnknownEffect(schema)(value).pipe(
			Effect.mapError(
				(error) =>
					new OrbitHttpError({
						message: scrub(`Orbit's ${what} has an unexpected shape: ${error.message}`),
					}),
			),
		);

	const exchange = (
		body: { readonly id?: number; readonly method: string; readonly params?: unknown },
		op: string | undefined,
	) =>
		Effect.gen(function* () {
			const headers: Record<string, string> = {
				authorization: `Bearer ${Redacted.value(connection.token)}`,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				"mcp-protocol-version": MCP_PROTOCOL_VERSION,
			};
			const session = yield* Ref.get(sessionId);
			if (session !== undefined) headers["mcp-session-id"] = session;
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
			if (newSession !== undefined) yield* Ref.set(sessionId, newSession);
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
		Effect.gen(function* () {
			const id = yield* Ref.getAndUpdate(nextId, (current) => current + 1);
			return yield* exchange({ id, method, params }, op);
		}).pipe(withTimeout);

	const notify = (method: string) =>
		exchange({ method }, undefined).pipe(withTimeout, Effect.asVoid);

	const initialize = Effect.gen(function* () {
		const result = yield* rpc("initialize", {
			protocolVersion: MCP_PROTOCOL_VERSION,
			capabilities: {},
			clientInfo: CLIENT_INFO,
		});
		yield* decodeResult(McpSchema.InitializeResult, result, "initialize result");
		yield* notify("notifications/initialized");
		yield* Ref.set(initialized, true);
	});

	// Concurrent first calls queue on the lock; only the first one initializes.
	const ensureInitialized = Semaphore.withPermits(
		initLock,
		1,
	)(Ref.get(initialized).pipe(Effect.flatMap((done) => (done ? Effect.void : initialize))));

	const listTools = Effect.gen(function* () {
		yield* ensureInitialized;
		const result = yield* rpc("tools/list", {});
		return yield* decodeResult(ListToolsPayloadSchema, result, "tools/list result");
	});

	const callTool = (op: string, args: Readonly<Record<string, unknown>>) =>
		Effect.gen(function* () {
			yield* ensureInitialized;
			const raw = yield* rpc("tools/call", { name: op, arguments: args }, op);
			const result = yield* decodeResult(McpSchema.CallToolResult, raw, `${op} result`);
			const text = scrub(joinText(result.content));
			if (result.isError === true) {
				return yield* new OrbitToolError({ op, message: text });
			}
			return {
				text,
				...(result.structuredContent === undefined
					? {}
					: { structuredContent: scrubDeep(result.structuredContent, scrub) }),
			};
		});

	return { listTools, callTool };
};
