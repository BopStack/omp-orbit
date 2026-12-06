import { describe, it } from "vitest";
import { assert } from "riteway/vitest";
import { parseOrbitUrl } from "./url.ts";

const UUID = "0b8f6c2e-4f3a-4d7e-9a1b-2c3d4e5f6a7b";

const routeOf = (href: string) => {
	const parsed = parseOrbitUrl(href);
	return parsed.ok ? parsed.route : parsed.message;
};

describe("parseOrbitUrl()", () => {
	it("AC-7.2 given the bare scheme and me/projects: should return the index, me and projects routes", () => {
		assert({
			given: "orbit://, orbit://me and orbit://projects",
			should: "parse them to index, me and projects routes",
			actual: [routeOf("orbit://"), routeOf("orbit://me"), routeOf("orbit://projects")],
			expected: [{ kind: "index" }, { kind: "me" }, { kind: "projects" }],
		});
	});

	it("AC-7.2 given a tasks query with every parameter: should parse them, with a default limit of 30", () => {
		assert({
			given: "orbit://tasks with project, query, limit, cursor, milestone, cycle and parent",
			should: "return the tasks route with those values and limit 5",
			actual: [
				routeOf(
					"orbit://tasks?project=ENG&query=login&limit=5&cursor=c1&milestone=m1&cycle=y1&parent=BOPSTACK-1",
				),
				routeOf("orbit://tasks"),
			],
			expected: [
				{
					kind: "tasks",
					project: "ENG",
					query: "login",
					limit: 5,
					cursor: "c1",
					milestone: "m1",
					cycle: "y1",
					parent: "BOPSTACK-1",
				},
				{ kind: "tasks", limit: 30 },
			],
		});
	});

	it("AC-7.2 given task paths, the identifier shorthand and ?comments=0: should parse ref and comments", () => {
		assert({
			given: "orbit://task/BOPSTACK-10?comments=0, orbit://BOPSTACK-10 and orbit://task/<uuid>",
			should: "return task routes with the ref and comments flag (false only when comments=0)",
			actual: [
				routeOf("orbit://task/BOPSTACK-10?comments=0"),
				routeOf("orbit://BOPSTACK-10"),
				routeOf(`orbit://task/${UUID}`),
			],
			expected: [
				{ kind: "task", ref: "BOPSTACK-10", comments: false },
				{ kind: "task", ref: "BOPSTACK-10", comments: true },
				{ kind: "task", ref: UUID, comments: true },
			],
		});
	});

	it("AC-7.2 given docs, doc, db and db rows forms: should parse each with its defaults", () => {
		assert({
			given:
				"orbit://docs?project=ENG, orbit://doc/d1, orbit://db/x1 and orbit://db/x1/rows?view=v&limit=10&cursor=c",
			should: "return docs, doc, database and rows routes; rows default limit 50",
			actual: [
				routeOf("orbit://docs?project=ENG"),
				routeOf("orbit://doc/d1"),
				routeOf("orbit://db/x1"),
				routeOf("orbit://db/x1/rows?view=v&limit=10&cursor=c"),
				routeOf("orbit://db/x1/rows"),
			],
			expected: [
				{ kind: "docs", project: "ENG" },
				{ kind: "doc", id: "d1" },
				{ kind: "database", id: "x1" },
				{ kind: "rows", id: "x1", view: "v", limit: 10, cursor: "c" },
				{ kind: "rows", id: "x1", limit: 50 },
			],
		});
	});

	it("AC-7.2 given limits outside 1..100 or not numbers: should fail with a message containing the usage line", () => {
		const bad = [
			"orbit://tasks?limit=0",
			"orbit://tasks?limit=101",
			"orbit://db/x1/rows?limit=abc",
			"orbit://nope/x",
			"orbit://task/not-an-id",
			"orbit://doc/",
		];
		const messages = bad.map((href) => {
			const parsed = parseOrbitUrl(href);
			return parsed.ok ? "parsed" : parsed.message;
		});
		assert({
			given: "six invalid orbit:// URLs",
			should: "fail each with a message that includes the usage line",
			actual: messages.map(
				(message) => message !== "parsed" && message.includes("orbit://tasks?project="),
			),
			expected: bad.map(() => true),
		});
	});

	it("AC-7.2 given a single trailing slash: should parse exactly like the URL without it", () => {
		assert({
			given: "orbit://me/, orbit://projects/ and orbit://db/x1/",
			should: "parse each like the URL without its trailing slash",
			actual: [routeOf("orbit://me/"), routeOf("orbit://projects/"), routeOf("orbit://db/x1/")],
			expected: [routeOf("orbit://me"), routeOf("orbit://projects"), routeOf("orbit://db/x1")],
		});
	});

	it("AC-7.2 given an empty path segment or a URL outside orbit://: should fail with the usage line", () => {
		const bad = ["orbit://db//rows", "orbit://doc/", "orbit://tasks//", "orbit:", "orbit:me"];
		assert({
			given:
				"a doubled slash in db//rows, a trailing slash, an empty doc id, and non orbit:// forms",
			should: "fail each with a message that includes the usage line",
			actual: bad.map((href) => {
				const parsed = parseOrbitUrl(href);
				return !parsed.ok && parsed.message.includes("orbit://tasks?project=");
			}),
			expected: bad.map(() => true),
		});
	});
});
