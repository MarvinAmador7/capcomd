import { expect, test } from "bun:test";
import {
  applyWork,
  boardSchema,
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
function setup(tasks: unknown[] = [survey, poster]) {
  let board: Board = new Map(),
    tick = 0;
  const get = (task = one) => board.get(task)!;
  function act(action: string, fields: object, who = "driver", proof?: Receipt) {
    const next = structuredClone(board);
    const id = "act-" + (tick + 1);
    const changed = applyWork(
      next,
      WorkCommand.parse({ action, ...fields }),
      who,
      id,
      tick,
      tick * 200,
      (code, message) => {
        throw new Error(code + " " + message);
      },
      proof,
    );
    board = next;
    for (const key of changed) get(key).cursor = ++tick;
    return id;
  }
  act("plan", { version: 2, tasks });
  const view = (who: string, task = one, detail = true) => project(board, get(task), who, tick * 200, detail);
  const worker = (verb: string, fields: object = {}) => act(verb, { ...request, epoch: 1, ...fields }, "agt-research");
  act("claim", { task: one, leaseMs: 100 }, "agt-research");
  return { act, get, worker, view };
}

test("scoped requests, declines and takeover keep the worker independent", () => {
  const { act, get, worker, view } = setup();
  const need = worker("need", { ask: "Source?", to: "agt-library", alternatives: ["DOI", "scan"] });
  const other = worker("need", { ask: "Private?" });
  act("checkpoint", { task: one, note: "private path", epoch: 1 }, "agt-research");
  const peer = view("agt-library");
  expect(peer.requests).toHaveLength(1);
  expect(peer).not.toHaveProperty("outcomes");
  expect(JSON.stringify(peer)).not.toContain("private");
  expect(() => act("claim", { task: one }, "agt-library")).toThrow("forbidden");
  expect(() => act("respond", { ...request, need: other, text: "oops" }, "agt-library")).toThrow("forbidden");
  const decline = act("respond", { ...request, need, text: "Unavailable", declined: true }, "agt-library");
  expect(() => worker("resolve", { need, offer: decline })).toThrow("conflict");
  const offer = act("respond", { ...request, need, text: "scan", artifact: "archive/page" }, "agt-library");
  expect(() => worker("submit", { artifact: "book" })).toThrow("conflict");
  const draft = worker("submit", { outcome: "copy", artifact: "text" });
  act("accept", { task: one, outcome: "copy", revision: 1, submission: draft, reason: "reviewed" });
  act("claim", { task: one }, "agt-next");
  expect(() => worker("resolve", { need, offer })).toThrow("lease_lost");
  expect(view("agt-next")).toMatchObject({ checkpoint: { note: "private path" }, epoch: 2 });
  act("resolve", { ...request, need, offer, epoch: 2 }, "agt-next");
  expect(visible(get(), "agt-library")).toBe(false);
  act("withdraw", { ...request, need: other, reason: "Optional" });
  const sub = act("submit", { ...request, epoch: 2, artifact: "book" }, "agt-next");
  expect(get().outcomes[0]?.candidate?.resolutions[0]?.offer).toBe(offer);
  act("reject", { ...request, submission: sub, reason: "Missing page" });
  expect(() => act("accept", { ...request, submission: sub, reason: "replay" })).toThrow("conflict");
  expect(view("agt-next")).toMatchObject({ next: ["submit"] });
});

test("dynamic cycles and stale routing are rejected without dropping the old contract", () => {
  const { act, worker, get } = setup([
    { ...survey, workers: ["agt-next", "agt-research"] },
    { ...poster, workers: ["agt-research"] },
  ]);
  expect(() => worker("need", { ask: "Link?", source: "wrk-print.caption" })).toThrow("cycle");
  const need = worker("need", { ask: "Date?" });
  const offer = act("respond", { ...request, need, text: "Feb" });
  act("route", { ...request, need, to: "agt-library" });
  act("route", { ...request, need, to: "driver" });
  expect(() => worker("resolve", { need, offer })).toThrow("conflict");
  act("revise", { ...request, reason: "New edition", replacement: spec });
  expect(() => act("respond", { ...request, need, text: "May" })).toThrow("revision");
  expect(get().outcomes[1]?.revision).toBe(1);
  expect(get(two).outcomes[0]?.revision).toBe(2);
});

test("a worker cannot import an unrelated private artifact using its address", () => {
  const { worker } = setup([survey, { ...poster, outcomes: [spec] }]);
  expect(() => worker("need", { ask: "Reveal it", source: "wrk-print.source" })).toThrow("forbidden");
});

test("receipt substitution, stale snapshots and claims without case coverage fail closed", () => {
  const verify = { ref: "review", check: "contract", target: "main", cases: true };
  const { act, worker } = setup([{ ...survey, outcomes: [{ ...spec, verify }] }]);
  const commit = "a".repeat(40);
  const submission = worker("submit", { artifact: "result", commit });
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
    expect(() => act("accept", decision, "driver", { ...proof, ...alter })).toThrow("conflict");
  expect(() => WorkCommand.parse({ action: "accept", ...decision, proof })).toThrow();
  act("accept", decision, "driver", proof);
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

test("drafts include exact whole-task and named dependencies once, without exposing partial sets", () => {
  const { act, worker, view } = setup([survey, { ...poster, after: [one] }]);
  const outcome = (detail: boolean) => {
    const task = view("agt-next", two, detail);
    if (!("outcomes" in task)) throw new Error("missing member view");
    return task.outcomes[0]!;
  };
  const source = worker("submit", { artifact: "publication" });
  act("accept", { ...request, submission: source, reason: "reviewed" });
  expect(outcome(false).submit).toMatchObject({ required: ["outcome", "revision", "artifact", "inputs"], data: null });
  const copy = worker("submit", { outcome: "copy", artifact: "text" });
  act("accept", { ...request, outcome: "copy", submission: copy, reason: "read" });
  const draft = outcome(false).submit!;
  expect(draft.data).toEqual({ outcome: "caption", revision: 1, inputs: [source, copy] });
  expect(outcome(true).submit).toEqual(draft);
  act("claim", { task: two }, "agt-next");
  const args = { task: two, epoch: 1, ...draft.data, artifact: "poster" };
  for (const inputs of [undefined, [source], [source, source], [source, copy, "extra"]])
    expect(() => act("submit", { ...args, inputs }, "agt-next")).toThrow("submit.data.inputs");
  const submission = act("submit", args, "agt-next");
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
  act("reject", { task: two, outcome: "caption", revision: 1, submission, reason: "repair" });
  expect(outcome(true).submit).toEqual(draft);
  act("revise", { ...request, replacement: spec, reason: "source changed" });
  expect(outcome(false).submit?.data).toBeNull();
  expect(() => act("submit", args, "agt-next")).toThrow("revision");
});

test("dynamic sources follow resolution and withdrawal and an offer ID never substitutes for an input", () => {
  const { act, worker, view } = setup();
  const sample = worker("submit", { outcome: "copy", artifact: "draft" });
  act("accept", { ...request, outcome: "copy", submission: sample, reason: "OK" });
  const need = worker("need", { source: one + ".copy", ask: "Use this version?" });
  const offer = act("respond", { ...request, need, text: "yes" });
  const current = () => {
    const task = view("agt-research");
    if (!("outcomes" in task)) throw new Error("missing member view");
    return task.outcomes[0]!.submit;
  };
  expect(current()?.data).toBeNull();
  worker("resolve", { need, offer });
  expect(current()?.data).toEqual({ outcome: "source", revision: 1, inputs: [sample] });
  expect(() => worker("submit", { inputs: [offer], artifact: "draft" })).toThrow("conflict");
  const other = worker("need", { ask: "Archive?", source: one + ".copy" });
  act("withdraw", { ...request, need: other, reason: "optional" });
  expect(current()?.data).toEqual({ outcome: "source", revision: 1, inputs: [sample] });
});

test("withdrawing the only dynamic link removes its conditional requirement", () => {
  const { act, worker, view } = setup();
  const need = worker("need", { source: one + ".copy", ask: "Can we wait?" });
  act("withdraw", { ...request, need, reason: "optional" });
  const task = view("agt-research");
  if (!("outcomes" in task)) throw new Error("missing member view");
  expect(task.outcomes[0]!.submit).toEqual({
    required: ["outcome", "revision", "artifact"],
    data: { outcome: "source", revision: 1 },
  });
});
