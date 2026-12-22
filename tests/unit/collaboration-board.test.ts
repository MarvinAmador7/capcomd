import { expect, test } from "bun:test";
import {
  applyWork,
  boardSchema,
  dependencies,
  project,
  visible,
  WorkCommand,
  type Board,
  type Receipt,
} from "../../src/primitives/collaboration";

const one = "wrk-study",
  two = "wrk-print";
const request = { task: one, outcome: "source", revision: 1 };
const spec = { id: "source", expect: "Cite the original survey" };
const survey = {
  task: one,
  title: "Research",
  workers: ["agt-research", "agt-next"],
  peers: ["agt-library"],
  outcomes: [spec, { id: "copy", expect: "Draft" }],
};
const poster = {
  task: two,
  title: "Art",
  workers: ["agt-next"],
  outcomes: [{ id: "caption", expect: "Credit", requires: ["wrk-study.source"] }],
};
async function setup(tasks: unknown[] = [survey, poster]) {
  let board: Board = new Map(),
    tick = 0;
  const get = (task = one) => board.get(task)!;
  async function act(action: string, fields: object, who = "driver", proof?: Receipt) {
    const next = structuredClone(board);
    const id = "act-" + (tick + 1);
    const pending = new Set(next.values());
    const changed = await applyWork(
      next,
      WorkCommand.parse({ action, ...fields }),
      who,
      id,
      tick,
      tick * 200,
      (code, message) => {
        throw new Error(code + " " + message);
      },
      {
        async load() {}, // In memory, all contracts are already loaded.
        async consumers(ids) {
          const matches = [...pending].filter(w => [...dependencies(w)].some(key => ids.has(key)));
          for (const w of matches) pending.delete(w);
          return matches;
        },
      },
      proof,
    );
    board = next;
    for (const key of changed) get(key).cursor = ++tick;
    return id;
  }
  await act("plan", { version: 2, tasks });
  const view = (who: string, task = one, detail = true) => project(board, get(task), who, tick * 200, detail);
  const worker = (verb: string, fields: object = {}) => act(verb, { ...request, epoch: 1, ...fields }, "agt-research");
  await act("claim", { task: one, leaseMs: 100 }, "agt-research");
  return { act, get, worker, view };
}

test("scoped requests, declines and takeover keep the worker independent", async () => {
  const { act, get, worker, view } = await setup();
  const need = await worker("need", { ask: "Source?", to: "agt-library", alternatives: ["DOI", "scan"] });
  const other = await worker("need", { ask: "Private?" });
  await act("checkpoint", { task: one, note: "private path", epoch: 1 }, "agt-research");
  const peer = view("agt-library");
  expect(peer.requests).toHaveLength(1);
  expect(peer).not.toHaveProperty("outcomes");
  expect(JSON.stringify(peer)).not.toContain("private");
  await expect(act("claim", { task: one }, "agt-library")).rejects.toThrow("forbidden");
  await expect(act("respond", { ...request, need: other, text: "oops" }, "agt-library")).rejects.toThrow("forbidden");
  const decline = await act("respond", { ...request, need, text: "Unavailable", declined: true }, "agt-library");
  await expect(worker("resolve", { need, offer: decline })).rejects.toThrow("conflict");
  const offer = await act("respond", { ...request, need, text: "scan", artifact: "archive/page" }, "agt-library");
  await expect(worker("submit", { artifact: "book" })).rejects.toThrow("conflict");
  const draft = await worker("submit", { outcome: "copy", artifact: "text" });
  await act("accept", { task: one, outcome: "copy", revision: 1, submission: draft, reason: "reviewed" });
  await act("claim", { task: one }, "agt-next");
  await expect(worker("resolve", { need, offer })).rejects.toThrow("lease_lost");
  expect(view("agt-next")).toMatchObject({ checkpoint: { note: "private path" }, epoch: 2 });
  await act("resolve", { ...request, need, offer, epoch: 2 }, "agt-next");
  expect(visible(get(), "agt-library")).toBe(false);
  await act("withdraw", { ...request, need: other, reason: "Optional" });
  const sub = await act("submit", { ...request, epoch: 2, artifact: "book" }, "agt-next");
  expect(get().outcomes[0]?.candidate?.resolutions[0]?.offer).toBe(offer);
  await act("reject", { ...request, submission: sub, reason: "Missing page" });
  await expect(act("accept", { ...request, submission: sub, reason: "replay" })).rejects.toThrow("conflict");
  expect(view("agt-next")).toMatchObject({ next: ["submit"] });
});

test("dynamic cycles and stale routing are rejected without dropping the old contract", async () => {
  const { act, worker, get } = await setup([
    { ...survey, workers: ["agt-next", "agt-research"] },
    { ...poster, workers: ["agt-research"] },
  ]);
  await expect(worker("need", { ask: "Link?", source: "wrk-print.caption" })).rejects.toThrow("cycle");
  const need = await worker("need", { ask: "Date?" });
  const offer = await act("respond", { ...request, need, text: "Feb" });
  await act("route", { ...request, need, to: "agt-library" });
  await act("route", { ...request, need, to: "driver" });
  await expect(worker("resolve", { need, offer })).rejects.toThrow("conflict");
  await act("revise", { ...request, reason: "New edition", replacement: spec });
  await expect(act("respond", { ...request, need, text: "May" })).rejects.toThrow("revision");
  expect(get().outcomes[1]?.revision).toBe(1);
  expect(get(two).outcomes[0]?.revision).toBe(2);
});

test("a worker cannot import an unrelated private artifact using its address", async () => {
  const { worker } = await setup([survey, { ...poster, outcomes: [spec] }]);
  await expect(worker("need", { ask: "Reveal it", source: "wrk-print.source" })).rejects.toThrow("forbidden");
});

test("receipt substitution, stale snapshots and claims without case coverage fail closed", async () => {
  const verify = { ref: "review", check: "contract", target: "main", cases: true };
  const { act, worker } = await setup([{ ...survey, outcomes: [{ ...spec, verify }] }]);
  const commit = "a".repeat(40);
  const submission = await worker("submit", { artifact: "result", commit });
  const proof = {
    ...verify,
    id: "vfy-ok",
    commit,
    tree: "b",
    targetSha: "c",
    evidence: "ev",
    coverage: "complete",
    started: 2,
    observed: 3,
  };
  const decision = { ...request, submission, vfy: proof.id };
  for (const alter of [
    { commit: "d" },
    { target: "other" },
    { check: "lint" },
    { id: "vfy-bad" },
    { coverage: "unknown" },
    { observed: 2 },
    { started: 0 },
    { ref: "other" },
  ])
    await expect(act("accept", decision, "driver", { ...proof, ...alter })).rejects.toThrow("conflict");
  expect(() => WorkCommand.parse({ action: "accept", ...decision, proof })).toThrow();
  await act("accept", decision, "driver", proof);
});

test("submit schema explains conditional fields without suggesting an empty dependency list", () => {
  const discovery = boardSchema("submit");
  const schema = discovery.commands[0]!;
  expect(schema.required).toContain("action");
  expect(discovery.dataSchema?.required).toEqual(["outcome", "revision", "artifact"]);
  expect(discovery.outsideData?.map((x) => x.field)).toEqual(["action", "task", "epoch"]);
  for (const key of ["action", "task", "epoch"]) expect(discovery.dataSchema?.properties).not.toHaveProperty(key);
  expect(discovery.dataSchema?.properties.inputs).toEqual(schema.properties?.inputs);
  expect(boardSchema("plan").dataSchema?.properties.tasks).toEqual(boardSchema("plan").commands[0]?.properties?.tasks);
  expect(schema.properties?.inputs).toMatchObject({ description: expect.stringContaining("submit.data.inputs") });
  expect(schema.properties?.inputs).not.toHaveProperty("default");
  expect(schema.properties?.commit).toMatchObject({ description: expect.stringContaining("verified") });
  const args = { action: "submit", ...request, epoch: 1, artifact: "article" };
  expect(WorkCommand.parse(args)).toEqual(WorkCommand.parse({ ...args, inputs: [] }));
});

test("drafts include exact whole-task and named dependencies once, without exposing partial sets", async () => {
  const { act, worker, view } = await setup([survey, { ...poster, after: [one] }]);
  const outcome = (detail: boolean) => {
    const task = view("agt-next", two, detail);
    if (!("outcomes" in task)) throw new Error("missing member view");
    return task.outcomes[0]!;
  };
  const source = await worker("submit", { artifact: "publication" });
  await act("accept", { ...request, submission: source, reason: "reviewed" });
  expect(outcome(false).submit).toMatchObject({ required: ["outcome", "revision", "artifact", "inputs"], data: null });
  const copy = await worker("submit", { outcome: "copy", artifact: "text" });
  await act("accept", { ...request, outcome: "copy", submission: copy, reason: "read" });
  const draft = outcome(false).submit!;
  expect(draft.data).toEqual({ outcome: "caption", revision: 1, inputs: [source, copy] });
  expect(outcome(true).submit).toEqual(draft);
  await act("claim", { task: two }, "agt-next");
  const args = { task: two, epoch: 1, ...draft.data, artifact: "poster" };
  for (const inputs of [undefined, [source], [source, source], [source, copy, "extra"]])
    await expect(act("submit", { ...args, inputs }, "agt-next")).rejects.toThrow("submit.data.inputs");
  const submission = await act("submit", args, "agt-next");
  expect(outcome(true).submit).toBeUndefined();
  expect(outcome(false).accept).toBeUndefined();
  expect(view("driver", two)).toMatchObject({
    outcomes: [
      {
        accept: {
          required: ["outcome", "revision", "submission", "reason"],
          data: { outcome: "caption", revision: 1, submission },
        },
      },
    ],
  });
  await act("reject", { task: two, outcome: "caption", revision: 1, submission, reason: "repair" });
  expect(outcome(true).submit).toEqual(draft);
  await act("revise", { ...request, replacement: spec, reason: "source changed" });
  expect(outcome(false).submit?.data).toBeNull();
  await expect(act("submit", args, "agt-next")).rejects.toThrow("revision");
});

test("dynamic sources follow resolution and withdrawal and an offer ID never substitutes for an input", async () => {
  const { act, worker, view } = await setup();
  const sample = await worker("submit", { outcome: "copy", artifact: "draft" });
  await act("accept", { ...request, outcome: "copy", submission: sample, reason: "OK" });
  const need = await worker("need", { source: one + ".copy", ask: "Use this version?" });
  const offer = await act("respond", { ...request, need, text: "yes" });
  const current = () => {
    const task = view("agt-research");
    if (!("outcomes" in task)) throw new Error("missing member view");
    return task.outcomes[0]!.submit;
  };
  expect(current()?.data).toBeNull();
  await worker("resolve", { need, offer });
  expect(current()?.data).toEqual({ outcome: "source", revision: 1, inputs: [sample] });
  await expect(worker("submit", { inputs: [offer], artifact: "draft" })).rejects.toThrow("conflict");
  const other = await worker("need", { ask: "Archive?", source: one + ".copy" });
  await act("withdraw", { ...request, need: other, reason: "optional" });
  expect(current()?.data).toEqual({ outcome: "source", revision: 1, inputs: [sample] });
});

test("withdrawing the only dynamic link removes its conditional requirement", async () => {
  const { act, worker, view } = await setup();
  const need = await worker("need", { source: one + ".copy", ask: "Can we wait?" });
  await act("withdraw", { ...request, need, reason: "optional" });
  const task = view("agt-research");
  if (!("outcomes" in task)) throw new Error("missing member view");
  expect(task.outcomes[0]!.submit).toEqual({
    required: ["outcome", "revision", "artifact"],
    data: { outcome: "source", revision: 1 },
  });
});

test("a repair request binds one response, preserves accepted work and fences earlier proof", async () => {
  const verify = { ref: "feature", target: "main", check: "unit" };
  const { act, get, worker, view } = await setup([{ ...survey, outcomes: [spec, { id: "copy", expect: "Draft", verify }] }]);
  const independent = await worker("submit", { artifact: "source" });
  await act("accept", { ...request, submission: independent, reason: "Read it" });
  const sibling = structuredClone(get().outcomes[0]);
  const scope = { ...request, outcome: "copy" };
  const commit = "d".repeat(40), data = { outcome: "copy", artifact: "draft", commit };
  await expect(worker("submit", { ...data, evidenceRef: "unrequested" })).rejects.toThrow("No evidence requested");
  const submission = await worker("submit", data);
  const evidenceRequest = "Reference the new regression test", evidenceRef = "tests/copy.test.ts";
  await act("reject", { ...scope, submission, evidenceRequest, reason: "Empty input" });
  const since = get().cursor;
  const detail = view("agt-research");
  if (!("outcomes" in detail)) throw new Error("Missing worker detail");
  const draft = detail.outcomes[1]!;
  expect(draft.rejection?.evidenceRequest).toBe(evidenceRequest);
  expect(draft.submit?.required).toEqual(["outcome", "revision", "artifact", "commit", "repairOf", "evidenceRef"]);
  expect(draft.submit?.data?.repairOf).toBe(submission);
  expect(JSON.stringify(view("agt-research", one, false))).not.toContain(evidenceRequest);
  await expect(worker("submit", data)).rejects.toThrow("evidenceRef");
  await expect(worker("submit", { ...data, evidenceRef: "  " })).rejects.toThrow();
  await expect(worker("submit", { ...data, repairOf: "act-old", evidenceRef })).rejects.toThrow("conflict");
  const replacement = await worker("submit", { ...data, repairOf: submission, evidenceRef });
  expect(get().outcomes[1]!.candidate?.repair).toEqual({ submission, request: evidenceRequest, evidenceRef });
  expect(get().outcomes[1]!.rejection).toBeUndefined();
  const proof = { ...verify, id: "vfy-test", commit, tree: "tree", targetSha: "base", evidence: "sealed",
    coverage: "complete", observed: get().cursor, started: since - 1 };
  const accept = { ...scope, submission: replacement, vfy: proof.id };
  await expect(act("accept", accept, "driver", proof)).rejects.toThrow("conflict");
  await act("accept", accept, "driver", { ...proof, started: since + 1 });
  expect(get().outcomes[0]).toEqual(sibling);
  expect(get().status).toBe("done");
});
