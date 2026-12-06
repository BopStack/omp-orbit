import { describe, it } from "vitest";
import { assert } from "riteway/vitest";
import { catalog } from "./catalog.ts";
import { mergedParameters, OP_NAMES } from "./params.ts";

type Schema = Readonly<Record<string, unknown>>;
const properties = (schema: Schema): Readonly<Record<string, Schema>> => {
	const value = schema["properties"];
	return typeof value === "object" && value !== null
		? (value as Readonly<Record<string, Schema>>)
		: {};
};

const params = mergedParameters(catalog);
const merged = properties(params);

describe("mergedParameters()", () => {
	it("AC-4.2 given the catalog: should be an object schema with op required and additionalProperties false", () => {
		assert({
			given: "the merged parameter schema of the 34-tool catalog",
			should: "require op, forbid additional properties and offer op/about at top level",
			actual: [
				params["type"],
				params["required"],
				params["additionalProperties"],
				"about" in merged,
			],
			expected: ["object", ["op"], false, true],
		});
	});

	it("AC-4.2 given the catalog: should enumerate every catalog op plus help on the op property", () => {
		const opEnum = merged["op"]?.["enum"];
		assert({
			given: "the op property",
			should: "enumerate the 34 catalog ops and help, and nothing else",
			actual: [...(Array.isArray(opEnum) ? opEnum : [])].sort((a, b) =>
				String(a).localeCompare(String(b)),
			),
			expected: [...OP_NAMES, "help"].sort((a, b) => a.localeCompare(b)),
		});
	});

	it("AC-4.2 given every catalog property: should appear once at top level", () => {
		const names = new Set<string>();
		for (const tool of catalog) {
			for (const name of Object.keys(properties(tool.inputSchema))) names.add(name);
		}
		assert({
			given: "the union of property names across all catalog ops",
			should: "appear as top-level properties (besides op and about)",
			actual: Object.keys(merged)
				.filter((key) => key !== "op" && key !== "about")
				.sort(),
			expected: [...names].sort(),
		});
	});

	it("AC-4.2 given a property that some ops allow null: should be nullable in the merged schema", () => {
		assert({
			given:
				"recurrence (nullable in update_task), estimate (integer or null in create_task) and title (null allowed by update_task)",
			should: "allow null alongside the non-null type",
			actual: [merged["estimate"]?.["type"], merged["title"]?.["type"]],
			expected: [
				["integer", "null"],
				["string", "null"],
			],
		});
	});

	it("AC-4.2 given ops that disagree on a property's non-null type: should drop the type constraint", () => {
		const disagree = mergedParameters([
			{
				name: "a",
				description: "first",
				inputSchema: {
					type: "object",
					properties: { x: { type: "string", description: "from a" } },
				},
				annotations: {
					readOnlyHint: true,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: false,
				},
			},
			{
				name: "b",
				description: "second",
				inputSchema: {
					type: "object",
					properties: { x: { type: "integer", description: "from b" } },
				},
				annotations: {
					readOnlyHint: true,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: false,
				},
			},
		]);
		const x = properties(disagree)["x"];
		assert({
			given: "x is a string in op a and an integer in op b",
			should: "merge x without a type and keep the first op's description",
			actual: [x?.["type"], x?.["description"]],
			expected: [undefined, "from a"],
		});
	});
});
