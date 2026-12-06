import { Context, Effect, Layer, Redacted } from "effect";
import { dirname, join, resolve } from "node:path";
import { OrbitConfigError } from "./errors.ts";

export const DEFAULT_ORBIT_URL = "https://orbit.bop.lat";

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** The resolved connection. The token stays Redacted everywhere it is held. */
export interface OrbitConfigValue {
	readonly url: string;
	readonly token: Redacted.Redacted<string>;
	/** Where the token came from: "environment" or the .env path. Never the token. */
	readonly source: string;
}

export class OrbitConfig extends Context.Service<OrbitConfig, OrbitConfigValue>()(
	"omp-orbit/OrbitConfig",
) {}

type Env = Readonly<Record<string, string | undefined>>;

const nonEmpty = (value: string | undefined): string | undefined => {
	const trimmed = value?.trim();
	return trimmed === undefined || trimmed === "" ? undefined : trimmed;
};

const unquote = (value: string): string => {
	const first = value.at(0);
	return value.length >= 2 && (first === '"' || first === "'") && value.at(-1) === first
		? value.slice(1, -1)
		: value;
};

const ENV_LINE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/;

/** Parses KEY=VALUE lines: optional `export `, single or double quotes stripped, `#` comments and blanks ignored. */
export const parseDotEnv = (text: string): Readonly<Record<string, string>> => {
	const values: Record<string, string> = {};
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (line === "" || line.startsWith("#")) continue;
		const match = ENV_LINE.exec(line);
		const key = match?.[1];
		const value = match?.[2];
		if (key !== undefined && value !== undefined) values[key] = unquote(value.trim());
	}
	return values;
};

/** https is always allowed; http only for loopback hosts. Returns the URL without trailing slashes. */
export const checkOrbitUrl = Effect.fn("config.checkOrbitUrl")(function* (raw: string) {
	const url = yield* Effect.try({
		try: () => new URL(raw),
		catch: () => new OrbitConfigError({ message: `ORBIT_URL is not a valid URL: "${raw}".` }),
	});
	const loopback = LOCAL_HOSTS.includes(url.hostname);
	if (url.protocol === "https:" || (url.protocol === "http:" && loopback)) {
		return raw.replace(/\/+$/, "");
	}
	return yield* new OrbitConfigError({
		message: `ORBIT_URL must be https://, or http:// for localhost, 127.0.0.1 or [::1]; got "${raw}".`,
	});
});

interface EnvFileToken {
	readonly file: string;
	readonly values: Readonly<Record<string, string>>;
	readonly token: string;
}

const readEnvFile = (file: string) =>
	Effect.tryPromise({
		try: async (): Promise<Readonly<Record<string, string>> | undefined> => {
			const handle = Bun.file(file);
			return (await handle.exists()) ? parseDotEnv(await handle.text()) : undefined;
		},
		catch: () => new OrbitConfigError({ message: `Could not read ${file}.` }),
	});

/** Nearest .env from `start` upward that defines a non-empty ORBIT_TOKEN. */
const findEnvToken = Effect.fn("config.findEnvToken")(function* (start: string) {
	let directory = resolve(start);
	while (true) {
		const file = join(directory, ".env");
		const values = yield* readEnvFile(file);
		const token = nonEmpty(values?.["ORBIT_TOKEN"]);
		if (values !== undefined && token !== undefined) {
			const found: EnvFileToken = { file, values, token };
			return found;
		}
		const parent = dirname(directory);
		if (parent === directory) return undefined;
		directory = parent;
	}
});

/**
 * Resolves the connection: process environment first, then the nearest .env above `cwd`.
 * A .env supplies ORBIT_URL only when it also supplies the token; otherwise the default applies.
 */
export const resolveConfig = Effect.fn("config.resolveConfig")(function* (options: {
	readonly cwd: string;
	readonly env?: Env;
}) {
	const env = options.env ?? process.env;
	const envToken = nonEmpty(env["ORBIT_TOKEN"]);
	if (envToken !== undefined) {
		const url = yield* checkOrbitUrl(nonEmpty(env["ORBIT_URL"]) ?? DEFAULT_ORBIT_URL);
		const value: OrbitConfigValue = { url, token: Redacted.make(envToken), source: "environment" };
		return value;
	}
	const found = yield* findEnvToken(options.cwd);
	if (found !== undefined) {
		const url = yield* checkOrbitUrl(nonEmpty(found.values["ORBIT_URL"]) ?? DEFAULT_ORBIT_URL);
		const value: OrbitConfigValue = { url, token: Redacted.make(found.token), source: found.file };
		return value;
	}
	return yield* new OrbitConfigError({
		message:
			`ORBIT_TOKEN is not set. Set the ORBIT_TOKEN environment variable, or add ORBIT_TOKEN=<token> to a .env ` +
			`file in ${resolve(options.cwd)} or one of its parent directories (searched from ${resolve(options.cwd)}).`,
	});
});

/** Provides OrbitConfig resolved for `cwd` (and the environment, by default). */
export const orbitConfigLayer = (options: { readonly cwd: string; readonly env?: Env }) =>
	Layer.effect(OrbitConfig, resolveConfig(options));
