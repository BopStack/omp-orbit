import { describe, it } from "vitest";
import { assert } from "riteway/vitest";
import { approvalFor, type ApprovalDecision } from "./approval.ts";

const reasonOf = (decision: ApprovalDecision): string =>
	typeof decision === "string" ? "" : (decision.reason ?? "");

describe("approvalFor()", () => {
	it("AC-6.1 given a read-only op or help: should return the read tier", () => {
		assert({
			given: "get_task (readOnlyHint) and help",
			should: "classify both as read",
			actual: [approvalFor({ op: "get_task", task_id: "X" }), approvalFor({ op: "help" })],
			expected: ["read", "read"],
		});
	});

	it("AC-6.2 given a non-read-only, non-destructive op: should return the write tier", () => {
		assert({
			given: "create_task (neither read-only nor destructive)",
			should: "classify it as write",
			actual: approvalFor({ op: "create_task", title: "x" }),
			expected: "write",
		});
	});

	it("AC-6.3 given a destructive op: should force a write-tier override whose reason names the op", () => {
		const decision = approvalFor({ op: "update_task", task_id: "X", expected_version: 1 });
		assert({
			given: "update_task (destructiveHint)",
			should: "return tier write with override true and a reason naming update_task",
			actual: [
				typeof decision === "string" ? undefined : decision.tier,
				typeof decision === "string" ? undefined : decision.override,
				reasonOf(decision).includes("update_task"),
			],
			expected: ["write", true, true],
		});
	});

	it("AC-6.3 given delete_task with permanent true: should state that the deletion is permanent and irreversible", () => {
		const reason = reasonOf(
			approvalFor({ op: "delete_task", task_id: "X", expected_version: 1, permanent: true }),
		);
		assert({
			given: "delete_task with permanent true",
			should: "give a reason that states the deletion is permanent",
			actual: [
				reason.includes("delete_task"),
				reason.includes("permanent"),
				reason.includes("irreversible"),
			],
			expected: [true, true, true],
		});
	});

	it("AC-6.3 given delete_database_property and trash_database_rows: should state irreversible and trash effects", () => {
		const property = reasonOf(
			approvalFor({ op: "delete_database_property", database_id: "d", property: "p" }),
		);
		const rows = reasonOf(
			approvalFor({ op: "trash_database_rows", database_id: "d", row_ids: ["r"] }),
		);
		assert({
			given: "delete_database_property and trash_database_rows",
			should: "state irreversible for the property and trash for the rows",
			actual: [property.includes("irreversible"), rows.includes("trash")],
			expected: [true, true],
		});
	});

	it("AC-6.4 given a missing, unknown or non-object op: should fail closed with the exec tier", () => {
		assert({
			given: "undefined args, an empty object, an unknown op and a string",
			should: "return exec for each",
			actual: [
				approvalFor(undefined),
				approvalFor({}),
				approvalFor({ op: "not_an_op" }),
				approvalFor("get_task"),
			],
			expected: ["exec", "exec", "exec", "exec"],
		});
	});
});
