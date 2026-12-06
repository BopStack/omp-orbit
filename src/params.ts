import { Schema } from "effect";
import { catalog } from "./catalog.ts";
import type { CatalogTool, JsonObject } from "./catalog-render.ts";

export const HELP_OP = "help";

/** Every op the catalog knows, sorted by name. */
export const OP_NAMES: ReadonlyArray<string> = catalog.map((tool) => tool.name);

export const findTool = (name: string): CatalogTool | undefined =>
	catalog.find((tool) => tool.name === name);

const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Unknown));
const isStringArray = Schema.is(Schema.Array(Schema.String));

const recordOf = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
	isRecord(value) ? value : undefined;

const typeNames = (value: unknown): ReadonlyArray<string> => {
	if (typeof value === "string") return [value];
	return isStringArray(value) ? value : [];
};

export interface OpParams {
	readonly properties: Readonly<Record<string, unknown>>;
	readonly required: ReadonlyArray<string>;
	readonly optional: ReadonlyArray<string>;
}

/** The declared params of one op, read from its inputSchema. */
export const paramsOf = (tool: CatalogTool): OpParams => {
	const properties = recordOf(tool.inputSchema["properties"]) ?? {};
	const required = typeNames(tool.inputSchema["required"]);
	return {
		properties,
		required,
		optional: Object.keys(properties).filter((key) => !required.includes(key)),
	};
};

export type ArgsCheck =
	| { readonly ok: true; readonly args: Readonly<Record<string, unknown>> }
	| { readonly ok: false; readonly message: string };

/**
 * Keeps only the arguments the op declares (undefined dropped, explicit null kept).
 * Unknown params and missing required params fail before any request is sent.
 */
export const checkArgs = (op: string, input: Readonly<Record<string, unknown>>): ArgsCheck => {
	const tool = findTool(op);
	if (tool === undefined) {
		return { ok: false, message: `Unknown op "${op}". Known ops: ${OP_NAMES.join(", ")}, help.` };
	}
	const { properties, required } = paramsOf(tool);
	const declared = Object.keys(properties);
	const given = Object.keys(input).filter((key) => key !== "op" && input[key] !== undefined);
	const unexpected = given.filter((key) => !declared.includes(key));
	if (unexpected.length > 0) {
		return {
			ok: false,
			message: `Unexpected parameter(s) for ${op}: ${unexpected.join(", ")}. ${op} takes: ${declared.join(", ") || "no parameters"}.`,
		};
	}
	const missing = required.filter((key) => input[key] === undefined);
	if (missing.length > 0) {
		return {
			ok: false,
			message: `Missing required parameter(s) for ${op}: ${missing.join(", ")}.`,
		};
	}
	return { ok: true, args: Object.fromEntries(given.map((key) => [key, input[key]])) };
};

/** One line naming an op's required and optional params, for error messages. */
export const signatureOf = (op: string): string => {
	const tool = findTool(op);
	if (tool === undefined) return `Unknown op "${op}".`;
	const { required, optional } = paramsOf(tool);
	return `${op} signature: required: ${required.join(", ") || "none"}; optional: ${optional.join(", ") || "none"}.`;
};

interface TypeInfo {
	readonly types: ReadonlyArray<string>;
	readonly nullable: boolean;
}

const MAX_REF_DEPTH = 8;

const typeInfo = (
	schema: unknown,
	defs: Readonly<Record<string, unknown>>,
	depth: number,
): TypeInfo => {
	const record = recordOf(schema);
	if (record === undefined || depth > MAX_REF_DEPTH) return { types: [], nullable: false };
	const ref = record["$ref"];
	if (typeof ref === "string") {
		return typeInfo(defs[ref.replace("#/$defs/", "")], defs, depth + 1);
	}
	const branches = [record["anyOf"], record["oneOf"]].flatMap((value) =>
		Array.isArray(value) ? value : [],
	);
	const types: string[] = [];
	let nullable = false;
	for (const branch of branches) {
		const info = typeInfo(branch, defs, depth + 1);
		types.push(...info.types);
		nullable = nullable || info.nullable;
	}
	for (const name of typeNames(record["type"])) {
		if (name === "null") nullable = true;
		else types.push(name);
	}
	return { types: [...new Set(types)], nullable };
};

interface Occurrence {
	readonly schema: unknown;
	readonly defs: Readonly<Record<string, unknown>>;
}

const OP_PROPERTY = {
	type: "string",
	enum: [...OP_NAMES, HELP_OP],
	description:
		'The Orbit op to run. Use "help" (optionally with "about") to list ops or read one op\'s schema.',
};

const ABOUT_PROPERTY = {
	type: "string",
	description: 'With op "help": the op to describe. Omit for the compact op list.',
};

/**
 * One merged JSON Schema for the `orbit` tool: op (required, enum of every op plus help), about, and every
 * property of every op once at top level. A property is nullable if any op allows null; its type is kept only
 * when the ops agree on the non-null type; the description comes from the first op that has one.
 */
export const mergedParameters = (tools: ReadonlyArray<CatalogTool> = catalog): JsonObject => {
	const occurrences = new Map<string, Occurrence[]>();
	for (const tool of tools) {
		const defs = recordOf(tool.inputSchema["$defs"]) ?? {};
		for (const [name, schema] of Object.entries(paramsOf(tool).properties)) {
			occurrences.set(name, [...(occurrences.get(name) ?? []), { schema, defs }]);
		}
	}
	const properties: Record<string, unknown> = { op: OP_PROPERTY, about: ABOUT_PROPERTY };
	for (const [name, list] of occurrences) {
		const infos = list.map((occurrence) => typeInfo(occurrence.schema, occurrence.defs, 0));
		const nullable = infos.some((info) => info.nullable);
		const nonNull = [...new Set(infos.flatMap((info) => info.types))];
		const property: Record<string, unknown> = {};
		const only = nonNull.length === 1 ? nonNull[0] : undefined;
		if (only !== undefined) property["type"] = nullable ? [only, "null"] : only;
		const description = list
			.map((occurrence) => recordOf(occurrence.schema)?.["description"])
			.find((value) => typeof value === "string");
		if (description !== undefined) property["description"] = description;
		const items = list
			.map((occurrence) => recordOf(occurrence.schema)?.["items"])
			.find((value) => recordOf(value) !== undefined && recordOf(value)?.["$ref"] === undefined);
		if (only === "array" && items !== undefined) property["items"] = items;
		properties[name] = property;
	}
	return {
		type: "object",
		additionalProperties: false,
		required: ["op"],
		properties,
	};
};
