import { Effect, Redacted } from "effect";
import { it } from "@effect/vitest";
import { assert } from "riteway/vitest";
import { describe } from "vitest";
import { DEFAULT_ORBIT_URL, parseDotEnv, resolveConfig } from "./config.ts";
import { assertNoAncestorEnv, EMPTY_ENV, makeTree, TOKEN } from "./test-support.ts";

const CWD = await makeTree({});
await assertNoAncestorEnv(CWD);

describe("resolveConfig()", () => {
	it.effect(
		"AC-1.1 given ORBIT_TOKEN and ORBIT_URL in the environment: should use them and trim the trailing slash",
		() =>
			Effect.gen(function* () {
				const config = yield* resolveConfig({
					cwd: CWD,
					env: { ORBIT_TOKEN: TOKEN, ORBIT_URL: "https://env.example/" },
				});
				assert({
					given: "ORBIT_TOKEN and ORBIT_URL=https://env.example/ in the environment",
					should: "use the environment token and the URL without its trailing slash",
					actual: [Redacted.value(config.token), config.url],
					expected: [TOKEN, "https://env.example"],
				});
			}),
	);

	it.effect("AC-1.1 given an environment token and no ORBIT_URL: should default the URL", () =>
		Effect.gen(function* () {
			const config = yield* resolveConfig({ cwd: CWD, env: { ORBIT_TOKEN: TOKEN } });
			assert({
				given: "an environment token and no ORBIT_URL",
				should: "default the URL to https://orbit.bop.lat",
				actual: config.url,
				expected: DEFAULT_ORBIT_URL,
			});
		}),
	);

	it.effect(
		"AC-1.1 given an environment token and a .env token in the cwd: should prefer the environment",
		() =>
			Effect.gen(function* () {
				const root = yield* Effect.tryPromise(() => makeTree({ ".env": "ORBIT_TOKEN=tok-file\n" }));
				const config = yield* resolveConfig({ cwd: root, env: { ORBIT_TOKEN: TOKEN } });
				assert({
					given: "an environment token and a different token in .env next to the cwd",
					should: "use the environment token",
					actual: Redacted.value(config.token),
					expected: TOKEN,
				});
			}),
	);

	it.effect(
		"AC-1.2 given no environment token and a .env in an ancestor: should use its token and URL",
		() =>
			Effect.gen(function* () {
				const root = yield* Effect.tryPromise(() =>
					makeTree({
						".env":
							"# comment\n\nexport ORBIT_TOKEN='tok-file'\nORBIT_URL=\"https://file.example/\"\n",
						"a/b/c/.keep": "",
					}),
				);
				const config = yield* resolveConfig({
					cwd: `${root}/a/b/c`,
					env: { ORBIT_URL: "https://ignored.example" },
				});
				assert({
					given: "a .env two levels above the cwd with a quoted export and a comment",
					should: "use the file token and the file ORBIT_URL, ignoring the environment URL",
					actual: [Redacted.value(config.token), config.url],
					expected: ["tok-file", "https://file.example"],
				});
			}),
	);

	it.effect(
		"AC-1.2 given a nearer .env without a token: should keep walking up to the first token",
		() =>
			Effect.gen(function* () {
				const root = yield* Effect.tryPromise(() =>
					makeTree({
						".env": "ORBIT_TOKEN=tok-far\n",
						"inner/.env": "ORBIT_TOKEN=\n",
					}),
				);
				const config = yield* resolveConfig({ cwd: `${root}/inner`, env: EMPTY_ENV });
				assert({
					given: "a nearer .env whose ORBIT_TOKEN is empty and a farther .env with a token",
					should: "use the farther token and the default URL",
					actual: [Redacted.value(config.token), config.url],
					expected: ["tok-far", DEFAULT_ORBIT_URL],
				});
			}),
	);

	it.effect(
		"AC-1.3 given no token anywhere: should fail with OrbitConfigError naming ORBIT_TOKEN and the search dir",
		() =>
			Effect.gen(function* () {
				const root = yield* Effect.tryPromise(() => makeTree({ "work/.keep": "" }));
				const error = yield* Effect.flip(resolveConfig({ cwd: `${root}/work`, env: EMPTY_ENV }));
				assert({
					given: "no ORBIT_TOKEN in the environment or in any .env above the cwd",
					should:
						"fail with a message naming ORBIT_TOKEN, the environment and the search start dir",
					actual: [
						error._tag,
						error.message.includes("ORBIT_TOKEN"),
						error.message.includes(`${root}/work`),
					],
					expected: ["OrbitConfigError", true, true],
				});
			}),
	);

	it.effect("AC-1.4 given an http URL for a remote host: should fail with OrbitConfigError", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(
				resolveConfig({
					cwd: CWD,
					env: { ORBIT_TOKEN: TOKEN, ORBIT_URL: "http://orbit.example" },
				}),
			);
			assert({
				given: "ORBIT_URL=http://orbit.example",
				should: "fail with OrbitConfigError because plain http is only allowed for localhost",
				actual: error._tag,
				expected: "OrbitConfigError",
			});
		}),
	);

	it.effect(
		"AC-1.4 given http on localhost, 127.0.0.1 or [::1], or https anywhere: should accept the URL",
		() =>
			Effect.gen(function* () {
				const urls = [
					"http://localhost:8787",
					"http://127.0.0.1:8787",
					"http://[::1]:8787",
					"https://orbit.example",
				];
				const accepted: string[] = [];
				for (const url of urls) {
					const config = yield* resolveConfig({
						cwd: CWD,
						env: { ORBIT_TOKEN: TOKEN, ORBIT_URL: url },
					});
					accepted.push(config.url);
				}
				assert({
					given: "four URLs that the grammar allows",
					should: "accept each of them unchanged",
					actual: accepted,
					expected: urls,
				});
			}),
	);

	it.effect(
		"AC-1.4 given a non-http scheme or an unparsable URL: should fail with OrbitConfigError",
		() =>
			Effect.gen(function* () {
				const bad = ["ftp://orbit.example", "not a url"];
				const tags: string[] = [];
				for (const url of bad) {
					const error = yield* Effect.flip(
						resolveConfig({ cwd: CWD, env: { ORBIT_TOKEN: TOKEN, ORBIT_URL: url } }),
					);
					tags.push(error._tag);
				}
				assert({
					given: "ftp:// and a string that is not a URL",
					should: "fail each with OrbitConfigError",
					actual: tags,
					expected: ["OrbitConfigError", "OrbitConfigError"],
				});
			}),
	);

	it.effect(
		"AC-1.5 given the token in a bad-URL config failure: should never print the token",
		() =>
			Effect.gen(function* () {
				const error = yield* Effect.flip(
					resolveConfig({
						cwd: CWD,
						env: { ORBIT_TOKEN: TOKEN, ORBIT_URL: "ftp://orbit.example" },
					}),
				);
				assert({
					given: "a valid token and an invalid ORBIT_URL",
					should: "keep the token out of the OrbitConfigError message",
					actual: error.message.includes(TOKEN),
					expected: false,
				});
			}),
	);

	it.effect(
		"AC-1.4 given an ORBIT_URL with a query, a fragment and a trailing slash: should keep only the origin and path",
		() =>
			Effect.gen(function* () {
				const config = yield* resolveConfig({
					cwd: CWD,
					env: { ORBIT_TOKEN: TOKEN, ORBIT_URL: "https://orbit.example/?token=x#frag" },
				});
				assert({
					given: "ORBIT_URL=https://orbit.example/?token=x#frag",
					should: "store https://orbit.example, so that /mcp is appended to the origin",
					actual: config.url,
					expected: "https://orbit.example",
				});
			}),
	);
});

describe("parseDotEnv()", () => {
	it("AC-1.2 given comments, blanks, export prefixes and quoted values: should parse KEY=VALUE pairs", () => {
		const parsed = parseDotEnv(
			["# note", "", "export A=1", "B='two'", 'C="three"', "D=four"].join("\n"),
		);
		assert({
			given: "a .env text with comments, blank lines, export prefixes and single/double quotes",
			should: "return the unquoted key/value pairs and ignore comments and blanks",
			actual: parsed,
			expected: { A: "1", B: "two", C: "three", D: "four" },
		});
	});
});
