import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { it } from "@effect/vitest";
import { assert } from "riteway/vitest";
import { describe } from "vitest";
import { orbitMcpFor } from "./mcp.ts";
import { BASE_URL, connection, fakeHttp, orbitResponder, rpcOf, TOKEN } from "./test-support.ts";

const defaultTools = {
	get_me: () => ({ text: '{"user":null}' }),
	list_projects: () => ({ text: '{"items":[]}' }),
};

const client = (options: Parameters<typeof orbitResponder>[0] = {}) => {
	const fake = fakeHttp(
		orbitResponder({ ...options, tools: { ...defaultTools, ...options.tools } }),
	);
	return { ...fake, mcp: orbitMcpFor(connection(), fake.client) };
};

describe("OrbitMcp requests", () => {
	it.effect(
		"AC-2.1 given a tools call: should POST JSON-RPC to /mcp with bearer auth and protocol headers",
		() =>
			Effect.gen(function* () {
				const { mcp, requests } = client();
				yield* mcp.callTool("get_me", {});
				const [first] = requests;
				assert({
					given: "a tools/call through the client",
					should:
						"send POST <url>/mcp with bearer auth, JSON content type, accept and protocol version headers",
					actual: {
						method: first?.method,
						url: first?.url,
						authorization: first?.headers["authorization"],
						contentType: first?.headers["content-type"],
						accept: first?.headers["accept"],
						protocol: first?.headers["mcp-protocol-version"],
						numericId: first !== undefined && typeof rpcOf(first).id === "number",
						jsonrpc: first !== undefined && typeof first.body === "object" && first.body !== null,
					},
					expected: {
						method: "POST",
						url: `${BASE_URL}/mcp`,
						authorization: `Bearer ${TOKEN}`,
						contentType: "application/json",
						accept: "application/json, text/event-stream",
						protocol: "2025-06-18",
						numericId: true,
						jsonrpc: true,
					},
				});
			}),
	);

	it.effect(
		"AC-2.2 given two concurrent calls before initialization: should initialize exactly once",
		() =>
			Effect.gen(function* () {
				const { mcp, requests } = client();
				yield* Effect.all([mcp.callTool("get_me", {}), mcp.callTool("list_projects", {})], {
					concurrency: "unbounded",
				});
				const methods = requests.map((request) => rpcOf(request).method);
				assert({
					given: "two tool calls started at the same time on a fresh client",
					should:
						"send initialize and notifications/initialized once, before both tools/call requests",
					actual: methods,
					expected: ["initialize", "notifications/initialized", "tools/call", "tools/call"],
				});
			}),
	);

	it.effect(
		"AC-2.2 given a mcp-session-id header on initialize: should echo it on later requests",
		() =>
			Effect.gen(function* () {
				const { mcp, requests } = client({ headers: { "mcp-session-id": "sess-1" } });
				yield* mcp.callTool("get_me", {});
				const echoed = requests.slice(1).map((request) => request.headers["mcp-session-id"]);
				assert({
					given: "initialize answered with mcp-session-id sess-1",
					should: "echo that session id on every later request",
					actual: echoed,
					expected: ["sess-1", "sess-1"],
				});
			}),
	);

	it.effect(
		"AC-2.3 given a text/event-stream answer with an unrelated message first: should decode the matching data message",
		() =>
			Effect.gen(function* () {
				const { mcp } = client({ sse: true, tools: { get_me: () => ({ text: "me-json" }) } });
				const outcome = yield* mcp.callTool("get_me", {});
				assert({
					given: "an SSE body whose first data message has no matching id",
					should: "return the result of the message whose id matches the request",
					actual: outcome.text,
					expected: "me-json",
				});
			}),
	);

	it.effect(
		"AC-2.4 given a tools call with isError true: should fail with OrbitToolError carrying the joined text",
		() =>
			Effect.gen(function* () {
				const { mcp } = client({
					tools: {
						get_task: () => ({ texts: ["Task resource", "is not available"], isError: true }),
					},
				});
				const error = yield* Effect.flip(mcp.callTool("get_task", { task_id: "BOPSTACK-10" }));
				assert({
					given: "a tool result flagged isError with two text parts",
					should: "fail with OrbitToolError naming the op and joining the text",
					actual: [error._tag, "op" in error ? error.op : undefined, error.message],
					expected: ["OrbitToolError", "get_task", "Task resource\nis not available"],
				});
			}),
	);

	it.effect(
		"AC-2.5 given an Invalid tool arguments JSON-RPC error: should extend the message with the op signature",
		() =>
			Effect.gen(function* () {
				const { mcp } = client({
					rpcErrors: { create_task: { code: -32602, message: "Invalid tool arguments" } },
				});
				const error = yield* Effect.flip(mcp.callTool("create_task", { title: "x" }));
				assert({
					given: "the server rejecting create_task arguments with -32602",
					should: "fail with OrbitRpcError whose message lists the required and optional params",
					actual: [
						error._tag,
						"code" in error ? error.code : undefined,
						error.message.startsWith("Invalid tool arguments"),
						error.message.includes("create_task"),
						error.message.includes("project_id"),
					],
					expected: ["OrbitRpcError", -32602, true, true, true],
				});
			}),
	);

	it.effect(
		"AC-2.5 given any other JSON-RPC error: should fail with OrbitRpcError carrying code and message",
		() =>
			Effect.gen(function* () {
				const { mcp } = client({ rpcErrors: { "tools/call": { code: -32000, message: "boom" } } });
				const error = yield* Effect.flip(mcp.callTool("get_me", {}));
				assert({
					given: "a JSON-RPC error -32000 boom",
					should: "fail with OrbitRpcError code -32000 and message boom",
					actual: [error._tag, "code" in error ? error.code : undefined, error.message],
					expected: ["OrbitRpcError", -32000, "boom"],
				});
			}),
	);

	it.effect(
		"AC-2.6 given HTTP 401 with a WWW-Authenticate scope: should fail with OrbitAuthError and a hint",
		() =>
			Effect.gen(function* () {
				const { mcp } = client({
					status: 401,
					headers: {
						"www-authenticate":
							'Bearer resource_metadata="https://orbit.test/meta", scope="tasks:read"',
					},
				});
				const error = yield* Effect.flip(mcp.callTool("get_me", {}));
				assert({
					given: "a 401 with WWW-Authenticate naming scope tasks:read",
					should: "fail with OrbitAuthError carrying status, scope and a hint to check ORBIT_TOKEN",
					actual: [
						error._tag,
						"status" in error ? error.status : undefined,
						"scope" in error ? error.scope : undefined,
						"hint" in error ? error.hint?.includes("ORBIT_TOKEN") : false,
					],
					expected: ["OrbitAuthError", 401, "tasks:read", true],
				});
			}),
	);

	it.effect("AC-2.6 given HTTP 403: should fail with OrbitAuthError", () =>
		Effect.gen(function* () {
			const { mcp } = client({ status: 403 });
			const error = yield* Effect.flip(mcp.callTool("get_me", {}));
			assert({
				given: "an HTTP 403 response",
				should: "fail with OrbitAuthError",
				actual: [error._tag, "status" in error ? error.status : undefined],
				expected: ["OrbitAuthError", 403],
			});
		}),
	);

	it.effect(
		"AC-2.6 given HTTP 500 or a transport failure: should fail with OrbitHttpError, not auth",
		() =>
			Effect.gen(function* () {
				const server = client({ status: 500 });
				const serverError = yield* Effect.flip(server.mcp.callTool("get_me", {}));
				const broken = fakeHttp(() => Promise.reject(new Error("connection reset")));
				const transportError = yield* Effect.flip(
					orbitMcpFor(connection(), broken.client).callTool("get_me", {}),
				);
				assert({
					given: "a 500 response and a connection that throws",
					should: "fail both with OrbitHttpError (500 keeps its status)",
					actual: [
						serverError._tag,
						"status" in serverError ? serverError.status : undefined,
						transportError._tag,
					],
					expected: ["OrbitHttpError", 500, "OrbitHttpError"],
				});
			}),
	);

	it.live(
		"AC-2.7 given the calling fiber is interrupted mid-request: should abort the in-flight request",
		() =>
			Effect.gen(function* () {
				let aborted = false;
				const fake = fakeHttp((request) => {
					const pending = Promise.withResolvers<Response>();
					request.signal.addEventListener("abort", () => {
						aborted = true;
						pending.resolve(new Response(""));
					});
					return pending.promise;
				});
				const mcp = orbitMcpFor(connection(), fake.client);
				const fiber = yield* Effect.forkChild(mcp.callTool("get_me", {}));
				yield* Effect.sleep("20 millis");
				yield* Fiber.interrupt(fiber);
				assert({
					given: "a request that is still waiting for its response",
					should: "abort the HTTP request when the calling fiber is interrupted",
					actual: aborted,
					expected: true,
				});
			}),
	);

	it.effect(
		"AC-2.7 given no response within 30 seconds: should fail with OrbitHttpError mentioning the timeout",
		() =>
			Effect.gen(function* () {
				const fake = fakeHttp(() => Promise.withResolvers<Response>().promise);
				const mcp = orbitMcpFor(connection(), fake.client);
				const fiber = yield* Effect.forkChild(Effect.flip(mcp.callTool("get_me", {})));
				yield* TestClock.adjust("31 seconds");
				const error = yield* Fiber.join(fiber);
				assert({
					given: "an Orbit that never answers",
					should: "fail with OrbitHttpError whose message mentions the timeout",
					actual: [error._tag, error.message.includes("timed out")],
					expected: ["OrbitHttpError", true],
				});
			}),
	);

	it.effect(
		"AC-1.5 given a token and an HTTP 401 with the token echoed back: should keep the token out of the error",
		() =>
			Effect.gen(function* () {
				const fake = fakeHttp(() => new Response(`rejected ${TOKEN}`, { status: 401 }));
				const error = yield* Effect.flip(
					orbitMcpFor(connection(), fake.client).callTool("get_me", {}),
				);
				assert({
					given: "a 401 whose body echoes the bearer token",
					should: "leave the token out of the OrbitAuthError message and hint",
					actual: JSON.stringify([
						error.message,
						"hint" in error ? error.hint : undefined,
					]).includes(TOKEN),
					expected: false,
				});
			}),
	);

	it.effect(
		"AC-2.1 given an initialize answer without protocolVersion: should fail with OrbitHttpError naming the initialize result",
		() =>
			Effect.gen(function* () {
				const answer = orbitResponder();
				const fake = fakeHttp((request) => {
					if (rpcOf(request).method !== "initialize") return answer(request);
					return new Response(
						JSON.stringify({ jsonrpc: "2.0", id: rpcOf(request).id, result: { capabilities: {} } }),
						{ headers: { "content-type": "application/json" } },
					);
				});
				const outcome = yield* orbitMcpFor(connection(), fake.client)
					.callTool("get_me", {})
					.pipe(
						Effect.match({
							onFailure: (error) => [error._tag, error.message.includes("initialize")],
							onSuccess: () => ["succeeded", false],
						}),
					);
				assert({
					given: "initialize answering a result with no protocolVersion or serverInfo",
					should: "fail the call with OrbitHttpError whose message names the initialize result",
					actual: outcome,
					expected: ["OrbitHttpError", true],
				});
			}),
	);

	it.effect(
		"AC-2.6 given a transport failure with a cause: should name the cause in the OrbitHttpError message",
		() =>
			Effect.gen(function* () {
				const broken = fakeHttp(() =>
					Promise.reject(new Error("getaddrinfo ENOTFOUND orbit.test")),
				);
				const outcome = yield* orbitMcpFor(connection(), broken.client)
					.callTool("get_me", {})
					.pipe(
						Effect.match({
							onFailure: (error) => [error._tag, error.message.includes("ENOTFOUND")],
							onSuccess: () => ["succeeded", false],
						}),
					);
				assert({
					given: "a connection that fails with a DNS error",
					should: "fail with OrbitHttpError whose message names the cause",
					actual: outcome,
					expected: ["OrbitHttpError", true],
				});
			}),
	);
});
