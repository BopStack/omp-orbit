import { describe, it } from "vitest";
import { assert } from "riteway/vitest";
import {
	renderDatabase,
	renderDoc,
	renderDocsTree,
	renderMe,
	renderProjects,
	renderRows,
	renderTask,
	renderTaskList,
} from "./render.ts";

describe("renderTask()", () => {
	const task = {
		identifier: "BOPSTACK-10",
		title: "Fix login",
		statusName: "In progress",
		priority: "high",
		labels: ["Bug", "Docs"],
		assignees: ["Ana"],
		parent: "BOPSTACK-1",
		milestoneId: "ms-1",
		cycleId: "cy-1",
		estimate: 3,
		dueAt: "2026-12-10",
		createdAt: "2026-12-01T10:00:00Z",
		updatedAt: "2026-12-02T10:00:00Z",
		url: "https://orbit.test/tasks/t1?workspace=w1",
		version: 4,
		description: "Users cannot log in.",
		comments: [{ author: "Ana", createdAt: "2026-12-02T11:00:00Z", body: "Reproduced." }],
	};

	it("AC-7.3 given a task with metadata and comments: should render the heading, name bullets, description and comments", () => {
		const markdown = renderTask(task);
		assert({
			given:
				"a task with status, labels, assignees, parent, milestone, cycle, estimate, due, dates, url, version and comments",
			should:
				"start with '# <identifier>: <title>' and show each metadata value, the description and the comments",
			actual: [
				markdown.startsWith("# BOPSTACK-10: Fix login\n"),
				markdown.includes("- **Status:** In progress"),
				markdown.includes("- **Priority:** high"),
				markdown.includes("- **Labels:** Bug, Docs"),
				markdown.includes("- **Assignees:** Ana"),
				markdown.includes("- **Parent:** BOPSTACK-1"),
				markdown.includes("- **Milestone:** ms-1"),
				markdown.includes("- **Cycle:** cy-1"),
				markdown.includes("- **Estimate:** 3"),
				markdown.includes("- **Due:** 2026-12-10"),
				markdown.includes("- **Created:** 2026-12-01T10:00:00Z"),
				markdown.includes("- **Updated:** 2026-12-02T10:00:00Z"),
				markdown.includes("- **URL:** https://orbit.test/tasks/t1?workspace=w1"),
				markdown.includes("- **Version:** 4"),
				markdown.includes("## Description\n\nUsers cannot log in."),
				markdown.includes("## Comments"),
				markdown.includes("### Ana · 2026-12-02T11:00:00Z\n\nReproduced."),
			],
			expected: Array.from({ length: 17 }, () => true),
		});
	});

	it("AC-7.3 given comments hidden (undefined) and no optional fields: should omit the comments section and optional bullets", () => {
		const markdown = renderTask({
			...task,
			comments: undefined,
			parent: undefined,
			milestoneId: undefined,
			cycleId: undefined,
			estimate: undefined,
			dueAt: undefined,
			labels: [],
			assignees: [],
		});
		assert({
			given: "a task rendered with comments hidden and no optional metadata",
			should:
				"omit the Comments section, Parent, Milestone, Cycle, Estimate, Due, Labels and Assignees",
			actual: [
				markdown.includes("## Comments"),
				markdown.includes("Parent"),
				markdown.includes("Milestone"),
				markdown.includes("Cycle"),
				markdown.includes("Estimate"),
				markdown.includes("Due"),
				markdown.includes("Labels"),
				markdown.includes("Assignees"),
			],
			expected: [false, false, false, false, false, false, false, false],
		});
	});
});

describe("renderTaskList()", () => {
	it("AC-7.4 given rows and a next page URL: should render the table and a trailing next-page line", () => {
		const markdown = renderTaskList({
			rows: [
				{
					identifier: "ENG-1",
					title: "A | B",
					status: "Todo",
					priority: "low",
					updated: "2026-12-01",
				},
			],
			nextUrl: "orbit://tasks?project=ENG&cursor=c2",
		});
		assert({
			given: "one row whose title has a pipe, and a next cursor",
			should:
				"render the identifier | title | status | priority | updated table, escape the pipe, and end with the next URL",
			actual: [
				markdown.includes("| identifier | title | status | priority | updated |"),
				markdown.includes("| ENG-1 | A \\| B | Todo | low | 2026-12-01 |"),
				markdown.trimEnd().endsWith("Next page: orbit://tasks?project=ENG&cursor=c2"),
			],
			expected: [true, true, true],
		});
	});
});

describe("renderDoc()", () => {
	it("AC-7.5 given a doc: should render title, meta bullets with the web URL, then the markdown verbatim", () => {
		const markdown = "# Plan\n\n- [ ] step\n\n```ts\nconst x = 1\n```";
		const rendered = renderDoc({
			id: "d1",
			title: "Plan",
			kind: "page",
			version: 3,
			updatedAt: "2026-12-02T10:00:00Z",
			webUrl: "https://orbit.test/docs/d1",
			markdown,
		});
		assert({
			given: "a page doc with markdown containing a list and a code fence",
			should:
				"start with '# Plan', list id, kind, version, updated_at and URL, and include the markdown verbatim",
			actual: [
				rendered.startsWith("# Plan\n"),
				rendered.includes("- **ID:** d1"),
				rendered.includes("- **Kind:** page"),
				rendered.includes("- **Version:** 3"),
				rendered.includes("- **Updated:** 2026-12-02T10:00:00Z"),
				rendered.includes("- **URL:** https://orbit.test/docs/d1"),
				rendered.endsWith(markdown),
			],
			expected: [true, true, true, true, true, true, true],
		});
	});

	it("AC-7.5 given a doc whose markdown starts with a heading: should put exactly one blank line between the meta bullets and the body", () => {
		const rendered = renderDoc({
			id: "d1",
			title: "Plan",
			kind: "page",
			version: 3,
			updatedAt: "2026-12-02T10:00:00Z",
			webUrl: "https://orbit.test/docs/d1",
			markdown: "# Body\n\nText.",
		});
		assert({
			given: "a doc whose markdown is '# Body' followed by a paragraph",
			should: "render the title, the meta bullets, one blank line, then the body verbatim",
			actual: rendered,
			expected:
				"# Plan\n\n- **ID:** d1\n- **Kind:** page\n- **Version:** 3\n- **Updated:** 2026-12-02T10:00:00Z\n- **URL:** https://orbit.test/docs/d1\n\n# Body\n\nText.",
		});
	});
});

describe("renderDocsTree()", () => {
	it("AC-7.6 given docs and databases with parents and positions: should indent children under parents, ordered by position", () => {
		const markdown = renderDocsTree([
			{ id: "c2", title: "Second child", kind: "page", parentId: "root", position: 2 },
			{ id: "root", title: "Root", kind: "page", parentId: null, position: 1 },
			{ id: "c1", title: "First child", kind: "page", parentId: "root", position: 1 },
			{ id: "db1", title: "Tasks db", kind: "database", parentId: null, position: 2 },
		]);
		assert({
			given: "a root page with two children and a database at the top level",
			should:
				"list roots then children indented by two spaces, with orbit://doc or orbit://db links",
			actual: markdown.split("\n"),
			expected: [
				"- Root — orbit://doc/root",
				"  - First child — orbit://doc/c1",
				"  - Second child — orbit://doc/c2",
				"- Tasks db — orbit://db/db1",
			],
		});
	});
});

describe("renderDatabase() and renderRows()", () => {
	it("AC-7.7 given a database: should render title, property table with options, views and row count", () => {
		const markdown = renderDatabase({
			id: "x1",
			title: "Bugs",
			rowCount: 12,
			properties: [
				{ name: "Status", type: "select", options: "Todo, Done" },
				{ name: "Due", type: "date", options: "" },
			],
			views: [{ id: "v1", name: "Board", type: "board" }],
		});
		assert({
			given: "a database with a select property, a date property, one view and 12 rows",
			should:
				"render the title, properties (name, type, options), views (id, name, type) and the row count",
			actual: [
				markdown.startsWith("# Bugs\n"),
				markdown.includes("- **Rows:** 12"),
				markdown.includes("| name | type | options |"),
				markdown.includes("| Status | select | Todo, Done |"),
				markdown.includes("| id | name | type |"),
				markdown.includes("| v1 | Board | board |"),
			],
			expected: [true, true, true, true, true, true],
		});
	});

	it("AC-7.7 given rows with arrays, references, ranges and nulls: should stringify each value and link the next page", () => {
		const markdown = renderRows({
			title: "Bugs",
			titleColumn: "title",
			columns: ["Status", "Owner", "Tags", "Span", "Done"],
			rows: [
				{
					title: "Crash",
					values: {
						Status: { id: "s1", name: "Todo" },
						Owner: [
							{ id: "u1", name: "Ana" },
							{ id: "u2", name: "Bo" },
						],
						Tags: ["a", "b"],
						Span: { start: "2026-12-01", end: "2026-12-03" },
						Done: null,
					},
				},
			],
			nextUrl: "orbit://db/x1/rows?view=v1&limit=50&cursor=c2",
		});
		assert({
			given:
				"a row whose values are a reference, a list of references, arrays, a date range and null",
			should:
				"render names, joined arrays, 'start → end' ranges and empty cells, then the next URL",
			actual: [
				markdown.includes("| title | Status | Owner | Tags | Span | Done |"),
				markdown.includes("| Crash | Todo | Ana, Bo | a, b | 2026-12-01 → 2026-12-03 |  |"),
				markdown.trimEnd().endsWith("Next page: orbit://db/x1/rows?view=v1&limit=50&cursor=c2"),
			],
			expected: [true, true, true],
		});
	});

	it("AC-7.7 given a title-type property named 'description': should head the first column with that name, once, and not repeat it as a column", () => {
		const markdown = renderRows({
			title: "Bugs",
			titleColumn: "description",
			columns: ["Status"],
			rows: [{ title: "Crash", values: { Status: { id: "s1", name: "Todo" } } }],
		});
		assert({
			given: "a title-type property named 'description' and one select column",
			should: "head the table '| description | Status |' with the row title under it",
			actual: markdown.split("\n").slice(2, 5),
			expected: ["| description | Status |", "| --- | --- |", "| Crash | Todo |"],
		});
	});

	it("AC-7.7 given date ranges with a missing start or end: should render the start alone, '→ end', 'start → end', or an empty cell", () => {
		const markdown = renderRows({
			title: "Bugs",
			titleColumn: "title",
			columns: ["Open", "Close", "Span", "Blank"],
			rows: [
				{
					title: "Crash",
					values: {
						Open: { start: "2026-11-20", end: null },
						Close: { start: null, end: "2026-11-25" },
						Span: { start: "2026-12-01", end: "2026-12-03" },
						Blank: { start: null, end: null },
					},
				},
			],
		});
		assert({
			given: "date ranges with a null end, a null start, both dates, and neither",
			should: "render '2026-11-20', '→ 2026-11-25', '2026-12-01 → 2026-12-03' and an empty cell",
			actual: markdown.split("\n")[4],
			expected: "| Crash | 2026-11-20 | → 2026-11-25 | 2026-12-01 → 2026-12-03 |  |",
		});
	});
});

describe("renderMe() and renderProjects()", () => {
	it("AC-7.8 given the account: should render user, workspace, token name, scopes and approved project count", () => {
		const markdown = renderMe({
			user: { displayName: "Bruno", email: "b@example.test" },
			workspace: "Home",
			tokenName: "omp",
			scopes: ["tasks:read", "docs:read"],
			approvedProjects: 3,
		});
		assert({
			given: "a user with a token scoped to tasks:read and docs:read over 3 projects",
			should: "render user, workspace, token name, scopes and the approved project count",
			actual: [
				markdown.includes("- **User:** Bruno (b@example.test)"),
				markdown.includes("- **Workspace:** Home"),
				markdown.includes("- **Token:** omp"),
				markdown.includes("- **Scopes:** tasks:read, docs:read"),
				markdown.includes("- **Approved projects:** 3"),
			],
			expected: [true, true, true, true, true],
		});
	});

	it("AC-7.8 given projects: should render a key | name | id table", () => {
		assert({
			given: "two projects",
			should: "render the key | name | id table",
			actual: renderProjects([
				{ key: "ENG", name: "Engineering", id: "p1" },
				{ key: "OPS", name: "Operations", id: "p2" },
			]).split("\n"),
			expected: [
				"| key | name | id |",
				"| --- | --- | --- |",
				"| ENG | Engineering | p1 |",
				"| OPS | Operations | p2 |",
			],
		});
	});
});
