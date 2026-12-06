import { Schema } from "effect";
import { findTool, HELP_OP } from "./params.ts";

export type ApprovalTier = "read" | "write" | "exec";

export type ApprovalDecision =
	| ApprovalTier
	| { readonly tier: "write"; readonly override: true; readonly reason: string };

const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Unknown));

const reasonFor = (op: string, args: Readonly<Record<string, unknown>>): string => {
	if (op === "delete_task") {
		return args["permanent"] === true
			? "Orbit delete_task: permanently deletes the task (irreversible)."
			: "Orbit delete_task: moves the task to trash.";
	}
	if (op === "delete_database_property") {
		return "Orbit delete_database_property: permanently deletes the property and its values (irreversible).";
	}
	if (op === "trash_database_rows") {
		return "Orbit trash_database_rows: moves the rows to trash.";
	}
	return `Orbit ${op}: changes or deletes existing data (destructive).`;
};

/**
 * The approval tier of an `orbit` call, from the op's catalog annotations. help is read-only; a missing or
 * unknown op fails closed to exec.
 */
export const approvalFor = (args: unknown): ApprovalDecision => {
	if (!isRecord(args)) return "exec";
	const op = args["op"];
	if (typeof op !== "string") return "exec";
	if (op === HELP_OP) return "read";
	const tool = findTool(op);
	if (tool === undefined) return "exec";
	if (tool.annotations.destructiveHint) {
		return { tier: "write", override: true, reason: reasonFor(op, args) };
	}
	return tool.annotations.readOnlyHint ? "read" : "write";
};
