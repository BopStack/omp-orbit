import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import type { Layer } from "effect";
import { FetchHttpClient, type HttpClient } from "effect/unstable/http";
import { createOrbitHandler } from "./protocol.ts";
import { orbitToolDefinition } from "./tool.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** The part of `@oh-my-pi/pi-coding-agent/internal-urls` this extension uses. */
export interface InternalUrlsModule {
	readonly InternalUrlRouter: {
		instance(): { register(handler: { readonly scheme: string }): void };
	};
}

export interface RegisterOptions {
	/** Environment for the token lookup; defaults to the process environment. */
	readonly env?: Env;
	/** HTTP layer; defaults to the fetch client. */
	readonly layer?: Layer.Layer<HttpClient.HttpClient>;
	/** Loads the internal-urls module; defaults to the real import. */
	readonly importInternalUrls?: () => Promise<InternalUrlsModule>;
	/** Directory the `.env` search starts from when a resolve has no cwd. */
	readonly fallbackCwd?: () => string;
}

const defaultImport = (): Promise<InternalUrlsModule> =>
	import("@oh-my-pi/pi-coding-agent/internal-urls") as Promise<InternalUrlsModule>;

/** The host surface `registerOrbit` uses: the tool registry and the typebox builder. */
export type OrbitHost = Pick<ExtensionAPI, "registerTool" | "typebox">;

/**
 * Registers the `orbit` tool and the `orbit://` scheme. The tool is registered synchronously; the scheme
 * registration is awaited and a failure only logs a warning, so the tool stays available.
 */
export const registerOrbit = async (
	pi: OrbitHost,
	options: RegisterOptions = {},
): Promise<void> => {
	const definition = orbitToolDefinition({ env: options.env, layer: options.layer });
	pi.registerTool({ ...definition, parameters: pi.typebox.Type.Unsafe(definition.parameters) });
	try {
		const { InternalUrlRouter } = await (options.importInternalUrls ?? defaultImport)();
		const handler = await createOrbitHandler({
			layer: options.layer ?? FetchHttpClient.layer,
			env: options.env,
			fallbackCwd: options.fallbackCwd,
		});
		InternalUrlRouter.instance().register(handler);
	} catch (error) {
		console.warn(
			`omp-orbit: orbit:// scheme not registered: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
};

/** Extension entry point: `omp plugin link` or the `extensions` entry in package.json. */
export default function orbit(pi: ExtensionAPI): void {
	registerOrbit(pi).catch((error: unknown) => {
		console.warn(
			`omp-orbit: registration failed: ${error instanceof Error ? error.message : String(error)}`,
		);
	});
}
