import { Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient } from "effect/unstable/http";
import { renderCatalog } from "../src/catalog-render.ts";
import { resolveConfig } from "../src/config.ts";
import { orbitMcpFor } from "../src/mcp.ts";

export interface CatalogSyncOptions {
	readonly cwd: string;
	readonly env: Readonly<Record<string, string | undefined>>;
	/** The catalog file to rewrite, e.g. src/catalog.ts. */
	readonly target: string;
	/** The tools/list snapshot to rewrite, e.g. test/fixtures/tools-list.json. */
	readonly fixture?: string;
	readonly layer: Layer.Layer<HttpClient.HttpClient>;
	readonly log: (line: string) => void;
	readonly error: (line: string) => void;
}

/** Tool names sit at the first indent level of the rendered catalog array (`    "name": "<op>"`). */
const TOOL_NAME_LINE = /^ {4}"name": "([^"]+)"/gm;

const namesIn = (text: string): Set<string> =>
	new Set([...text.matchAll(TOOL_NAME_LINE)].map((match) => match[1] ?? ""));

/** Fetches the live tools/list, rewrites the catalog and prints the added and removed ops. Returns the exit code. */
export const runCatalogSync = async (options: CatalogSyncOptions): Promise<number> => {
	const fetched = await Effect.runPromise(
		Effect.gen(function* () {
			const config = yield* resolveConfig({ cwd: options.cwd, env: options.env });
			const http = yield* HttpClient.HttpClient;
			return yield* orbitMcpFor(config, http).listTools;
		}).pipe(
			Effect.provide(options.layer),
			Effect.match({
				onFailure: (error) => ({ ok: false as const, message: error.message }),
				onSuccess: (payload) => ({ ok: true as const, payload }),
			}),
		),
	);
	if (!fetched.ok) {
		options.error(fetched.message);
		return 1;
	}
	const previousFile = Bun.file(options.target);
	const previous = (await previousFile.exists()) ? await previousFile.text() : "";
	const before = namesIn(previous);
	const after = namesIn(renderCatalog(fetched.payload));
	for (const name of after) if (!before.has(name)) options.log(`added: ${name}`);
	for (const name of before) if (!after.has(name)) options.log(`removed: ${name}`);
	await Bun.write(options.target, renderCatalog(fetched.payload));
	return 0;
};

if (import.meta.main) {
	const code = await runCatalogSync({
		cwd: process.cwd(),
		env: process.env,
		target: new URL("../src/catalog.ts", import.meta.url).pathname,
		layer: FetchHttpClient.layer,
		log: (line) => console.log(line),
		error: (line) => console.error(line),
	});
	process.exitCode = code;
}
