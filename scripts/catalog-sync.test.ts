import { Schema } from "effect";
import { describe, it } from "vitest";
import { assert } from "riteway/vitest";
import { ListToolsPayloadSchema, renderCatalog } from "../src/catalog-render.ts";
import {
	BASE_URL,
	fakeHttp,
	fixtureTools,
	makeTree,
	orbitResponder,
	TOKEN,
} from "../src/test-support.ts";
import { runCatalogSync } from "./catalog-sync.ts";

const fixture = Schema.decodeUnknownSync(ListToolsPayloadSchema)(fixtureTools);
const env = { ORBIT_TOKEN: TOKEN, ORBIT_URL: BASE_URL };

describe("runCatalogSync()", () => {
	it("AC-3.3 given a live tools/list that differs from the committed catalog: should rewrite the target and print added and removed ops", async () => {
		const root = await makeTree({});
		const target = `${root}/catalog.ts`;
		const stale = {
			...fixture,
			tools: [
				...fixture.tools.filter((tool) => tool.name !== "delete_task"),
				...fixture.tools.slice(0, 1).map((tool) => ({ ...tool, name: "legacy_op" })),
			],
		};
		await Bun.write(target, renderCatalog(stale));
		const lines: string[] = [];
		const errors: string[] = [];
		const fake = fakeHttp(orbitResponder());
		const code = await runCatalogSync({
			cwd: root,
			env,
			target,
			layer: fake.layer,
			log: (line) => lines.push(line),
			error: (line) => errors.push(line),
		});
		assert({
			given: "a stale target file and a live server that lists the real fixture",
			should: "exit 0, print the added and removed op names, and write the live catalog",
			actual: {
				code,
				lines: lines.filter((line) => line.startsWith("added") || line.startsWith("removed")),
				written: (await Bun.file(target).text()) === renderCatalog(fixture),
				errors,
			},
			expected: {
				code: 0,
				lines: ["added: delete_task", "removed: legacy_op"],
				written: true,
				errors: [],
			},
		});
	});

	it("AC-3.3 given the server rejects the token: should exit 1 with the error, without the token text", async () => {
		const root = await makeTree({});
		const target = `${root}/catalog.ts`;
		await Bun.write(target, "untouched");
		const errors: string[] = [];
		const fake = fakeHttp(orbitResponder({ status: 401 }));
		const code = await runCatalogSync({
			cwd: root,
			env,
			target,
			layer: fake.layer,
			log: () => {},
			error: (line) => errors.push(line),
		});
		assert({
			given: "an Orbit answering 401 to tools/list",
			should: "exit 1, report the auth error without the token, and leave the target untouched",
			actual: {
				code,
				mentionsToken: errors.join("\n").includes(TOKEN),
				mentionsAuth: errors.join("\n").includes("ORBIT_TOKEN"),
				target: await Bun.file(target).text(),
			},
			expected: { code: 1, mentionsToken: false, mentionsAuth: true, target: "untouched" },
		});
	});

	it("AC-3.3 given a live tools/list in an unsorted order: should also rewrite the fixture snapshot sorted by name", async () => {
		const root = await makeTree({});
		const target = `${root}/catalog.ts`;
		const fixturePath = `${root}/tools-list.json`;
		const reversed = {
			...fixture,
			tools: [...fixture.tools].sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0)),
		};
		const fake = fakeHttp(orbitResponder({ toolsList: reversed }));
		const code = await runCatalogSync({
			cwd: root,
			env,
			target,
			fixture: fixturePath,
			layer: fake.layer,
			log: () => {},
			error: () => {},
		});
		const written = (await Bun.file(fixturePath).exists())
			? ((await Bun.file(fixturePath).json()) as {
					readonly tools: ReadonlyArray<{ readonly name: string }>;
				})
			: undefined;
		assert({
			given: "a live server that lists its tools in reverse name order",
			should: "exit 0 and write the fixture with its tools sorted by name",
			actual: {
				code,
				names: written?.tools.map((tool) => tool.name),
			},
			expected: {
				code: 0,
				names: fixture.tools.map((tool) => tool.name).sort(),
			},
		});
	});
});
