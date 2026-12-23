import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { BOARD_SQL, boardTx } from "../../src/actors/board-work";
import { WorkCommand } from "../../src/primitives/collaboration";

function fixture() {
  const db = new Database(":memory:");
  db.run("CREATE TABLE scope_events (seq INTEGER PRIMARY KEY, type TEXT, idem_key TEXT UNIQUE)");
  db.run("CREATE TABLE scope_meta (k TEXT PRIMARY KEY, v TEXT)");
  for (const sql of BOARD_SQL) db.run(sql);
  const tx = { execute: async (sql: string, ...args: any[]) => db.query(sql).all(...args) } as Parameters<typeof boardTx>[0];
  const notices: string[] = [];
  async function act(who: string, action: string, fields: object, key?: string): Promise<any> {
    const cmd = WorkCommand.parse({ action, ...fields });
    db.run("BEGIN");
    try {
      const result = await boardTx(tx, { cmd, who, key }, (code, msg) => { throw new Error(code + " " + msg); },
        async (_, type, _agent, _data, key) => { db.run("INSERT INTO scope_events VALUES (NULL,?,?)", [type, key]); },
        false, async to => { notices.push(to); });
      db.run("COMMIT");
      return result;
    } catch (error) {
      db.run("ROLLBACK");
      throw error;
    }
  }
  const plan = (who: string, task: string, fields = {}, worker = who) => act(who, "plan", {
    version: 2, tasks: [{ task, title: who + "-private", workers: [worker],
      outcomes: [{ id: "time", expect: "private", ...fields }, { id: "other", expect: "Unrelated" }] }],
  });
  const show = async (who: string, task: string) => (await act(who, "show", { task })).task;
  const queue = async (who: string) => (await act(who, "work", { next: "decision", brief: true })).tasks;
  const proposal = async (who: string, task: string, outcome = "time") => {
    const { epoch } = await act(who, "claim", { task });
    return (await act(who, "submit", { task, outcome, revision: 1, epoch, artifact: "private-brief" })).submission;
  };
  return { db, act, plan, show, queue, proposal, notices };
}
const root = "agt-planner", lead = "agt-ops", task = "wrk-contract";
const ref = { outcome: "time", revision: 1 };
const decision = { output: task + ".time", revision: 1 };
const pin = { ...ref, ask: "Local clock?", decision };
const answer = { task, ...ref, reason: "private-reason", ruling: "UTC event time" };

test("twenty separate owners see one ruling, no private tasks, and retain the final local decision", async () => {
  const { db, act, plan, show, queue, proposal, notices } = fixture();
  try {
    const leads = Array.from({length: 20}, (_, i) => "agt-lead" + i);
    await plan(root, task, { publishTo: leads }, "agt-author");
    const submission = await proposal("agt-author", task);
    for (const [i, who] of leads.entries()) {
      const local = "wrk-job" + i;
      await plan(who, local);
      if (i < 19) await act(who, "need", { task: local, ...pin });
      expect(await queue(who)).toEqual([]);
    }
    expect(await queue(root)).toHaveLength(1);
    expect(notices).toEqual([root]);
    const accept = () => act(root, "accept", { ...answer, submission }, "publish");
    await expect(act(root, "accept", { ...answer, ruling: undefined, submission })).rejects.toThrow("ruling");
    const receipt = await accept();
    expect(await accept()).toEqual(receipt);
    await act(leads[19]!, "need", { task: "wrk-job19", ...pin });
    for (const [i, who] of leads.entries()) {
      const local = "wrk-job" + i;
      expect(await queue(who)).toMatchObject([{taskId: local, decisions: { count: 1, items: [{ actions: ["resolve"], offer: receipt.id }] }}]);
      const view = await show(who, local);
      expect(JSON.stringify(view)).not.toMatch(/private-brief|private-reason|agt-author/);
      const need = view.outcomes[0].needs[0];
      expect(need.offers).toEqual([{id: receipt.id, by: root, text: answer.ruling, declined: false}]);
      expect(view.outcomes[0].state).toBe("waiting");
      expect(view.outcomes[1].state).toBe("ready");
      await expect(show(who, task)).rejects.toThrow("not_found");
      await expect(show(root, local)).rejects.toThrow("not_found");
      await act(who, "resolve", { task: local, ...ref, need: need.id, offer: receipt.id });
      expect(await queue(who)).toEqual([]);
      expect((await show(who, local)).outcomes[0].state).toBe("ready");
    }
  } finally { db.close(); }
});

test("shared decisions cannot be guessed, impersonated or silently replaced", async () => {
  const { db, act, plan, show, proposal, queue } = fixture();
  try {
    const local = "wrk-job";
    await plan(root, task, { publishTo: [lead] });
    await plan(lead, local, {}, "agt-worker");
    await plan("agt-other", "wrk-secret");
    const fields = { task: local, ...pin };
    await expect(act("agt-other", "need", { ...fields, task:"wrk-secret" })).rejects.toThrow("Unknown or unauthorized");
    await expect(act(lead, "need", { ...fields, decision: { ...decision, revision: 2 } })).rejects.toThrow("Unknown or unauthorized");
    await act("agt-worker", "claim", { task:local });
    await expect(act("agt-worker", "need", fields)).rejects.toThrow("forbidden");
    const { need } = await act(lead, "need", fields);
    await expect(act(lead, "need", fields)).rejects.toThrow("already");
    await expect(act(lead, "respond", { task:local, ...ref, need, text:"forged" })).rejects.toThrow("shared");
    await expect(act(lead, "route", { task:local, ...ref, need, to:lead })).rejects.toThrow("shared");
    const submission = await proposal(root, task);
    const ruling = await act(root, "accept", { ...answer, submission });
    expect(await queue("agt-worker")).toHaveLength(1);
    await act(root, "revise", { task, ...ref, reason:"new", replacement:{id:"time",expect:"different"} });
    await expect(act(lead, "resolve", { task:local, ...ref, need, offer:ruling.id })).rejects.toThrow("revision");
    const changed = await show(lead, local);
    expect(changed.outcomes[0]).toMatchObject({revision:2, state:"waiting",needs:[{offers:[]}]});
    expect(changed.outcomes[1].revision).toBe(1);
    expect((await queue(lead))[0].next).toContain("respond");
  } finally { db.close(); }
});

test("revising a ruling invalidates resolved consumers and downstream work, preserving independent approvals", async () => {
  const { db, act, plan, proposal, show } = fixture();
  try {
    const local = "wrk-ops", child = "wrk-child";
    await plan(root, task, { publishTo: [lead] });
    await plan(lead, local);
    await plan(lead, child, { requires: [local + ".time"] });
    const { need } = await act(lead, "need", { task: local, ...pin });
    const { id } = await act(root, "accept", { ...answer, submission: await proposal(root, task) });
    await act(lead, "resolve", { task: local, ...ref, need, offer: id });
    for (const work of [local, child]) {
      await act(lead, "claim", { task: work });
      for (const outcome of ["time", "other"]) {
        const current = (await show(lead, work)).outcomes.find((o: any) => o.id === outcome);
        const { submission } = await act(lead, "submit", { task: work, ...current.submit.data, epoch: 1, artifact: "local" });
        await act(lead, "accept", {task: work, outcome, revision: 1, submission, reason: "tested"});
      }
      expect((await show(lead, work)).status).toBe("done");
    }
    await act(root, "revise", {task, ...ref, replacement:{id:"time",expect:"UTC"}, reason:"private change"});
    for (const work of [local, child]) {
      expect(await show(lead, work)).toMatchObject({status:"open",outcomes:[
        {id:"time",revision:2,state:"waiting"},{id:"other",revision:1,state:"accepted"},
      ]});
      expect(JSON.stringify(await act(lead, "history", { task:work }))).not.toMatch(/private change|private-brief|private-reason/);
    }
    expect(db.query("SELECT * FROM board_publications").all()).toEqual([]);
  } finally { db.close(); }
});

test("cross-owner cycles are refused and withdrawing releases only that consumer", async () => {
  const { db, act, plan, proposal, queue, show } = fixture();
  try {
    const local = "wrk-ops";
    await plan(root, task, { publishTo: [lead] });
    await plan(lead, local, { publishTo: [root] });
    const { need } = await act(lead, "need", { task: local, ...pin });
    const reverse = {task, ...pin, decision:{output:local+".time",revision:1}};
    await expect(act(root, "need", reverse)).rejects.toThrow("cycle");
    await act(lead, "withdraw", { task: local, ...ref, need, reason:"independent" });
    expect((await show(lead, local)).outcomes[0].state).toBe("ready");
    await act(root, "need", reverse);
    expect(await queue(lead)).toEqual([]);
    const submission = await proposal(lead, local);
    await act(lead, "accept", { ...answer, task:local, submission });
    expect(await queue(root)).toHaveLength(1);
  } finally { db.close(); }
});

test("a transfer never grants a new owner access to a future publication", async () => {
  const { db, act, plan, proposal, show } = fixture();
  try {
    const local = "wrk-ops";
    await plan(root, task, { publishTo: [lead] });
    await plan(lead, local);
    await act(lead, "need", { task: local, ...pin });
    const preview = await act(lead, "transfer", { task: local, to: "driver", reason:"handover" });
    expect(preview.count).toBe(1);
    await act(lead, "transfer", {task:local, ...preview.confirm.data});
    expect(db.query("SELECT * FROM board_publications").all()).toEqual([]);
    await act(root, "accept", { ...answer, submission:await proposal(root, task) });
    expect((await show("driver", local)).outcomes[0].needs[0]).toMatchObject({ to:"driver",offers:[] });
  } finally { db.close(); }
});
