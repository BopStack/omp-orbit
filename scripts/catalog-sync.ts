import { Effect, Schema, type Layer } from "effect";
import { FetchHttpClient, type HttpClient } from "effect/unstable/http";
import { renderCatalog } from "../src/catalog-render.ts";
import { createOrbitRuntime, OrbitClients } from "../src/clients.ts";
import { parseJson } from "../src/json.ts";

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

/** Tool names of the previous catalog: the JSON array its generator wrote after `catalog =`. */
const NamedTools = Schema.Array(Schema.Struct({ name: Schema.String }));
const namesIn = (text: string): Set<string> => {
	const json = parseJson(text.slice(text.indexOf("= ") + 2, text.lastIndexOf(";")));
	return new Set(Schema.is(NamedTools)(json) ? json.map((tool) => tool.name) : []);
};

const byName = (a: { readonly name: string }, b: { readonly name: string }): number =>
	a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

const fetchTools = async (options: CatalogSyncOptions) => {
	const runtime = createOrbitRuntime({ env: options.env, layer: options.layer });
	try {
		return await runtime.runPromise(
			OrbitClients.use((clients) => clients.forCwd(options.cwd)).pipe(
				Effect.flatMap((session) => session.mcp.listTools),
				Effect.match({
					onFailure: (error) => ({ ok: false as const, message: error.message }),
					onSuccess: (payload) => ({ ok: true as const, payload }),
				}),
			),
		);
	} finally {
		await runtime.dispose();
	}
};

/**
 * Fetches the live tools/list, rewrites the catalog (and the sorted fixture, when given) and prints the
 * added and removed ops. Returns the exit code.
 */
export const runCatalogSync = async (options: CatalogSyncOptions): Promise<number> => {
	const fetched = await fetchTools(options);
	if (!fetched.ok) {
		options.error(fetched.message);
		return 1;
	}
	const rendered = renderCatalog(fetched.payload);
	const previousFile = Bun.file(options.target);
	const previous = (await previousFile.exists()) ? await previousFile.text() : "";
	const before = namesIn(previous);
	const after = new Set(fetched.payload.tools.map((tool) => tool.name));
	for (const name of after) if (!before.has(name)) options.log(`added: ${name}`);
	for (const name of before) if (!after.has(name)) options.log(`removed: ${name}`);
	await Bun.write(options.target, rendered);
	if (options.fixture !== undefined) {
		const tools = [...fetched.payload.tools].sort(byName);
		await Bun.write(options.fixture, `${JSON.stringify({ tools }, null, "\t")}\n`);
	}
	return 0;
};

if (import.meta.main) {
	const code = await runCatalogSync({
		cwd: process.cwd(),
		env: process.env,
		target: `${import.meta.dir}/../src/catalog.ts`,
		fixture: `${import.meta.dir}/../test/fixtures/tools-list.json`,
		layer: FetchHttpClient.layer,
		log: (line) => console.log(line),
		error: (line) => console.error(line),
	});
	process.exitCode = code;
}
