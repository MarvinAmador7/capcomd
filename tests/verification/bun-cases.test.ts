import { expect, test } from "bun:test";
import { reconcileFile, type ReporterEvent } from "../../src/verification/bun-cases";

const found = (id: number, name: string, parentId?: number, type = "test"): ReporterEvent =>
	({ method: "TestReporter.found", params: { id, name, type, parentId } });
const start = (id: number): ReporterEvent => ({ method: "TestReporter.start", params: { id } });
const end = (id: number, status = "pass"): ReporterEvent => ({ method: "TestReporter.end", params: { id, status } });
const ran = (id: number, name: string, parentId?: number) => [found(id, name, parentId), start(id), end(id)];
const check = (events: ReporterEvent[], exit: number | null = 0, cases = [["a"]]) =>
	reconcileFile({ path: "tests/g3.test.ts", cases }, events, exit);

test("a leaf under different suites has two identities, including an addition to the manifest", () => {
	const r = check([found(1, "outer", undefined, "describe"), found(2, "inner", 1, "describe"),
		...ran(3, "a", 2), ...ran(4, "a", 1)], 0, [["outer", "inner", "a"]]);
	expect(r.status).toBe("pass");
	expect(r.cases).toEqual([{ name: ["outer", "inner", "a"], status: "pass" }, { name: ["outer", "a"], status: "pass" }]);
});

for (const [reason, events] of [
	["missing", [...ran(1, "different")]],
	["missing", [{ method: "Console.messageAdded", params: { message: " 3 pass\n 0 fail\nRan 3 tests across 1 file." } }]],
	["skip", [found(1, "a"), end(1, "skip")]],
	["todo", [found(1, "a"), end(1, "todo")]],
	["timeout", [found(1, "a"), start(1), end(1, "timeout")]],
	["invalid_sequence", [found(1, "a"), end(1)]],
	["invalid_sequence", [...ran(1, "a"), end(1)]],
	["invalid_discovery", ran(1, "a", 99)],
	["duplicate_case", [...ran(1, "a"), ...ran(2, "a")]],
	["unfinished", [found(1, "a"), start(1)]],
	["unfinished", [...ran(1, "a"), found(2, "added")]],
] satisfies [string, ReporterEvent[]][]) {
	test(`hold on ${reason} with ${events.length} events even on exit zero`, () => {
		const result = check(events);
		expect(result.status).toBe("hold");
		expect(result.reasons).toContain(reason);
	});
}

test("the process must finish cleanly after its cases", () => {
	for (const exit of [1, null]) expect(check(ran(1, "a"), exit).status).toBe("hold");
});

test("a failure survives an unfinished sibling, a missing case and even a contradictory exit", () => {
	for (const exit of [1, null, 0]) {
		const r = check([found(1, "a"), start(1), end(1, "fail"), found(2, "b"), start(2)], exit, [["a"], ["b"], ["c"]]);
		expect(r.status).toBe("fail");
		expect(r.cases.map(c => c.status)).toEqual(["fail", "unfinished", "missing"]);
	}
});
