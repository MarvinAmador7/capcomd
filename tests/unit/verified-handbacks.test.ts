import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { BOARD_SQL, boardTx, type BoardCall } from "../../src/actors/board-work";
import { WorkCommand } from "../../src/primitives/collaboration";

const root = "agt-root",
  lead = "agt-lead",
  other = "agt-other";
const commit = "a".repeat(40),
  output = "wrk-child.part";
const local = { ref: "feature", target: "main", check: "unit" };
const decision = { output: "wrk-policy.part", revision: 1 };
const required = { output, check: "unit", decisions: [decision] };
const parent = { ...local, check: "integration", handbacks: [required] };
const current = { outcome: "part", revision: 1 };

function board() {
  const db = new Database(":memory:");
  db.run("CREATE TABLE scope_events (seq INTEGER PRIMARY KEY, type TEXT, idem_key TEXT UNIQUE)");
  db.run("CREATE TABLE scope_meta (k TEXT PRIMARY KEY, v TEXT)");
  db.run("CREATE TABLE agents_v2 (agent_id TEXT, status TEXT, pause_requested TEXT, asked TEXT, epoch INTEGER)");
  db.run("INSERT INTO agents_v2 VALUES (?, ?, NULL, NULL, 1)", [other, "running"]);
  for (const sql of BOARD_SQL) db.run(sql);
  const tx = { execute: async (sql: string, ...args: any[]) => db.query(sql).all(...args) } as Parameters<
    typeof boardTx
  >[0];
  async function act(who: string, action: string, fields: object, key?: string, proof?: BoardCall["proof"]): Promise<any> {
    const cmd = WorkCommand.parse({ action, ...fields });
    db.run("BEGIN");
    try {
      const result = await boardTx(
        tx,
        { cmd, who, key, proof },
        (code, msg) => {
          throw new Error(code + " " + msg);
        },
        async (_, type, _agent, _data, key) => {
          db.run("INSERT INTO scope_events VALUES (NULL,?,?)", [type, key]);
        },
        false,
        async () => {},
      );
      db.run("COMMIT");
      return result;
    } catch (error) {
      db.run("ROLLBACK");
      throw error;
    }
  }
  const plan = (who: string, task: string, fields: object, worker = who) =>
    act(who, "plan", {
      version: 2,
      tasks: [
        {
          task,
          title: "private title",
          workers: [worker],
          outcomes: [
            { id: "part", expect: "local", ...fields },
            { id: "extra", expect: "Independent" },
          ],
        },
      ],
    });
  const show = async (who: string, task: string) => (await act(who, "show", { task })).task.outcomes[0];
  function proof(id: string, check: string, submission?: string) {
    const observed = Number(
      db.run("INSERT INTO scope_events VALUES (NULL,'VERIFY_STARTED',?)", ["start-" + id]).lastInsertRowid,
    );
    return {
      id,
      ...local,
      check,
      commit,
      tree: "b".repeat(40),
      targetSha: "c".repeat(40),
      evidence: "evd-" + id,
      coverage: "unknown",
      observed,
      handbackSubmission: submission,
    };
  }
  async function prepare(withDecision = true) {
    await plan(lead, "wrk-child", { verify: local });
    await act(lead, "claim", { task: "wrk-child" });
    if (withDecision) {
      const task = "wrk-policy";
      await plan(root, task, { publishTo: [lead] });
      await act(root, "claim", { task });
      const { submission } = await act(root, "submit", { task, ...current, epoch: 1, artifact: "policy" });
      const { id: offer } = await act(root, "accept", { task, ...current, submission, reason: "clock", ruling: "UTC" });
      const { need } = await act(lead, "need", { task: "wrk-child", ...current, ask: "private question", decision });
      await act(lead, "resolve", { task: "wrk-child", ...current, need, offer });
    }
    const task = "wrk-child";
    const { submission } = await act(lead, "submit", { task, ...current, epoch: 1, artifact: "private artifact", commit });
    await act(lead, "accept", { task, ...current, submission, vfy: "vfy-local" }, undefined, proof("vfy-local", "unit"));
    await plan(root, "wrk-parent", { verify: parent }, lead);
    await act(lead, "claim", { task: "wrk-parent" });
    return {
      task: "wrk-parent",
      ...current,
      epoch: 1,
      artifact: "release",
      commit,
      handbacks: [{ output, revision: 1, submission }],
    };
  }
  return { db, act, plan, prepare, proof, show };
}

test("a handback pins accepted work and shared decisions, then reopens after a transitive revision", async () => {
  const { db, act, prepare, proof, show } = board();
  try {
    const fields = await prepare();
    const task = fields.task;
    expect((await show(lead, task)).submit.required).toContain("handbacks");
    const result = await act(lead, "submit", fields, "same");
    expect(await act(lead, "submit", fields, "same")).toEqual(result);
    const review = await show(root, task);
    expect(review.candidate.handbacks[0]).toMatchObject({
      ...fields.handbacks[0],
      commit,
      check: "unit",
      vfy: "vfy-local",
      evidence: "evd-vfy-local",
      decisions: [expect.objectContaining(decision)],
    });
    expect(JSON.stringify(review)).not.toContain("private");
    await expect(show(root, "wrk-child")).rejects.toThrow("not_found");
    const accept = { task, ...current, submission: result.id, vfy: "vfy-parent" };
    const receipt = proof("vfy-parent", "integration");
    await expect(act(root, "accept", accept, undefined, receipt)).rejects.toThrow("handback");
    const done = await act(root, "accept", accept, "accepted", { ...receipt, handbackSubmission: result.id });
    expect(await act(root, "accept", accept, "accepted")).toEqual(done);
    await act(root, "revise", {
      task: "wrk-policy",
      ...current,
      reason: "update",
      replacement: { id: "part", expect: "change" },
    });
    for (const [who, name] of [
      [root, task],
      [lead, "wrk-child"],
    ] as const) {
      const revised = await show(who, name);
      expect(revised.revision).toBe(2);
      expect(revised.candidate).toBeUndefined();
      expect(revised.accepted).toBeUndefined();
    }
    expect(db.query("SELECT * FROM board_publications").all()).toEqual([]);
  } finally {
    db.close();
  }
});

test("only a lead owning the exact accepted outputs can hand them back, with no omissions or forged fields", async () => {
  const { db, act, prepare, plan } = board();
  try {
    const fields = await prepare();
    const pin = fields.handbacks[0]!;
    for (const handbacks of [
      undefined,
      [pin, pin],
      [{ ...pin, revision: 2 }],
      [{ ...pin, submission: "wrong" }],
      [{ ...pin, evidence: "fake" }],
      [{ ...pin, output: "wrk-child.extra" }],
    ])
      await expect(act(lead, "submit", { ...fields, handbacks })).rejects.toThrow();
    await plan(root, "wrk-other", { verify: parent }, other);
    await act(other, "claim", { task: "wrk-other" });
    await expect(act(other, "submit", { ...fields, task: "wrk-other" })).rejects.toThrow("handback");
    await plan(root, "wrk-wrong", { verify: { ...parent, handbacks: [{ ...required, check: "different" }] } }, lead);
    await act(lead, "claim", { task: "wrk-wrong" });
    await expect(act(lead, "submit", { ...fields, task: "wrk-wrong" })).rejects.toThrow("handback");
    const { submission } = await act(lead, "submit", fields);
    await act(root, "reject", { task: fields.task, ...current, submission, reason: "repair" });
    await act(lead, "revise", { task: "wrk-child", ...current, reason: "new", replacement: { id: "part", expect: "new" } });
    expect(db.query("SELECT * FROM board_publications WHERE consumer='wrk-parent'").all()).toEqual([]);
  } finally {
    db.close();
  }
});

test("a missing required decision cannot be substituted with a green local check", async () => {
  const { db, act, prepare } = board();
  try {
    const fields = await prepare(false);
    await expect(act(lead, "submit", fields)).rejects.toThrow("decision");
  } finally {
    db.close();
  }
});

test("a complete bundle binds every output, survives a review transfer and fences a check that started before submission", async () => {
  const { db, act, prepare, plan, proof, show } = board();
  try {
    const first = await prepare();
    const task = "wrk-pair",
      second = "wrk-second";
    await plan(lead, second, { verify: local });
    await act(lead, "claim", { task: second });
    const { submission } = await act(lead, "submit", { task: second, ...current, artifact: "second", commit, epoch: 1 });
    await act(
      lead,
      "accept",
      { task: second, ...current, submission, vfy: "vfy-second" },
      undefined,
      proof("vfy-second", "unit"),
    );
    const extra = { output: second + ".part", check: "unit" };
    await plan(root, task, { verify: { ...parent, handbacks: [required, extra] } }, lead);
    await act(lead, "claim", { task });
    await expect(act(lead, "submit", { ...first, task })).rejects.toThrow("handbacks");
    const before = proof("vfy-before", "integration");
    const result = await act(lead, "submit", {
      ...first,
      task,
      handbacks: [{ output: extra.output, revision: 1, submission }, ...first.handbacks],
    });
    const preview = await act(root, "transfer", { task, to: other, reason: "new reviewer" });
    expect(preview.count).toBe(1);
    await act(root, "transfer", { task, ...preview.confirm.data });
    const handed = await show(other, task);
    expect(handed.candidate.handbacks.map((h: { output: string }) => h.output)).toEqual([output, extra.output]);
    const observed = Number((db.query("SELECT MAX(seq) AS cursor FROM scope_events").get() as { cursor: number }).cursor);
    await expect(
      act(other, "accept", { task, ...current, submission: result.id, vfy: before.id }, undefined, {
        ...before,
        observed,
        handbackSubmission: result.id,
      }),
    ).rejects.toThrow("Fresh verification");
    await act(lead, "revise", { task: second, ...current, reason: "edit", replacement: { id: "part", expect: "new" } });
    expect((await show(other, task)).candidate).toBeUndefined();
    expect((await show(lead, "wrk-child")).accepted.receipt.id).toBe("vfy-local");
  } finally {
    db.close();
  }
});
