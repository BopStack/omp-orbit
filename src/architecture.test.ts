import { Effect, Layer } from "effect";
import { it } from "@effect/vitest";
import { HttpClient } from "effect/unstable/http";
import { assert } from "riteway/vitest";
import { describe } from "vitest";
import { createOrbitRuntime, OrbitClients } from "./clients.ts";
import { OrbitConfig } from "./config.ts";
import { OrbitMcp } from "./mcp.ts";
import { createOrbitHandler } from "./protocol.ts";
import {
	BASE_URL,
	EMPTY_ENV,
	connection,
	fakeHttp,
	makeTree,
	orbitResponder,
	type RecordedRequest,
	rpcOf,
	TOKEN,
} from "./test-support.ts";
import { executeOrbit } from "./tool.ts";

const readSources = async (directory: URL): Promise<ReadonlyArray<readonly [string, string]>> => {
	const entries: Array<readonly [string, string]> = [];
	for await (const path of new Bun.Glob("*.ts").scan({ cwd: directory.pathname })) {
		if (path.endsWith(".test.ts")) continue;
		entries.push([path, await Bun.file(new URL(path, directory)).text()] as const);
	}
	return entries;
};

const FORBIDDEN_IMPORT =
	/\bfrom\s+["'](node:)?fs(\/promises)?["']|\b(import|require)\(\s*["'](node:)?fs(\/promises)?["']|@bopstack\//;

/** Names of the non-test .ts files directly under `directory` whose text matches FORBIDDEN_IMPORT. */
const forbiddenImportsIn = async (directory: string): Promise<string[]> => {
	const offenders: string[] = [];
	for await (const path of new Bun.Glob("*.ts").scan({ cwd: directory })) {
		if (path.endsWith(".test.ts")) continue;
		if (FORBIDDEN_IMPORT.test(await Bun.file(`${directory}/${path}`).text())) offenders.push(path);
	}
	return offenders.sort();
};

const srcDir = new URL("./", import.meta.url);
const scriptsDir = new URL("../scripts/", import.meta.url);
// The only modules allowed to run effects: the tool's execute and the protocol's resolve/promptDoc.
const ENTRYPOINTS = ["tool.ts", "protocol.ts"];

describe("architecture", () => {
	it("AC-8.1 given the tool and the handler on one config: should share one OrbitMcp, so initialize runs once", async () => {
		const fake = fakeHttp(orbitResponder({ tools: { get_me: () => ({ text: '{"user":null}' }) } }));
		const env = { ORBIT_TOKEN: TOKEN, ORBIT_URL: BASE_URL };
		const cwd = await makeTree({});
		const runtime = createOrbitRuntime({ env, layer: fake.layer });
		await executeOrbit({ op: "get_me" }, { cwd, runtime });
		const handler = await createOrbitHandler({ runtime, fallbackCwd: () => cwd });
		await handler.resolve(Object.assign(new URL("orbit://me"), { rawHost: "me" }));
		const initializes = fake.requests.filter(
			(request) => rpcOf(request).method === "initialize",
		).length;
		assert({
			given: "one tool call and one orbit://me read against the same config and HTTP client",
			should: "reuse one OrbitMcp for the same url and token, so only one initialize is sent",
			actual: initializes,
			expected: 1,
		});
	});

	it("AC-8.1 given an HTTP layer that builds a fresh client on every build: should send one initialize across two tool calls and one orbit://me read", async () => {
		const seen: RecordedRequest[] = [];
		const respond = orbitResponder({ tools: { get_me: () => ({ text: '{"user":null}' }) } });
		const layer = Layer.effect(
			HttpClient.HttpClient,
			Effect.sync(
				() =>
					fakeHttp((request) => {
						seen.push(request);
						return respond(request);
					}).client,
			),
		);
		const env = { ORBIT_TOKEN: TOKEN, ORBIT_URL: BASE_URL };
		const cwd = await makeTree({});
		const runtime = createOrbitRuntime({ env, layer });
		await executeOrbit({ op: "get_me" }, { cwd, runtime });
		await executeOrbit({ op: "get_me" }, { cwd, runtime });
		const handler = await createOrbitHandler({ runtime, fallbackCwd: () => cwd });
		await handler.resolve(Object.assign(new URL("orbit://me"), { rawHost: "me" }));
		const initializes = seen.filter((request) => rpcOf(request).method === "initialize").length;
		assert({
			given: "two tool calls and one orbit://me read, each on a layer that builds a new HttpClient",
			should: "send initialize once, because the tool and the handler share one runtime and client",
			actual: initializes,
			expected: 1,
		});
	});

	it("AC-8.1 given one runtime and two configs: should return the same OrbitMcp for the same url and token, and another for a different url", async () => {
		const fake = fakeHttp(orbitResponder());
		const sameCwd = await makeTree({ ".env": `ORBIT_TOKEN=${TOKEN}\nORBIT_URL=${BASE_URL}\n` });
		const otherCwd = await makeTree({
			".env": `ORBIT_TOKEN=${TOKEN}\nORBIT_URL=https://other.test\n`,
		});
		const runtime = createOrbitRuntime({ env: EMPTY_ENV, layer: fake.layer });
		const [base, again, otherUrl] = await runtime.runPromise(
			Effect.gen(function* () {
				const clients = yield* OrbitClients;
				const first = yield* clients.forCwd(sameCwd);
				const second = yield* clients.forCwd(sameCwd);
				const third = yield* clients.forCwd(otherCwd);
				return [first.mcp, second.mcp, third.mcp] as const;
			}),
		);
		assert({
			given: "two lookups with identical config and one with another url",
			should: "share the instance for identical config and not for another url",
			actual: [base === again, base === otherUrl],
			expected: [true, false],
		});
	});

	it.layer(
		OrbitMcp.layer.pipe(
			Layer.provide(
				Layer.mergeAll(Layer.succeed(OrbitConfig, connection()), fakeHttp(orbitResponder()).layer),
			),
		),
	)("AC-8.1 given OrbitConfig and HttpClient layers", (test) => {
		test.effect("should provide OrbitMcp through OrbitMcp.layer", () =>
			Effect.gen(function* () {
				const mcp = yield* OrbitMcp;
				const tools = yield* mcp.listTools;
				assert({
					given: "OrbitMcp.layer built from OrbitConfig and HttpClient layers",
					should: "provide an OrbitMcp that lists the catalog tools",
					actual: tools.tools.length,
					expected: 34,
				});
			}),
		);
	});

	it("AC-8.2 given a module that imports fs dynamically or with require: should report it as a forbidden import", async () => {
		const root = await makeTree({
			"dynamic.ts": 'export const load = () => import("node:fs");\n',
			"legacy.ts": 'const fs = require("fs");\n',
			"ok.ts": 'import { Effect } from "effect";\n',
		});
		assert({
			given: "three modules: one imports node:fs dynamically, one requires fs, one imports effect",
			should: "report only the first two as forbidden imports",
			actual: await forbiddenImportsIn(root),
			expected: ["dynamic.ts", "legacy.ts"],
		});
	});

	it("AC-8.2 given the source tree: should import no node:fs, fs or @bopstack packages", async () => {
		const offenders = [
			...(await forbiddenImportsIn(srcDir.pathname)),
			...(await forbiddenImportsIn(scriptsDir.pathname)),
		];
		assert({
			given: "every non-test source file under src/ and scripts/",
			should: "import no node:fs, fs, fs/promises or @bopstack/* module",
			actual: offenders,
			expected: [],
		});
	});

	it("AC-8.2 given the service modules: should contain no runSync or runPromise call", async () => {
		const offenders = (await readSources(srcDir))
			.filter(
				([path, text]) =>
					!ENTRYPOINTS.includes(path) &&
					/Effect\.run(Sync|Promise)|runSync\(|runPromise\(/.test(text),
			)
			.map(([path]) => path);
		assert({
			given: "all src modules except the entrypoints tool.ts and protocol.ts",
			should: "run no effect themselves",
			actual: offenders,
			expected: [],
		});
	});
});
