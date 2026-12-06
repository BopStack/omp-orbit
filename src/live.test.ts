import { describe, it } from "vitest";
import { assert } from "riteway/vitest";
import { createOrbitRuntime } from "./clients.ts";
import { createOrbitHandler } from "./protocol.ts";
import { executeOrbit } from "./tool.ts";

// Read-only checks against the real Orbit server. Run with ORBIT_LIVE=1 from a directory whose
// ancestors include the .env that holds ORBIT_TOKEN. The token is never printed.
const live = process.env["ORBIT_LIVE"] === "1";
const cwd = process.cwd();
const runtime = createOrbitRuntime();

const internal = (href: string) => Object.assign(new URL(href), { rawHost: new URL(href).host });

describe.skipIf(!live)("DOD-3 live, read-only", () => {
	it("DOD-3 given the real server: should answer get_me and list_projects without an error result", async () => {
		const me = await executeOrbit({ op: "get_me" }, { cwd, runtime });
		const projects = await executeOrbit({ op: "list_projects" }, { cwd, runtime });
		assert({
			given: "get_me and list_projects against the live server",
			should: "return a non-error text result for both",
			actual: [
				me.isError === true,
				projects.isError === true,
				me.content.some((part) => part.type === "text" && part.text.length > 0),
			],
			expected: [false, false, true],
		});
	});

	it("DOD-3 given the real server: should render orbit://projects and orbit://task/<first identifier>", async () => {
		const handler = await createOrbitHandler({ runtime, fallbackCwd: () => cwd });
		const tasks = await executeOrbit({ op: "list_tasks", limit: 1 }, { cwd, runtime });
		const structured = tasks.details?.structuredContent as
			| { items?: ReadonlyArray<{ identifier?: string }> }
			| undefined;
		const identifier = structured?.items?.[0]?.identifier;
		const projects = await handler.resolve(internal("orbit://projects"));
		const task =
			identifier === undefined
				? undefined
				: await handler.resolve(internal(`orbit://task/${identifier}`));
		assert({
			given: "the live server, with its first task identifier",
			should: "render a projects table and a task heading for that identifier",
			actual: [
				projects.content.startsWith("| key | name | id |"),
				task === undefined ? "no task in workspace" : task.content.startsWith(`# ${identifier}:`),
			],
			expected: [true, identifier === undefined ? "no task in workspace" : true],
		});
	});
});
