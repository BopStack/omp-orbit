import { Context, Effect, Layer, ManagedRuntime } from "effect";
import { FetchHttpClient, HttpClient } from "effect/unstable/http";
import { type OrbitConfigValue, OrbitConfig, resolveConfig } from "./config.ts";
import { type OrbitConfigError } from "./errors.ts";
import { type Env } from "./json.ts";
import { connectionKey, orbitMcpFor, OrbitMcp, type OrbitMcpShape } from "./mcp.ts";

/** One resolved connection: its config (for URLs) and the Orbit MCP client shared for it. */
export interface OrbitSession {
	readonly config: OrbitConfigValue;
	readonly mcp: OrbitMcpShape;
}

export interface OrbitClientsShape {
	/** The session for the config resolved from `cwd`. Clients are shared per url and token. */
	readonly forCwd: (cwd: string) => Effect.Effect<OrbitSession, OrbitConfigError>;
}

/** Resolves configs and hands out the one shared Orbit MCP client per connection. */
export class OrbitClients extends Context.Service<OrbitClients, OrbitClientsShape>()(
	"omp-orbit/OrbitClients",
) {
	/** The service for `options.env` over the HTTP client it requires. Its cache lives as long as the layer. */
	static readonly layer = (options: { readonly env: Env }) =>
		Layer.effect(
			OrbitClients,
			Effect.gen(function* () {
				const http = yield* HttpClient.HttpClient;
				const clients = new Map<string, OrbitMcpShape>();
				const clientFor = (config: OrbitConfigValue): OrbitMcpShape => {
					const key = connectionKey(config);
					const cached = clients.get(key);
					if (cached !== undefined) return cached;
					const mcp = orbitMcpFor(config, http);
					clients.set(key, mcp);
					return mcp;
				};
				const forCwd = Effect.fnUntraced(function* (cwd: string) {
					const config = yield* resolveConfig({ cwd, env: options.env });
					const mcp = yield* Effect.sync(() => clientFor(config));
					return { config, mcp };
				});
				return OrbitClients.of({ forCwd });
			}),
		);
}

/**
 * Runs `effect` with the OrbitMcp and OrbitConfig of the session for `cwd`, provided for this call only.
 * Requires OrbitClients from the runtime.
 */
export const withSession = <A, E>(
	cwd: string,
	effect: Effect.Effect<A, E, OrbitMcp | OrbitConfig>,
): Effect.Effect<A, E | OrbitConfigError, OrbitClients> =>
	Effect.gen(function* () {
		const session = yield* OrbitClients.use((clients) => clients.forCwd(cwd));
		return yield* effect.pipe(
			Effect.provideService(OrbitMcp, session.mcp),
			Effect.provideService(OrbitConfig, session.config),
		);
	});

/** The one runtime of an extension instance: its OrbitClients, built once and reused by every call. */
export type OrbitRuntime = ManagedRuntime.ManagedRuntime<OrbitClients, never>;

export interface OrbitRuntimeOptions {
	/** Environment for the token lookup; defaults to the process environment. */
	readonly env?: Env;
	/** HTTP layer; defaults to the fetch client. Tests inject a fake. */
	readonly layer?: Layer.Layer<HttpClient.HttpClient>;
}

/** Builds the runtime. Services are constructed on first use, so creating one sends no request. */
export const createOrbitRuntime = (options: OrbitRuntimeOptions = {}): OrbitRuntime =>
	ManagedRuntime.make(
		OrbitClients.layer({ env: options.env ?? process.env }).pipe(
			Layer.provide(options.layer ?? FetchHttpClient.layer),
		),
	);
