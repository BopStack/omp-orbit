import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import * as typebox from "@oh-my-pi/omptype/typebox";
import { describe, it, vi } from "vitest";
import { assert } from "riteway/vitest";
import extension, { registerOrbit } from "./extension.ts";
import { BASE_URL, fakeHttp, makeTree, orbitResponder, TOKEN } from "./test-support.ts";

// The default export registers the scheme through omp's global router; this fake keeps that out of the tests.
const schemeRegistrations = vi.hoisted(() => [] as Array<{ readonly scheme: string }>);
vi.mock("@oh-my-pi/pi-coding-agent/internal-urls", () => ({
	InternalUrlRouter: {
		instance: () => ({
			register: (handler: { readonly scheme: string }) => {
				schemeRegistrations.push(handler);
			},
		}),
	},
}));

type Host = Pick<ExtensionAPI, "registerTool" | "typebox">;
type Tool = Parameters<Host["registerTool"]>[0];
type Registered = Pick<Tool, "name" | "label" | "loadMode">;

// A minimal host: only the members registerOrbit touches, typed against the real Pick. No casts.
const fakePi = () => {
	const tools: Registered[] = [];
	const pi: Host = {
		registerTool: (tool) => {
			tools.push({ name: tool.name, label: tool.label, loadMode: tool.loadMode });
		},
		typebox,
	};
	return { pi, tools };
};

const fakeRouter = () => {
	const handlers: { readonly scheme: string }[] = [];
	const importInternalUrls = async () => ({
		InternalUrlRouter: {
			instance: () => ({
				register: (handler: { readonly scheme: string }) => {
					handlers.push(handler);
				},
			}),
		},
	});
	return { handlers, importInternalUrls };
};

describe("registerOrbit()", () => {
	it("AC-4.1 given an extension host: should register exactly one tool named orbit, labelled Orbit, discoverable", async () => {
		const { pi, tools } = fakePi();
		await registerOrbit(pi, {
			importInternalUrls: fakeRouter().importInternalUrls,
			env: { ORBIT_TOKEN: TOKEN, ORBIT_URL: BASE_URL },
		});
		assert({
			given: "registerOrbit with a fake pi host",
			should: "register exactly one tool named orbit with label Orbit and loadMode discoverable",
			actual: tools.map((tool) => [tool.name, tool.label, tool.loadMode]),
			expected: [["orbit", "Orbit", "discoverable"]],
		});
	});

	it("AC-7.1 given the internal-urls module loads: should register the orbit scheme handler with the router", async () => {
		const { pi } = fakePi();
		const router = fakeRouter();
		await registerOrbit(pi, {
			importInternalUrls: router.importInternalUrls,
			env: { ORBIT_TOKEN: TOKEN },
		});
		assert({
			given: "a router that accepts registrations",
			should: "register one handler whose scheme is orbit",
			actual: router.handlers.map((handler) => handler.scheme),
			expected: ["orbit"],
		});
	});

	it("AC-7.1 given the internal-urls import fails: should warn, keep the tool, and never reject", async () => {
		const { pi, tools } = fakePi();
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const outcome = await registerOrbit(pi, {
			importInternalUrls: async () => {
				throw new Error("module missing");
			},
			env: { ORBIT_TOKEN: TOKEN },
		}).then(
			() => "resolved",
			() => "rejected",
		);
		const warned = warn.mock.calls.length > 0;
		warn.mockRestore();
		assert({
			given: "the internal-urls module cannot be imported",
			should: "log a warning, keep the tool registered, and never reject",
			actual: [outcome, tools.length, warned],
			expected: ["resolved", 1, true],
		});
	});

	it("AC-4.1 given the default export: should be the extension function that registers the tool", async () => {
		const { pi, tools } = fakePi();
		const cwd = await makeTree({});
		const cwdSpy = vi.spyOn(process, "cwd").mockReturnValue(cwd);
		try {
			extension(pi as Parameters<typeof extension>[0]);
			assert({
				given: "the default export of extension.ts called with a fake pi host",
				should: "register the orbit tool synchronously",
				actual: tools.map((tool) => tool.name),
				expected: ["orbit"],
			});
			await vi.waitFor(() => {
				if (schemeRegistrations.length !== 1) throw new Error("orbit:// not registered yet");
			});
		} finally {
			cwdSpy.mockRestore();
		}
	});

	it("AC-7.1 given a registration with an HTTP layer available: should send no request while registering", async () => {
		const { pi } = fakePi();
		const fake = fakeHttp(orbitResponder());
		await registerOrbit(pi, {
			importInternalUrls: fakeRouter().importInternalUrls,
			env: { ORBIT_TOKEN: TOKEN },
			layer: fake.layer,
		});
		assert({
			given: "a registration with a fake HTTP layer available",
			should: "send no request during registration",
			actual: fake.requests.length,
			expected: 0,
		});
	});
});
