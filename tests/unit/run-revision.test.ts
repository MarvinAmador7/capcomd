import { expect, test } from "bun:test";
import { notingChanges, perRevision, runChanged, runRevision } from "../../src/actors/revision";

const id = (n: string) => `run-rev-${n}-${crypto.randomUUID()}`;
const scope = (runId: string) => ({ key: [runId] });

test("a run is read again only after something of it was written", async () => {
  const run = id("a"), other = id("b"), rows = perRevision<number>();
  let title = 1, reads = 0;
  const actions = notingChanges({
    async getScope(_c: any) { return title; },
    async setTitle(_c: any, t: number) { title = t; },
    async somethingNew(_c: any) { title++; },
    async breaks(_c: any) { title++; throw new Error("half way"); },
  });
  const row = (key = "k") => rows(run, key, async () => { reads++; return { value: await actions.getScope(scope(run)), keep: true }; });
  expect([await row(), await row(), await row()]).toEqual([1, 1, 1]);
  // The first read finds the run in this process; from then on its answer is kept.
  expect(reads).toBe(2);
  await actions.setTitle(scope(run), 5);
  expect([await row(), await row()]).toEqual([5, 5]);
  expect(reads).toBe(3);
  await actions.setTitle(scope(other), 9);
  await row();
  expect(reads).toBe(3);
  title = 5;
  await actions.somethingNew(scope(run));
  expect(await row()).toBe(6);
  await actions.breaks(scope(run)).catch(() => {});
  expect(await row()).toBe(7);
  // Its row of the runs index changed.
  await row("k2");
  expect(reads).toBe(6);
});

test("a change during a read is not lost, and a failed read is not kept", async () => {
  const run = id("c"), rows = perRevision<string>();
  runChanged(run);
  expect(await rows(run, "k", async () => { runChanged(run); return { value: "old", keep: true }; })).toBe("old");
  expect(await rows(run, "k", async () => ({ value: "unknown", keep: false }))).toBe("unknown");
  expect(await rows(run, "k", async () => ({ value: "new", keep: true }))).toBe("new");
  expect(await rows(run, "k", async () => ({ value: "not read", keep: true }))).toBe("new");
});

test("a run whose scope never ran here is always read", async () => {
  const run = id("d"), rows = perRevision<number>();
  let n = 0;
  const read = () => rows(run, "k", async () => ({ value: ++n, keep: true }));
  expect([await read(), await read()]).toEqual([1, 2]);
  expect(runRevision(run)).toBeNull();
});
