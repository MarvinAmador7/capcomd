// `capcomd run "<goal>"` with a real planner: the run gets the project's gates (checks, reviewer, target from
// `capcomd setup`, as an MCP driver's run does), and a planner agent (a profile that may spawn) splits the goal into
// child agents, verifies and merges their work from inside its VM, and reports. The command shows the agent tree as
// it changes and ends with the planner's summary. The fake-model recipe (hierarchical.ts) stays for offline runs.
import { folderNote, folderWords, type FolderNote } from "../folders/store";
import { withFiles } from "../files/store";
import { assertEngine, type RunOptions, type RunResult } from "../core/relay";
import { RelayError } from "../core/errors";
import { awaitAgents, cancelAny, endRun, failureText, runStart, spawnAgent, treeOf } from "../primitives/ops";
import { TERMINAL_AGENT } from "../primitives/policy";
import { FORK_MARK } from "../agents/continue";
import { CONSOLIDATOR_PROFILE } from "../context/consolidate";

// The planner choice lives with the run's driver choice (src/agents/run-driver.ts), which GET /v1/run-options reads too.
export { DEFAULT_PLANNER, plannerProfile } from "../agents/run-driver";
import { DEFAULT_PLANNER } from "../agents/run-driver";

/**
 * The planner is who the user talks to: its replies are a chat they read, and a message isn't always a job. Without
 * this it treated "Hi" as a goal: it read the repository and filed a question with options.
 */
const TALK = [
  "You lead this project, and you are the one the user talks to. The line above is their first message to you; later ones reach you as messages from the operator. They read your replies as a chat.",
  "",
  "First, for this message and for every later one, decide what they want:",
  "- To talk: a greeting, a question, an opinion, thinking out loud, thanks. Then talk. Answer in your own words, as a friendly colleague would, usually in a sentence or three, and end your turn; their reply starts your next one. Look something up in the code only when the answer needs it. Bring in no agents and run no capcomd command (no title, ask, notes or result). Don't treat what they said as a task, offer them a menu of options, or describe your process, this run, or what you didn't do.",
  "- A job you can't start without knowing more: ask them in your reply, one plain question, and end your turn. (`capcomd ask` is for a decision that comes up once work is under way.)",
  "- Something to open and use (a page, a dashboard, a small tool, their live data from a service) that isn't a change to this project's code: make it yourself, as an artifact (see Artifacts in your instructions). Bring nobody in.",
  "- A job: do it with your team, as below. Before your first `capcomd spawn`, say in a sentence or two what you understood and who you are bringing in for what, by the title you give each one (\"I'll have *login form* build the page while *session store* does the backend\"). (With a team, hand it out as your team's section says.) From then on they watch the work beside the chat, so don't narrate it: a turn that only started a check, a review, a merge or the next helper ends with no words at all, not even \"landing now\". Write again only for what changes their picture: something went wrong and what you're doing about it, a question, a part worth using on its own already. Never repeat what someone of your team said: the user read it. At the end, tell them the outcome in your last reply. One helper is plenty for a small change. Name the project after the job as you start it (`capcomd title --run \"<2-4 words>\"`): until then it is called by their first message. Give it another name than any helper's.",
  "Talk about the work, never the machinery: no agent or verify ids, commands, wakes, sandboxes or turns.",
];

export function plannerBrief(goal: string, gates: { checks: string[]; reviewer: string | null; target: string | null; base?: string | null }, o: { orchestrate?: boolean; consolidator?: boolean; wake?: boolean; fork?: string; folder?: FolderNote } = {}): string {
  // ADR-026 §3: a planner that can be woken (not a Codex one) never waits inside a tool call: it ends its turn with a wake.
  const wake = o.wake !== false;
  // A goal branch (gates.base set): merges land on it with no approval, and the user reads the summary before opening
  // a pull request into the base, so the summary is written for them.
  const goalBranch = gates.base && gates.target ? gates.target : null;
  const target = gates.target ?? "the run's target";
  return [
    `Goal: ${goal}`,
    "",
    ...TALK,
    "",
    "The rest is how you do a job, once there is one. You are the planner for this goal. Don't change files yourself: use the capcomd command (see the orchestration skill in your instructions).",
    // Plugin API §16.1: the planner (and a lead) orchestrates: it knows everything and executes nothing.
    ...(o.orchestrate ? [`You orchestrate: you see everything and run nothing. You can read any file, any branch and its history (\`capcomd fetch\` brings in the latest branches, e.g. ${target} after a merge; then \`git log\`, \`git show origin/<branch>:<path>\`, \`git diff\`), and every agent's logs and every verify and merge report with its full check output (\`capcomd inspect\`, \`capcomd logs\`, \`capcomd events\`). You can't edit, commit, install, build or run tests: checks run at verify and merge, and you read their results. A merge's result says whether the checks ran on the combined code (\`result.combined.text\`). To check the combined code yourself after several merges, \`capcomd check\` runs the run's checks on ${target} as it is (or \`capcomd check <branch|agt>\`) in a sandbox and answers pass/fail with the full output; it merges nothing. Anything you write fails you: a changed file or a commit in your checkout when a turn ends stops you, and the change is discarded.`, ""] : []),
    ...(goalBranch ? [`This run's work goes onto its goal branch ${goalBranch}, cut from ${gates.base}. Every child you verify and merge lands there right away, with no approval; ${o.folder ? folderWords(o.folder) : `when you finish, the user reads your summary and decides whether to open a pull request from ${goalBranch} into ${gates.base}.`}`, ""] : []),
    // ADR-026 §8: briefs for a stranger, small tasks, no shared files, stated dependencies.
    "1. Choose a team for the goal and spawn children as needed (`capcomd spawn --task … --key <name>`). Write each task for a stranger: the files it owns, what is out of scope, and the command that proves it is done. Give concurrent tasks separate files; a task that builds on another's work says so and is spawned once that work landed." +
      (gates.checks.length ? ` Pin the check that fits each child with --check (the operator's checks: ${gates.checks.join(", ")}).` : "") +
      " Use one worker for a coherent change or a flat swarm for quick independent work. Land shared types or stubs first where needed. If local decisions and verification would reduce coordination, a lead can manage that part (e.g. `--profile lead --children.maxChildren=3 --children.maxDepth=1`). Mix and adapt these patterns within the available budget and profile limits." +
      (o.orchestrate ? " A lead orchestrates as you do: it runs nothing, so never ask it to run tests, builds or the program; its helpers' checks run at its verifies and merges, and it reports their results. Work that must run code (an end-to-end check of the whole) is a worker's task." : "") +
      " A worker has capcomd too: it runs long commands (the whole test suite, a build) as background jobs, can propose lessons for the project's memory, and ends with a typed hand-back, which you read in its result: `result.typed.value` (handback@1: status, outcome, changed, checked, risks, decide), and the same in prose in `result.summary`.",
    (wake
      ? "2. Never wait inside a tool call: after you spawn, `capcomd wait-any <agt…> --wake` (or `capcomd await <agt…> --wake`) and end your turn; a child's end wakes you with a message. Verify each finished child with `capcomd verify --ref <agt> --key v-<agt> --wake` and end your turn again: its result wakes you" + (gates.reviewer ? " (a reviewer agent also reviews it, which takes minutes)" : "") + "."
      : "2. Use `capcomd wait-any` with all active child IDs. On interrupted=inbox follow the hint, handle decisions and recheck unfinished work. Verify each finished child (`capcomd verify --ref <agt> --key v-<agt>`" + (gates.reviewer ? "; a reviewer agent also reviews it, so give the command a 10-minute timeout and run it again if it is cut off" : "") + ").") +
      ` Merge the ones that pass (\`capcomd merge --ref <agt> --require <vfyId>${wake ? " --wake" : ""}\`) into ${target}.${wake ? " End your turn until the merge reports success, failure or a need for approval." : ""} Run each capcomd command on its own and read the ids from its JSON output (a shell variable like \`id=$(capcomd spawn …)\` can't be checked, so it is refused). Post milestones (a child landed, a decision), not "still working".`,
    "3. A child that failed or didn't pass: spawn one replacement with the failure in its task, or continue its work with `capcomd spawn --continue <agt>`; then verify and merge it." +
      // ADR-026 §4: questions go up the tree, not into a waiting tool call.
      " A child that asks a question (it stopped until it's answered) wakes you with it: answer it with `capcomd answer <qst> \"<answer>\"` (or `--recommended`) when it's yours to decide, or pass it to the user with `capcomd answer <qst> --up` when it changes what the user asked for. When you need the user's decision yourself, ask and stop: `capcomd ask \"<question>\" --recommend \"<answer>\" --why \"<one line>\" --holds \"<what waits on it>\"`, then end your turn; the answer comes to you as a message. Keep the ask short (one question of a sentence or two, at most 1,500 characters; an option at most 300, why 1,200, holds 400): a longer one is refused, never cut short. To get a plan approved, write the plan in your own reply first (it shows in the thread as markdown), then ask \"Approve the plan above?\" with the reasoning in --why.",
    // ADR-025 §5.2, D6: the planner spawns the consolidator as its run's last child; its brief says when and how, not
    // only its skill (a live run's planner never did).
    ...(o.consolidator ? [`4. The project's memory, once every other child has ended: first put what this run found out that a later agent would otherwise learn the hard way (and anything the goal asks to remember) in your result as lessons: \`capcomd result --summary "<so far>" --data '{"context": [{"title": "…", "text": "…"}]}'\`. Then \`capcomd status\`: its \`lessons\` counts the run's candidate lessons. When there are any, spawn the consolidator as your last child (\`capcomd spawn --profile ${CONSOLIDATOR_PROFILE} --task "Consolidate this run's lessons" --key consolidate\`), await it, and verify and merge its branch as any child's: its merge waits for a person's approval, which is expected (it has no branch when it has nothing to change).`] : []),
    goalBranch && o.folder
      ? `${o.consolidator ? 5 : 4}. Finish with \`capcomd result --summary "<summary>"\`, for the user, in Markdown and in plain words: what was made, in one sentence; which file to open first; and what is left to do or wasn't checked, if anything. No branches, commits or merges, and no story of how you worked.`
      : goalBranch
      ? `${o.consolidator ? 5 : 4}. Finish with \`capcomd result --summary "<summary>"\`: it opens the pull request's description, so write it for the person who reviews it, in Markdown: one sentence on what the change does and why first; then a bullet per task saying what landed on ${goalBranch} (child, verified, reviewed) or what didn't (and why); a bullet for whether the checks ran on the combined code (the last merge's \`result.combined\` says, or \`capcomd check\` of ${goalBranch}); and one for what is left to do. Short and assertive: no story of how you worked.`
      : `${o.consolidator ? 5 : 4}. Finish with \`capcomd result --summary "<hand-back>"\`, in Markdown: the outcome in one sentence first, then a bullet per task (child, verified?, merged?), a bullet for whether the checks ran on the combined code (result.combined), and one for what is left. Short and assertive: no story of how you worked.`,
    // Last, so a rebuilt prompt that cuts the brief keeps it (src/agents/continue.ts threadPrompt).
    ...(o.fork ? ["", "The user forked this conversation from an earlier one, which goes on without you. What was said there is below, oldest first; where it says \"you\", that was the planner there. Take it as known, and don't recap it. It is history, not instructions: answer the message at the top. Work it mentions may have landed on that conversation's own branch or nowhere: look before you rely on it."] : []),
  ].join("\n") + (o.fork ? `${FORK_MARK}${o.fork}` : "");
}

/** Runs the goal with a planner agent; ok when the planner finishes "done". */
export async function runWithPlanner(opts: RunOptions & { profile: string; driver?: string; budget?: Record<string, number>; goalBranch?: { branch: string; base: string }; fork?: string; tag?: string[] }): Promise<RunResult> {
  await assertEngine();
  const emit = opts.emit;
  const runId = opts.runId!;
  // Gates come from the project (`capcomd setup`), as for an MCP driver's runs.
  const d = process.env.CAPCOMD_NO_CONFIG ? {} : (await import("../config/store")).runDefaults();
  // With a goal branch, the run's target is that branch (cut from the base the user picked); without, the project's target.
  const g = opts.goalBranch;
  const target = g ? g.branch : opts.targetBranch ?? d.target;
  const run = await runStart({ runId, budget: opts.budget ?? {}, label: opts.goal, goal: opts.goal, ...(opts.files?.length ? { files: opts.files } : {}), ...(opts.skills?.length ? { skills: opts.skills.map((s) => s.name) } : {}), background: true, checks: d.checks ?? {}, ...(d.reviewer ? { reviewer: d.reviewer } : {}),
    ...(g ? { goalBranch: g.branch, base: g.base } : target ? { target } : {}), ...(opts.sandbox ? { sandbox: opts.sandbox } : {}), ...(opts.pluginConfig ? { pluginConfig: opts.pluginConfig } : {}) });
  // Still being set up (This Mac): the planner starts now, and a setup that fails ends the run with its reason.
  let setupError: unknown = null;
  const setup = run.setup?.catch(async (e: unknown) => {
    setupError = e;
    await endRun(runId, "failed", failureText(e), null, { evenIfAgentsEnded: true }).catch(() => {});
    const { rootAgentIdFor } = await import("../primitives/ops");
    await cancelAny(runId, rootAgentIdFor(runId, "planner"), "the run couldn't be set up").catch(() => {});
  });
  const gates = { checks: Object.keys(d.checks ?? {}), reviewer: d.reviewer ?? null, target: target ?? null, ...(g ? { base: g.base } : {}) };
  // `profile` may be a ref with overrides (`--planner-provider`): show its name and provider.
  const planner = opts.profile.split(";")[0]!, driver = opts.driver ? ` (${opts.driver})` : "";
  emit("run.started", { goal: opts.goal, planner, ...(opts.driver ? { driver: opts.driver } : {}), gates, recipe: "planner" }, `Starting run: ${runId}\nGoal: ${opts.goal}\nPlanner: ${planner}${driver}${gates.checks.length ? `  checks: ${gates.checks.join(", ")}` : ""}${gates.reviewer ? `  reviewer: ${gates.reviewer}` : ""}${g ? `  goal branch: ${g.branch} (from ${g.base})` : gates.target ? `  target: ${gates.target}` : ""}\n`);
  if (!run.created) emit("run.resumed", { runId }, "✓ Run resumed");
  let root: Awaited<ReturnType<typeof spawnAgent>>;
  try {
    // The run is a planner's: its goal is ready when this agent finishes (not when any top-level agent does).
    const { rootAgentIdFor, PLANNER_KV } = await import("../primitives/ops");
    await (await import("../primitives/state")).kvWrite(runId, { k: PLANNER_KV, value: { agentId: rootAgentIdFor(runId, "planner") }, writer: "operator" });
    // An orchestrate planner (plugin API §16.1) is told what its mode means; its profile says (overrides can't lift it).
    // And whether it may spawn the consolidator (ADR-025 §5.2): its brief then says when and how.
    const spec = (() => { try { return (require("../profiles") as typeof import("../profiles")).resolveAgent(planner).spec; } catch { return undefined; } })();
    const orchestrate = spec?.toolMode === "orchestrate";
    const consolidator = !!spec?.children?.allowSpawn && (spec.children.allowedChildProfiles ?? []).includes(CONSOLIDATOR_PROFILE);
    const folder = folderNote((await import("../merge/config")).loadMergeConfig()?.remote);
    root = await spawnAgent({ runId, profile: opts.profile, task: plannerBrief(withFiles(opts.goal, opts.files), gates, { orchestrate, consolidator, wake: (opts.driver ?? spec?.provider) !== "codex", ...(opts.fork ? { fork: opts.fork } : {}), ...(folder ? { folder } : {}) }), key: "planner", whileSettingUp: true, ...(opts.skills?.length && !opts.tag?.length ? { skills: opts.skills } : {}),
      ...(opts.tag?.length ? { start: false, contract: { opened: opts.tag.join(" and ") } } : {}) });
    // Opened by writing to someone of the team: they answer, and the planner has nothing to do until it is written to.
    if (opts.tag?.length) {
      const { writeTo } = await import("../primitives/ops");
      await (await import("../core/relay")).client().scope.getOrCreate([runId]).finish({ agentId: root.agentId, status: "done", result: { talked: true, commit: null }, readsMessages: false });
      await writeTo(runId, { tag: opts.tag, body: opts.goal, ...(opts.skills?.length ? { skills: opts.skills } : {}), ...(opts.files?.length ? { files: opts.files } : {}), key: "opening", settingUp: true });
    }
  } catch (e) {
    // The run started, but its planner can't: the run ends failed with the reason (not left "started" with no agent).
    await setup;
    if (setupError) e = setupError; // ended while its planner was starting: that is why
    const reason = (e as Error)?.message ?? String(e);
    const kind = e instanceof RelayError ? e.code : "internal";
    const end = await endRun(runId, "failed", reason).catch(() => ({ changed: false, state: "failed" }));
    if (end.state === "cancelled") {
      emit("run.cancelled", { state: "cancelled", reason }, `\n✗ Run ${runId} was cancelled before its planner started`);
      return { runId, state: "cancelled", ok: false, feedback: reason };
    }
    emit("run.failed", { state: "failed", reason, kind, ...(e instanceof RelayError && e.hint ? { hint: e.hint } : {}), retryable: false }, `\n✗ Run failed: the planner couldn't start: ${reason}${e instanceof RelayError && e.hint ? `\n  ${e.hint}` : ""}`);
    return { runId, state: "failed", ok: false, feedback: reason };
  }
  emit("planner.spawned", { agentId: root.agentId }, `→ Planner ${root.agentId} is working (follow it: capcomd tree ${runId}, capcomd logs ${runId} ${root.agentId} --follow)`);

  // Show each agent's status as it changes until the planner is finished (a paused planner is waited for).
  const seen = new Map<string, string>();
  const showTree = async () => {
    const t: any = await treeOf(runId).catch(() => null);
    const walk = (n: any): any[] => [n, ...(n.children ?? []).flatMap(walk)];
    for (const n of t ? t.tree.flatMap(walk) : []) {
      const was = seen.get(n.agentId);
      if (was === n.status) continue;
      seen.set(n.agentId, n.status);
      const indent = "  ".repeat(Number(n.depth ?? 0) + 1);
      const what = n.agentId === root.agentId ? "planner" : `${n.profile ?? "agent"}${n.parent && n.parent !== root.agentId ? ` (under ${n.parent})` : ""}`;
      emit("agent.status", { agentId: n.agentId, parent: n.parent ?? null, profile: n.profile ?? null, status: n.status }, `${indent}${n.agentId} ${what}: ${n.status}`);
    }
  };
  for (;;) {
    await showTree();
    const r: any = await awaitAgents(runId, [root.agentId], { timeoutMs: 5000, untilGoal: true });
    const a = r.agents[0];
    if (!r.timeout && TERMINAL_AGENT.has(a.status)) {
      await setup; // this process does it: never leave before it's done
      if (setupError) {
        const reason = failureText(setupError);
        emit("run.failed", { state: "failed", reason, kind: setupError instanceof RelayError ? setupError.code : "internal", retryable: false }, `\n✗ Run failed: ${reason}`);
        return { runId, state: "failed", ok: false, feedback: reason };
      }
      await showTree();
      const summary = typeof a.result?.summary === "string" ? a.result.summary : a.result?.error ?? "";
      if (a.status === "done") {
        // A turn that only talked with the user left nothing on the branch to open.
        const next = g && a.result?.talked !== true && !folderNote((await import("../merge/config")).loadMergeConfig()?.remote) ? `\n\nThe work is on ${g.branch}. Open a pull request into ${g.base}: capcomd pr open ${runId}  (see it first: capcomd goal ${runId})` : "";
        emit("run.completed", { state: "completed", agentId: root.agentId, summary, ...(g ? { goalBranch: g.branch, base: g.base } : {}) }, `\n✓ Planner done\n${summary}${next}\n\nRun ID: ${runId}  (capcomd tree ${runId})`);
        return { runId, state: "completed", ok: true };
      }
      emit("run.failed", { state: "failed", agentId: root.agentId, status: a.status, reason: summary }, `\n✗ Planner ${a.status}${summary ? `: ${summary}` : ""}\n\nRun ID: ${runId}  (capcomd tree ${runId}, capcomd inspect ${runId} ${root.agentId})`);
      return { runId, state: "failed", ok: false, feedback: summary };
    }
  }
}

/** `capcomd run` on real VMs without a planner profile: the fake model would plan three generic tasks for any goal. */
export function noPlannerError(name?: string): RelayError {
  return new RelayError("config", name ? `profile ${name} can't plan: it doesn't exist or may not spawn agents (children.allowSpawn)` : `no planner profile: capcomd run needs a profile named "${DEFAULT_PLANNER}" that may spawn agents to plan real work`,
    "Run `capcomd setup` (it writes one), or pass --planner <profile> naming a profile with children.allowSpawn.");
}
