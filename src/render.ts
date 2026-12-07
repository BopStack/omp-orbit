/** Markdown renderers for the `orbit://` views. Pure: they take plain data, never fetch. */

export interface RenderedComment {
	readonly author: string;
	readonly createdAt: string;
	readonly body: string;
}

export interface RenderedTask {
	readonly identifier: string;
	readonly title: string;
	readonly statusName?: string;
	readonly priority?: string;
	readonly labels: ReadonlyArray<string>;
	readonly assignees: ReadonlyArray<string>;
	readonly parent?: string;
	readonly milestoneId?: string;
	readonly cycleId?: string;
	readonly estimate?: number;
	readonly dueAt?: string;
	readonly createdAt?: string;
	readonly updatedAt?: string;
	readonly url?: string;
	readonly version?: number;
	readonly description?: string;
	/** undefined = comments hidden (`?comments=0`) */
	readonly comments?: ReadonlyArray<RenderedComment>;
}

export interface RenderedDoc {
	readonly id: string;
	readonly title: string;
	readonly kind: string;
	readonly version?: number;
	readonly updatedAt?: string;
	readonly webUrl?: string;
	readonly markdown: string;
}

export interface DocTreeNode {
	readonly id: string;
	readonly title: string;
	readonly kind: string;
	readonly parentId: string | null;
	readonly position: number;
}

export interface RenderedProperty {
	readonly name: string;
	readonly type: string;
	readonly options: string;
}

export interface RenderedView {
	readonly id: string;
	readonly name: string;
	readonly type: string;
}

const bullet = (label: string, value: string | number | undefined): string | undefined =>
	value === undefined || value === "" ? undefined : `- **${label}:** ${value}`;

const bullets = (lines: ReadonlyArray<string | undefined>): string =>
	lines.filter((line) => line !== undefined).join("\n");

const cell = (value: string): string => value.replaceAll("|", "\\|").replaceAll("\n", " ");

const table = (header: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<string>>): string =>
	[
		`| ${header.map(cell).join(" | ")} |`,
		`| ${header.map(() => "---").join(" | ")} |`,
		...rows.map((row) => `| ${row.map(cell).join(" | ")} |`),
	].join("\n");

const nextLine = (nextUrl: string | undefined): string =>
	nextUrl === undefined ? "" : `\n\nNext page: ${nextUrl}`;

export const renderTask = (task: RenderedTask): string => {
	const sections: string[] = [
		`# ${task.identifier}: ${task.title}`,
		"",
		bullets([
			bullet("Status", task.statusName),
			bullet("Priority", task.priority),
			bullet("Labels", task.labels.length === 0 ? undefined : task.labels.join(", ")),
			bullet("Assignees", task.assignees.length === 0 ? undefined : task.assignees.join(", ")),
			bullet("Parent", task.parent),
			bullet("Milestone", task.milestoneId),
			bullet("Cycle", task.cycleId),
			bullet("Estimate", task.estimate),
			bullet("Due", task.dueAt),
			bullet("Created", task.createdAt),
			bullet("Updated", task.updatedAt),
			bullet("URL", task.url),
			bullet("Version", task.version),
		]),
	];
	if (task.description !== undefined && task.description !== "") {
		sections.push("", "## Description", "", task.description);
	}
	if (task.comments !== undefined) {
		sections.push("", "## Comments");
		for (const comment of task.comments) {
			sections.push("", `### ${comment.author} · ${comment.createdAt}`, "", comment.body);
		}
	}
	return `${sections.join("\n")}\n`;
};

export const renderTaskList = (view: {
	readonly rows: ReadonlyArray<{
		readonly identifier: string;
		readonly title: string;
		readonly status: string;
		readonly priority: string;
		readonly updated: string;
	}>;
	readonly nextUrl?: string;
}): string => {
	const body = table(
		["identifier", "title", "status", "priority", "updated"],
		view.rows.map((row) => [row.identifier, row.title, row.status, row.priority, row.updated]),
	);
	return `${body}${nextLine(view.nextUrl)}\n`;
};

export const renderDoc = (doc: RenderedDoc): string => {
	return [
		`# ${doc.title}`,
		"",
		bullets([
			bullet("ID", doc.id),
			bullet("Kind", doc.kind),
			bullet("Version", doc.version),
			bullet("Updated", doc.updatedAt),
			bullet("URL", doc.webUrl),
		]),
		"",
		doc.markdown,
	].join("\n");
};

export const renderDocsTree = (nodes: ReadonlyArray<DocTreeNode>): string => {
	const byPosition = (a: DocTreeNode, b: DocTreeNode): number => a.position - b.position;
	const ids = new Set(nodes.map((node) => node.id));
	const lines: string[] = [];
	const walk = (node: DocTreeNode, depth: number): void => {
		const link = node.kind === "database" ? `orbit://db/${node.id}` : `orbit://doc/${node.id}`;
		lines.push(`${"  ".repeat(depth)}- ${node.title} — ${link}`);
		for (const child of nodes.filter((n) => n.parentId === node.id).sort(byPosition))
			walk(child, depth + 1);
	};
	const roots = nodes
		.filter((node) => node.parentId === null || !ids.has(node.parentId))
		.sort(byPosition);
	for (const root of roots) walk(root, 0);
	return lines.join("\n");
};

export const renderDatabase = (database: {
	readonly id: string;
	readonly title: string;
	readonly rowCount: number;
	readonly properties: ReadonlyArray<RenderedProperty>;
	readonly views: ReadonlyArray<RenderedView>;
}): string => {
	const properties = table(
		["name", "type", "options"],
		database.properties.map((property) => [property.name, property.type, property.options]),
	);
	const views = table(
		["id", "name", "type"],
		database.views.map((view) => [view.id, view.name, view.type]),
	);
	return [
		`# ${database.title}`,
		"",
		bullet("ID", database.id),
		bullet("Rows", database.rowCount),
		"",
		"## Properties",
		"",
		properties,
		"",
		"## Views",
		"",
		views,
		"",
	].join("\n");
};

/** A date range: `start → end` when both are set; a lone start, or `→ end` for a lone end; else empty. */
const dateRange = (start: string, end: string): string => {
	if (start !== "" && end !== "") return `${start} → ${end}`;
	if (start !== "") return start;
	return end === "" ? "" : `→ ${end}`;
};

const cellValue = (value: unknown): string => {
	if (value === null || value === undefined) return "";
	if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
		return String(value);
	if (Array.isArray(value)) return value.map(cellValue).join(", ");
	if (typeof value === "object") {
		const record = value as Record<string, unknown>;
		if ("start" in record || "end" in record) {
			return dateRange(cellValue(record["start"]), cellValue(record["end"]));
		}
		if ("name" in record) return cellValue(record["name"]);
		if ("title" in record) return cellValue(record["title"]);
		return JSON.stringify(value);
	}
	return String(value);
};

export const renderRows = (view: {
	readonly title: string;
	/** Header of the first column: the name of the database's title-type property. */
	readonly titleColumn: string;
	readonly columns: ReadonlyArray<string>;
	readonly rows: ReadonlyArray<{
		readonly title: string;
		readonly values: Readonly<Record<string, unknown>>;
	}>;
	readonly nextUrl?: string;
}): string => {
	const body = table(
		[view.titleColumn, ...view.columns],
		view.rows.map((row) => [
			row.title,
			...view.columns.map((column) => cellValue(row.values[column])),
		]),
	);
	return `# ${view.title}\n\n${body}${nextLine(view.nextUrl)}\n`;
};

export const renderMe = (me: {
	readonly user: { readonly displayName: string; readonly email: string };
	readonly workspace: string;
	readonly tokenName: string;
	readonly scopes: ReadonlyArray<string>;
	readonly approvedProjects: number;
}): string =>
	`${bullets([
		bullet("User", `${me.user.displayName} (${me.user.email})`),
		bullet("Workspace", me.workspace),
		bullet("Token", me.tokenName),
		bullet("Scopes", me.scopes.join(", ")),
		bullet("Approved projects", me.approvedProjects),
	])}\n`;

export const renderProjects = (
	projects: ReadonlyArray<{ readonly key: string; readonly name: string; readonly id: string }>,
): string =>
	table(
		["key", "name", "id"],
		projects.map((project) => [project.key, project.name, project.id]),
	);
