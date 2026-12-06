const compact = <T extends Record<string, unknown>>(record: T): T =>
	Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined)) as T;

/** A parsed `orbit://` URL. Optional fields are absent when the URL does not give them. */
export type OrbitRoute =
	| { readonly kind: "index" }
	| { readonly kind: "me" }
	| { readonly kind: "projects" }
	| {
			readonly kind: "tasks";
			readonly project?: string;
			readonly query?: string;
			readonly limit: number;
			readonly cursor?: string;
			readonly milestone?: string;
			readonly cycle?: string;
			readonly parent?: string;
	  }
	| { readonly kind: "task"; readonly ref: string; readonly comments: boolean }
	| { readonly kind: "docs"; readonly project?: string }
	| { readonly kind: "doc"; readonly id: string }
	| { readonly kind: "database"; readonly id: string }
	| {
			readonly kind: "rows";
			readonly id: string;
			readonly view?: string;
			readonly limit: number;
			readonly cursor?: string;
	  };

export type ParsedOrbitUrl =
	| { readonly ok: true; readonly route: OrbitRoute }
	| { readonly ok: false; readonly message: string };

export const USAGE = [
	"Expected one of:",
	"- orbit://  (this index)",
	"- orbit://me",
	"- orbit://projects",
	"- orbit://tasks?project=<KEY|id>&query=&limit=&cursor=&milestone=&cycle=&parent=  (limit 1..100, default 30)",
	"- orbit://task/<IDENT|uuid>  or  orbit://<IDENT>  (?comments=0 hides comments)",
	"- orbit://docs?project=<KEY|id>",
	"- orbit://doc/<id>",
	"- orbit://db/<id>  or  orbit://db/<id>/rows?view=&limit=&cursor=  (limit 1..100, default 50)",
].join("\n");

const IDENT = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIGITS = /^\d+$/;

const fail = (reason: string): ParsedOrbitUrl => ({ ok: false, message: `${reason}\n${USAGE}` });

const limitParam = (
	params: URLSearchParams,
	fallback: number,
): { readonly ok: true; readonly value: number } | { readonly ok: false } => {
	const raw = params.get("limit");
	if (raw === null) return { ok: true, value: fallback };
	const value = Number(raw);
	return DIGITS.test(raw) && value >= 1 && value <= 100 ? { ok: true, value } : { ok: false };
};

const decodeSegment = (segment: string): string | undefined => {
	try {
		return decodeURIComponent(segment);
	} catch {
		return undefined;
	}
};

/** Parses an `orbit://` URL. Pure: no network. Anything outside the grammar fails with the usage text. */
export const parseOrbitUrl = (href: string): ParsedOrbitUrl => {
	let url: URL;
	try {
		url = new URL(href);
	} catch {
		return fail(`Not an orbit:// URL: ${href}`);
	}
	if (url.protocol !== "orbit:" || !url.href.startsWith("orbit://"))
		return fail(`Not an orbit:// URL: ${href}`);

	// One trailing slash is harmless; a doubled slash is an empty segment.
	const path = url.pathname.endsWith("/") ? url.pathname.slice(0, -1) : url.pathname;
	const rawSegments = path === "" ? [] : path.slice(1).split("/");
	if (rawSegments.some((raw) => raw === "")) return fail(`Empty path segment in ${href}`);
	const segments: string[] = [];
	for (const raw of rawSegments) {
		const segment = decodeSegment(raw);
		if (segment === undefined) return fail(`Malformed path segment in ${href}`);
		segments.push(segment);
	}
	const params = url.searchParams;
	const host = url.host;

	if (host === "" && segments.length === 0) return { ok: true, route: { kind: "index" } };
	if (host === "me" && segments.length === 0) return { ok: true, route: { kind: "me" } };
	if (host === "projects" && segments.length === 0)
		return { ok: true, route: { kind: "projects" } };

	if (host === "tasks" && segments.length === 0) {
		const limit = limitParam(params, 30);
		if (!limit.ok)
			return fail(`limit must be an integer from 1 to 100 (got "${params.get("limit")}").`);
		return {
			ok: true,
			route: compact({
				kind: "tasks" as const,
				project: params.get("project") ?? undefined,
				query: params.get("query") ?? undefined,
				limit: limit.value,
				cursor: params.get("cursor") ?? undefined,
				milestone: params.get("milestone") ?? undefined,
				cycle: params.get("cycle") ?? undefined,
				parent: params.get("parent") ?? undefined,
			}),
		};
	}

	if (host === "task" && segments.length === 1) {
		const ref = segments[0] ?? "";
		if (!IDENT.test(ref) && !UUID.test(ref))
			return fail(`"${ref}" is not a task identifier or id.`);
		return { ok: true, route: { kind: "task", ref, comments: params.get("comments") !== "0" } };
	}
	if (segments.length === 0 && IDENT.test(host)) {
		return {
			ok: true,
			route: { kind: "task", ref: host, comments: params.get("comments") !== "0" },
		};
	}

	if (host === "docs" && segments.length === 0) {
		return { ok: true, route: { kind: "docs", project: params.get("project") ?? undefined } };
	}
	if (host === "doc" && segments.length === 1) {
		return { ok: true, route: { kind: "doc", id: segments[0] ?? "" } };
	}
	if (host === "db" && segments.length === 1) {
		return { ok: true, route: { kind: "database", id: segments[0] ?? "" } };
	}
	if (host === "db" && segments.length === 2 && segments[1] === "rows") {
		const limit = limitParam(params, 50);
		if (!limit.ok)
			return fail(`limit must be an integer from 1 to 100 (got "${params.get("limit")}").`);
		return {
			ok: true,
			route: compact({
				kind: "rows" as const,
				id: segments[0] ?? "",
				view: params.get("view") ?? undefined,
				limit: limit.value,
				cursor: params.get("cursor") ?? undefined,
			}),
		};
	}

	return fail(`Unrecognised orbit:// URL: ${href}`);
};
