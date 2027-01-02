// What an app keeps in lists: the same file runs here and beside a shared app.
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { lists, MOST } from "../../src/artifacts/lists.js";

function fresh(size = () => 0) {
	const d = new Database(":memory:");
	const l = lists({ sql: (q, ...w) => d.query(q).all(...w) as any[], size, together: (fn) => (d.inTransaction ? fn() : d.transaction(fn)()) });
	return { l, ids: (o?: object, list = "deals") => (l.do("all", "Ana", [list, o]) as any[]).map((r) => r.id) };
}
function deals() {
	const f = fresh();
	f.l.do("add", "Ana", ["deals", [{ id: "a", name: "Orbit rollout", amount: 30, won: false, tags: ["north"] }, { id: "b", name: "Acme", amount: 9, won: true }, { id: "c", name: "ORBIT renewal", amount: 100 }]]);
	return f;
}

test("rows are added, read, changed and removed, with who did it", () => {
	const { l } = fresh(), r = l.do("add", "Ana", ["calls", { deal: "Orbit", by: "somebody else", at: "never" }]) as any;
	expect(r).toMatchObject({ deal: "Orbit", by: "Ana" });
	expect(Date.parse(r.at)).toBeGreaterThan(0);
	expect(l.do("set", "Marv", ["calls", r.id, { done: true }])).toMatchObject({ deal: "Orbit", done: true, by: "Ana", editedBy: "Marv" });
	expect(l.do("set", "Marv", ["calls", r.id, { deal: null }])).not.toHaveProperty("deal");
	expect(l.do("set", "Ana", ["calls", "new", { deal: "Acme" }])).toMatchObject({ id: "new", by: "Ana" });
	expect(l.names()).toEqual([{ list: "calls", rows: 2 }]);
	expect([l.do("remove", "Ana", ["calls", r.id]), l.do("remove", "Ana", ["calls", r.id]), l.do("get", "Ana", ["calls", r.id])]).toEqual([true, false, null]);
	l.clear();
	expect(l.total()).toBe(0);
});

test("they sort, filter, search and come in pages", () => {
	const { l, ids } = deals();
	expect(ids()).toEqual(["a", "b", "c"]);
	expect(ids({ sort: "-amount" })).toEqual(["c", "a", "b"]); // as numbers, not as text
	expect(ids({ sort: "amount", limit: 1, skip: 1 })).toEqual(["a"]);
	expect(ids({ where: { won: true } })).toEqual(["b"]);
	expect(ids({ where: { won: { not: true } } })).toEqual(["a", "c"]); // also one that doesn't say
	expect(ids({ where: { won: null } })).toEqual(["c"]);
	expect(ids({ where: { amount: { gte: 9, lt: 100 } } })).toEqual(["a", "b"]);
	expect(ids({ where: { id: { in: ["a", "c"] } } })).toEqual(["a", "c"]);
	expect(ids({ where: { id: { in: [] } } })).toEqual([]);
	expect(ids({ search: "orbit" })).toEqual(["a", "c"]);
	expect(ids({ search: "NORTH" })).toEqual(["a"]);
	expect(ids({ search: "amount" })).toEqual([]); // what a field is called isn't what it says
	expect(ids({ search: "%" })).toEqual([]);
	expect(l.do("count", "", ["deals", { where: { amount: { gt: 10 } } }])).toBe(2);
});

test("nothing it is given becomes part of a question to the database", () => {
	const { l, ids } = deals(), bad = "x') OR 1=1 --";
	for (const o of [{ where: { [bad]: 1 } }, { sort: bad }, { sort: `-${bad}` }, { where: { amount: { [bad]: 1 } } }, { where: { amount: { in: [{}] } } }]) expect(() => ids(o)).toThrow();
	expect(ids({ where: { name: bad } })).toEqual([]);
	expect(ids({ limit: bad, skip: bad })).toEqual(["a"]);
	expect(() => l.do("constructor", "", ["deals"])).toThrow("a list has");
	expect(() => ids({}, "a b")).toThrow("a list is named");
	expect(() => l.do("add", "", ["deals", { [bad]: 1 }])).toThrow("name of a field");
});

test("several are added together or not at all, and there is an end to it", () => {
	const { l, ids } = deals();
	expect(() => l.do("add", "", ["deals", [{ id: "d" }, { id: "a" }]])).toThrow('already has a row "a"');
	expect(ids()).toEqual(["a", "b", "c"]);
	expect(() => l.do("add", "", ["deals", { text: "x".repeat(MOST.row) }])).toThrow("at most");
	expect(() => fresh(() => MOST.bytes + 1).l.do("add", "", ["deals", {}])).toThrow("50 MB");
});

test("who did what is kept apart from the rows, and only the last of it", () => {
	const { l } = fresh();
	for (let i = 0; i < 5003; i++) l.did({ by: "Ana", action: "tick", input: { i } });
	l.did({ by: "Marv", action: "won", input: { text: "x".repeat(9000) }, error: "Zoho said no" });
	expect(l.acts(1)[0]).toMatchObject({ by: "Marv", action: "won", error: "Zoho said no" });
	expect(l.acts(10_000)).toHaveLength(5000);
	expect(l.total()).toBe(0);
});
