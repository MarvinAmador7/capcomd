#!/usr/bin/env node
// ADR-019 §1, §3: the in-VM supervisor. It runs next to the agent CLI (run.sh starts it when the VM has node), and
// reports up through an outbox the engine drains: heartbeats while it is alive, and checkpoints of the workspace.
// Dependency-free, like vm-cli.mjs. Config (JSON file, argv[2]):
//   { script, dir, repo, jsonl, outbox, ref, agentId, heartbeatMs, checkpointEveryMs, checkpoints?, input?, reportTree?, treeShare?, jobs?, wakes? }
// With `reportTree`, each heartbeat carries the workspace's tree hash (for "no change in the workspace", ADR-019 §2).
// `reportTree: "progress"` (the agent's files changing as its progress, plugin API §16.4) carries a fingerprint of the
// workspace instead. Between expensive Git scans, check the known dirty paths for fresh edits.
// With `jobs` (the agent's background jobs' directory, plugin API §16.2), each heartbeat says how many run, and the
// agent's input stays open while one runs or one ended whose result message hasn't reached it yet: the CLI is still
// there to read the result when it comes, and the agent keeps its slot. With `wakes` (markers the in-VM capcomd leaves
// for each wake it armed, ADR-026 §3) the same, while a wake's message hasn't reached it.
// It never pushes: the agent must not hold push credentials, so the engine pushes the checkpoint ref it reports.
// With `input` ({ prompt, inbox }), the agent CLI reads user messages on stdin (claude --input-format stream-json):
// the supervisor sends the prompt, then each message the engine appends to `inbox`, and closes stdin once the agent
// has finished (a result) with nothing sent since, which ends the CLI.
// With `input.stay` (the planner on This Mac), the CLI is left running then instead, waiting for the next message: the
// supervisor reports `rested`, and the engine ends the attempt with the process still there for the next one. It lives as
// long as capcomd (`input.owner`, its pid): once that is gone, a resting CLI's input is closed.
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, lstatSync, statSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";

const cfg = JSON.parse(readFileSync(process.argv[2], "utf8"));
let seq = 0;
const report = (type, data = {}) => {
  try { appendFileSync(cfg.outbox, JSON.stringify({ seq: ++seq, at: Date.now(), type, ...data }) + "\n"); } catch {}
};

// The agent CLI's event stream: each new line is an event (what it is doesn't matter here).
let read = 0, events = 0, lastEventAt = Date.now();
function sample() {
  let size = 0;
  try { size = statSync(cfg.jsonl).size; } catch { return; }
  if (size <= read) return;
  const fd = openSync(cfg.jsonl, "r");
  try {
    const buf = Buffer.alloc(Math.min(size - read, 1 << 20));
    const n = readSync(fd, buf, 0, buf.length, read);
    read += n;
    for (let i = 0; i < n; i++) if (buf[i] === 10) events++;
  } finally { closeSync(fd); }
  lastEventAt = Date.now();
}

// A checkpoint snapshots the working tree without touching it: a temporary index, `add -A`, `write-tree`, and a
// commit on HEAD stored at cfg.ref. The agent's tree, index and history are unchanged.
const git = (args, env = {}) =>
  execFileSync("git", cfg.materializedLinks ? ["-c", "core.symlinks=false", ...args] : args, { cwd: cfg.repo, env: { ...process.env, ...cfg.commitEnv, ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
// A temporary index of HEAD whose entries match the files on disk, so `add -A` hashes and writes only what changed.
// (Written again, every unchanged blob "freshens" the pack holding it: on a checkout from an image layer, the warm
// template, that copies the whole pack into the container.) `--refresh` exits 1 when files differ: that's expected.
function headIndex(idx, ref = "HEAD") {
  git(["read-tree", ref], idx);
  try { git(["update-index", "-q", "--refresh"], idx); } catch { /* changed files: add -A takes them */ }
}
let lastTree = null, lastHead = null;
function checkpoint(reason) {
  // `checkpoints: false` (an orchestrate agent, plugin API §16.1): its checkout is never committed, not even here.
  if (cfg.checkpoints === false) return;
  try {
    const head = git(["rev-parse", "HEAD"]);
    const idx = { GIT_INDEX_FILE: `${cfg.dir}/checkpoint.index` };
    headIndex(idx, head);
    git(["add", "-A"], idx);
    const tree = git(["write-tree"], idx);
    const headTree = git(["rev-parse", "HEAD^{tree}"]);
    lastHead = head;
    if (tree === lastTree || (lastTree === null && tree === headTree && reason !== "commit")) { lastTree = tree; return; }
    lastTree = tree;
    const sha = git(["-c", "user.name=capcomd", "-c", "user.email=capcomd@users.noreply.github.com", "commit-tree", tree, "-p", head, "-m", `checkpoint ${cfg.agentId} (${reason})`]);
    git(["update-ref", cfg.ref, sha]);
    const files = git(["diff", "--name-only", head, sha]).split("\n").filter(Boolean).length;
    report("checkpoint", { sha, head, reason, files, events });
  } catch (e) {
    report("error", { where: "checkpoint", message: String(e?.stderr || e?.message || e).slice(0, 300) });
  }
}

// The working tree as a tree hash (HEAD plus every change, untracked files included), without touching the index.
function workTree() {
  try {
    const idx = { GIT_INDEX_FILE: `${cfg.dir}/tree.index` };
    headIndex(idx);
    git(["add", "-A"], idx);
    return git(["write-tree"], idx);
  } catch { return undefined; }
}

// The working tree's state as a fingerprint, for its files changing (plugin API §16.4): HEAD, and each path git status
// sees differ from it (untracked files included) with its size and modification time. Unlike workTree it writes
// nothing: no blob for a changed file (a big generated file changing at every heartbeat would fill the object store)
// and no index (GIT_OPTIONAL_LOCKS=0: status doesn't refresh the agent's own).
let lastScan;
function workPrint(scan) {
  try {
    if (scan) {
      const status = execFileSync("git", ["status", "--porcelain", "-z", "--untracked-files=all", "--no-renames"], {
        cwd: cfg.repo, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20,
      });
      lastScan = { head: git(["rev-parse", "HEAD"]), entries: status.split("\0").filter(Boolean) };
    }
    if (!lastScan || (!scan && !lastScan.entries.length)) return undefined;
    // Reuse exactly the same representation so switching between full and partial looks
    // cannot manufacture progress. A new path or commit still requires the next Git scan.
    const h = createHash("sha1").update(lastScan.head);
    for (const entry of lastScan.entries) {
      let seen = "-";
      try { const st = lstatSync(join(cfg.repo, entry.slice(3))); seen = `${st.size}:${st.mtimeMs}`; }
      catch (e) { if (e.code !== "ENOENT" && e.code !== "ENOTDIR") return undefined; }
      h.update(`\0${entry}\0${seen}`);
    }
    const print = h.digest("hex");
    if (!scan && (!lastScan.print || print === lastScan.print)) return undefined;
    lastScan.print = print;
    return print;
  } catch { return undefined; }
}

// Space out slow Git scans, not the progress reports of an editor still writing a known file.
let treeAfter = 0;
function heartbeatTree() {
  if (!cfg.reportTree) return undefined;
  if (cfg.reportTree === true) return workTree();
  const t0 = Date.now();
  if (t0 < treeAfter) return workPrint(false);
  const print = workPrint(true);
  treeAfter = t0 + (Date.now() - t0) * (Number(cfg.treeShare) || 20);
  return print;
}

// Its background jobs (src/jobs/machine.ts): running (a runner alive and no exit code yet), and ended ones whose result
// message hasn't been delivered (its `from` is the job id). One that ended more than JOB_GRACE_MS ago is let go: its
// message may never come (capcomd was down).
const JOB_GRACE_MS = 60_000, JOB_START_MS = 30_000;
const deliveredJobs = new Set();
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const readText = (f) => { try { return readFileSync(f, "utf8"); } catch { return ""; } };
function jobs() {
  const out = { running: 0, waiting: 0 };
  if (!cfg.jobs) return out;
  let ids = [];
  try { ids = readdirSync(cfg.jobs).filter((f) => /^job-[A-Za-z0-9]+$/.test(f)); } catch { return out; }
  for (const id of ids) {
    const d = `${cfg.jobs}/${id}`;
    let ended = 0;
    try { ended = statSync(`${d}/exit`).mtimeMs; } catch { /* still running, or never started */ }
    // No message comes for one capcomd marked `quiet` (its caller had the result in the foreground), or one the agent
    // stopped itself (capcomd notes who stopped it in `killed`).
    if (ended) { if (!deliveredJobs.has(id) && !existsSync(`${d}/quiet`) && !/^by agt-/.test(readText(`${d}/killed`)) && Date.now() - ended < JOB_GRACE_MS) out.waiting++; continue; }
    let rpid = 0;
    try { rpid = Number(readFileSync(`${d}/rpid`, "utf8")); } catch { /* just launched */ }
    // No runner pid yet: just launched, unless that was a while ago (its runner never started).
    let launched = 0;
    try { launched = statSync(`${d}/spec.json`).mtimeMs; } catch { /* not even that */ }
    if (rpid ? alive(rpid) : Date.now() - launched < JOB_START_MS) out.running++;
  }
  return out;
}

// ADR-026 §3: wakes the agent armed (in-VM `capcomd wake`, `verify --wake`…; markers in `cfg.wakes`) whose message
// hasn't reached it yet. While one is pending, its input stays open after its turn (a warm wake): the wake-up message
// (from `wake-<id>`) starts its next turn. One whose time is more than WAKE_WARM_MAX_MS away isn't kept warm (the cold
// wake's job, ADR-026 phase 2: the CLI ends, and capcomd starts it again on the message). A job wake's marker (`job`:
// `job start --deadline`, `wake --job`) also goes when that job's message (from the job) reaches it, however it came
// (the wake fired with it, or it had been sent first), and when the agent stopped the job itself (no message comes):
// a deadline that is no longer needed never holds the agent open.
const WAKE_WARM_MAX_MS = Number(process.env.CAPCOMD_WAKE_WARM_MAX_MS || 2 * 3600_000);
const WAKE_GRACE_MS = 60_000;
const ANSWER_WAIT_MS = Number(process.env.CAPCOMD_ANSWER_WAIT_MS || 6000);
const deliveredWakes = new Set();
function retireWake(id) { deliveredWakes.add(id); try { unlinkSync(`${cfg.wakes}/${id}`); } catch {} }
// A job of its own it stopped itself (capcomd notes `by agt-…` in `killed`): no message comes for it.
const stoppedByAgent = (job) => !!cfg.jobs && /^job-[A-Za-z0-9]+$/.test(job) && existsSync(`${cfg.jobs}/${job}/exit`) && /^by agt-/.test(readText(`${cfg.jobs}/${job}/killed`));
function pendingWakes() {
  if (!cfg.wakes) return 0;
  let n = 0, ids = [];
  try { ids = readdirSync(cfg.wakes).filter((f) => /^wk-[A-Za-z0-9_-]+$/.test(f)); } catch { return 0; }
  for (const id of ids) {
    if (deliveredWakes.has(id)) continue;
    let m = {};
    try { m = JSON.parse(readFileSync(`${cfg.wakes}/${id}`, "utf8")) ?? {}; } catch { /* unreadable: kept warm a while */ }
    if (typeof m.job === "string" && (deliveredJobs.has(m.job) || stoppedByAgent(m.job))) { retireWake(id); continue; }
    const now = Date.now(), at = typeof m.at === "number" ? m.at : null, armedAt = typeof m.armedAt === "number" ? m.armedAt : now;
    // Its time is past (its message is on its way, or was lost with capcomd): let go after a grace.
    if (at !== null && now - at > WAKE_GRACE_MS) continue;
    // A check-in far ahead, or an event that hasn't come within the warm window: the CLI may end (the cold wake's job).
    if (m.kind === "timer" ? at !== null && at - now > WAKE_WARM_MAX_MS : now - armedAt > WAKE_WARM_MAX_MS) continue;
    n++;
  }
  return n;
}

// The baseline, before the agent starts: an unchanged tree isn't a checkpoint.
checkpoint("start");
const child = spawn("/bin/sh", [cfg.script], { stdio: [cfg.input ? "pipe" : "inherit", "inherit", "inherit"] });
child.once("spawn", () => {
  if (cfg.launchReceipt) {
    const { path, token } = cfg.launchReceipt;
    writeFileSync(path + ".tmp", JSON.stringify({ token, supervisor: process.pid, child: child.pid }), { mode: 0o600 });
    renameSync(path + ".tmp", path);
  }
  report("start", { pid: process.pid, agentPid: child.pid });
});

// Messages in: one JSON line per user message on the CLI's stdin.
let feed = null, resting = false, lastSeq = cfg.input?.seq ?? 0;
if (cfg.input) {
  const say = (text) => { try { child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: text } }) + "\n"); } catch {} };
  child.stdin.on("error", () => {});
  say(readFileSync(cfg.input.prompt, "utf8"));
  // sentN: user messages handed to the CLI (its prompt first), resultN: the results it gave; lastIsResult: the newest line
  // of its output is a result (it is waiting for input, not working on the next message).
  let rested = false;
  const stay = cfg.input.stay === true, settleMs = stay ? 300 : 1000;
  const ownerGone = () => { try { process.kill(cfg.input.owner, 0); return false; } catch (e) { return e?.code !== "EPERM"; } };
  let inboxRead = 0, outRead = 0, sentAt = Date.now(), resultAt = 0, closed = false, sentN = 1, resultN = 0, lastIsResult = false, lastOutAt = Date.now();
  // Complete lines appended to `file` since `from`; returns [lines, new offset].
  const tail = (file, from) => {
    let size = 0;
    try { size = statSync(file).size; } catch { return [[], from]; }
    if (size <= from) return [[], from];
    const fd = openSync(file, "r");
    try {
      // Room for one whole message line (a 1 MB body plus its skills, JSON-escaped): a line is only read once complete.
      const buf = Buffer.alloc(Math.min(size - from, 8 << 20));
      const n = readSync(fd, buf, 0, buf.length, from);
      const text = buf.subarray(0, n).toString("utf8");
      const end = text.lastIndexOf("\n");
      if (end < 0) return [[], from];
      return [text.slice(0, end).split("\n"), from + Buffer.byteLength(text.slice(0, end + 1))];
    } finally { closeSync(fd); }
  };
  feed = setInterval(() => {
    if (closed) return;
    let lines;
    [lines, inboxRead] = tail(cfg.input.inbox, inboxRead);
    for (const l of lines) {
      let m;
      try { m = JSON.parse(l); } catch { continue; }
      if (typeof m.text !== "string") continue;
      say(m.text);
      sentAt = Date.now(); sentN++; rested = false; resting = false;
      if (typeof m.from === "string" && m.from.startsWith("job-")) deliveredJobs.add(m.from);
      if (typeof m.from === "string" && m.from.startsWith("wake-wk-")) retireWake(m.from.slice(5));
      if (Number(m.seq) > lastSeq) lastSeq = Number(m.seq);
      report("delivered", { seq: m.seq ?? null });
    }
    [lines, outRead] = tail(cfg.jsonl, outRead);
    const isResult = (l) => { try { return JSON.parse(l).type === "result"; } catch { return false; } };
    if (lines.length) {
      const n = lines.filter(isResult).length;
      if (n) { resultN += n; resultAt = Date.now(); }
      lastIsResult = isResult(lines[lines.length - 1]);
      lastOutAt = Date.now();
    }
    // Finished, and nothing sent since: end its input so it exits. Not while a job of its runs, or the result of one is
    // on its way, or a wake it armed is pending: that message starts its next turn.
    // A message sent before that result may still be unread (in the pipe): the CLI answers it after this result, and what
    // it does then (arms a wake, starts an agent) can't be known now, and once its input is closed the CLI exits at the
    // end of that turn whatever it armed in it. So the input stays open until every message has its result and the
    // newest line of its output is that result. A CLI that took a message into the turn it was in gives fewer results
    // than messages: it is then left alone for ANSWER_WAIT_MS with nothing new from it.
    // Nor does it wait forever for a result that won't come, or for a line after the last one: ANSWER_WAIT_MS of silence.
    const answered = (lastIsResult && resultN >= sentN) || Date.now() - lastOutAt >= ANSWER_WAIT_MS;
    if (rested && ownerGone()) { closed = true; try { child.stdin.end(); } catch {} return; }
    if (!rested && resultAt && sentAt <= resultAt && answered && Date.now() - resultAt >= settleMs) {
      // The engine asked for its input to end at the end of this turn (a message changed its model: ADR-026, its next
      // attempt runs with it), whatever it waits on.
      const ask = existsSync(`${cfg.dir}/input.close`);
      const j = ask ? null : jobs();
      if (!ask && stay && !j.running && !j.waiting && !pendingWakes()) { rested = true; resting = true; report("rested", { seq: lastSeq }); }
      else if (ask || (!j.running && !j.waiting && !pendingWakes())) { closed = true; try { child.stdin.end(); } catch {} }
    }
  }, stay ? 50 : 500);
}

const beat = setInterval(() => {
  if (resting) return;
  sample();
  const tree = heartbeatTree();
  report("heartbeat", { events, lastEventAt, ...(tree ? { tree } : {}), ...(cfg.jobs ? { jobs: jobs().running } : {}), ...(cfg.wakes ? { wakes: pendingWakes() } : {}) });
  // The agent committed (claude and codex may): checkpoint the new HEAD now rather than at the next interval.
  try { const h = git(["rev-parse", "HEAD"]); if (lastHead && h !== lastHead) checkpoint("commit"); } catch {}
  // The engine asks for one (the file says why): the agent looks stuck (ADR-019 §2), so the work is safe before
  // anything else, or its spend passed another step of its budget (§3).
  const req = `${cfg.dir}/checkpoint.request`;
  if (existsSync(req)) {
    let why = "";
    try { why = readFileSync(req, "utf8").trim(); unlinkSync(req); } catch {}
    checkpoint(/^[a-z]{1,20}$/.test(why) ? why : "notice");
  }
}, cfg.heartbeatMs);
const every = cfg.checkpointEveryMs > 0 ? setInterval(() => checkpoint("interval"), cfg.checkpointEveryMs) : null;

child.on("exit", (code, signal) => {
  clearInterval(beat);
  if (feed) clearInterval(feed);
  if (every) clearInterval(every);
  sample();
  report("exit", { code, signal, events });
  process.exit(code ?? 128 + (signal === "SIGKILL" ? 9 : 15));
});
// A kill of the process group reaches the agent too; just don't die before it does.
for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, () => { child.kill(s); });
