// Only the Bun inspector supplies these events. Console text has no part in the verdict.
export type ReporterEvent = { method: string; params: Record<string, unknown> };
export type BunFile = { path: string; cases: string[][] };
export type CaseStatus = "pass" | "fail" | "timeout" | "skip" | "todo" | "missing" | "unfinished";
export type FileResult = {
	path: string; status: "pass" | "hold" | "fail"; exit: number | null;
	cases: { name: string[]; status: CaseStatus }[]; reasons: string[];
};

type Node = { name: string[]; suite: boolean; started: boolean; end?: CaseStatus };
const key = (name: string[]) => JSON.stringify(name);

/** IDs are scoped to one Bun process. The manifest is a floor. Extra discovered cases also owe a result. */
export function reconcileFile(file: BunFile, events: ReporterEvent[], exit: number | null): FileResult {
	const nodes = new Map<number, Node>();
	const names = new Set<string>();
	const reasons = new Set<string>();
	const cases: FileResult["cases"] = [];
	let failed = false;
	for (const { method, params } of events) {
		if (method === "LifecycleReporter.error") reasons.add("runner_error");
		if (!method.startsWith("TestReporter.")) continue;
		const { id, parentId, name, type, status } = params;
		if (typeof id !== "number" || !Number.isSafeInteger(id)) { reasons.add("invalid_id"); continue; }
		const node = nodes.get(id);
		if (method === "TestReporter.found") {
			const parent = typeof parentId === "number" ? nodes.get(parentId) : undefined;
			if (node || (parentId !== undefined && !parent?.suite) || typeof name !== "string" || !name ||
				(type !== "test" && type !== "describe")) { reasons.add("invalid_discovery"); continue; }
			const path = [...(parent?.name ?? []), name];
			if (path.length > 64) { reasons.add("invalid_discovery"); continue; }
			if (type === "test") {
				if (names.has(key(path))) reasons.add("duplicate_case");
				names.add(key(path));
			}
			nodes.set(id, { name: path, suite: type === "describe", started: false });
		} else if (!node || node.suite || node.end) {
			reasons.add("invalid_sequence");
		} else if (method === "TestReporter.start" && !node.started) {
			node.started = true;
		} else if (method === "TestReporter.end" && (status === "skip" || status === "todo" ||
			node.started && (status === "pass" || status === "fail" || status === "timeout"))) {
			node.end = status;
			if (status === "fail") failed = true;
			if (status !== "pass") reasons.add(status);
		} else reasons.add("invalid_sequence");
	}
	for (const node of nodes.values()) {
		if (node.suite) continue;
		cases.push({ name: node.name, status: node.end ?? "unfinished" });
		if (!node.end) reasons.add("unfinished");
	}
	if (!file.cases.length || new Set(file.cases.map(key)).size !== file.cases.length) reasons.add("invalid_manifest");
	for (const name of file.cases) if (!names.has(key(name))) {
		cases.push({ name, status: "missing" });
		reasons.add("missing");
	}
	if (exit !== 0) reasons.add("unclean_exit");
	return { path: file.path, status: failed ? "fail" : reasons.size ? "hold" : "pass", cases, reasons: [...reasons], exit };
}
