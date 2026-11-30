// `capcomd worktree` (ADR-028 §2): worktrees for agents, scriptable with --json and selectors (id:, name:, branch:,
// path:, current). The work is src/worktrees/service.ts; this file reads the command line and prints.
import { RelayError } from "../../core/errors";
import { line, SET_STATUSES, type WorktreeLinks, type WorktreeRecord, type WorktreeStatus } from "../../worktrees/model";
import { out, usage, type Cmd } from "../groups/common";

export const WORKTREE_USAGE = `usage:
  capcomd worktree create <name> [--branch B] [--base REF] [--parent SEL] [--checkout PATH] [--run-id R] [--agent A] [--goal G] [--pr URL] [--issue I] [--note TEXT] [--no-setup]
  capcomd worktree list [--all] [--checkout PATH]      capcomd worktree show [SEL]      capcomd worktree current      capcomd worktree env [SEL]
  capcomd worktree set <SEL> [--status ${SET_STATUSES.join("|")}] [--run-id R] [--agent A] [--goal G] [--pr URL] [--issue I] [--ttl-hours N]
  capcomd worktree note <SEL> <text>                    a checkpoint: the note and the commit it was written at
  capcomd worktree rm <SEL> [--force] [--delete-branch]  capcomd worktree sweep [--dry-run]
  capcomd worktree push|verify <SEL> [--run-id R] [--check NAME]   capcomd worktree merge <SEL> [--require vfy-…] [--id mrg-…]
SEL: id:<id> | name:<name> | branch:<branch> | path:<path> | current | an id, name or branch`;

const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

function linksOf(values: Record<string, any>): WorktreeLinks | undefined {
  const l: WorktreeLinks = {};
  for (const [flag, k] of [["run-id", "runId"], ["agent", "agentId"], ["goal", "goal"], ["pr", "pr"], ["issue", "issue"]] as const) if (typeof values[flag] === "string") l[k] = values[flag];
  return Object.keys(l).length ? l : undefined;
}

function show(json: boolean, key: string, value: unknown, text: string): number {
  if (json) out({ [key]: value });
  else console.log(text);
  return 0;
}

const detail = (r: WorktreeRecord & { git?: { head: string | null; dirty: boolean | null; unmerged: number | null } }) => [
  line(r),
  `  base ${r.base.ref} (${r.base.sha.slice(0, 12)})${r.parent ? `  parent ${r.parent}` : ""}  ports ${r.ports.base}-${r.ports.base + r.ports.count - 1}`,
  ...(r.git ? [`  head ${r.git.head?.slice(0, 12) ?? "-"}${r.git.dirty ? "  uncommitted changes" : ""}${r.git.unmerged ? `  ${r.git.unmerged} unmerged commit(s)` : ""}`] : []),
  ...(r.verify ? [`  verify ${r.verify.id} ${r.verify.state} (${r.verify.sha.slice(0, 12)})`] : []),
  ...(r.merge ? [`  merge ${r.merge.id} ${r.merge.state}`] : []),
  ...r.notes.slice(-5).map((n) => `  · ${new Date(n.at).toISOString().slice(0, 16)} ${n.sha ? n.sha.slice(0, 8) + " " : ""}${n.text}`),
].join("\n");

export async function worktreeCommand({ positionals, values, json }: Cmd): Promise<number> {
  const S = await import("../../worktrees/service");
  const sub = positionals[1];
  const sel = positionals[2];
  switch (sub) {
    case "create": {
      const name = sel ?? usage(`a name is required\n${WORKTREE_USAGE}`);
      const links = linksOf(values);
      const r = await S.createWorktree({
        name, ...(str(values.branch) ? { branch: values.branch } : {}), ...(str(values.base) ? { base: values.base } : {}), ...(str(values.parent) ? { parent: values.parent } : {}),
        ...(str(values.checkout) ? { project: values.checkout } : {}), ...(links ? { links } : {}), ...(str(values.note) ? { note: values.note } : {}),
        ...(values["no-setup"] ? { noSetup: true } : {}), createdBy: "cli",
      });
      const setup = r.setup && !r.setup.ok ? `\nsetup failed (exit ${r.setup.code}):\n${r.setup.tail}` : "";
      return show(json, "worktree", r, `${line(r)}\n  cd ${JSON.stringify(r.path)} && . ${r.path}/.capcomd-worktree/env${setup}`);
    }
    case "list": case "ls": {
      let rs = S.listRecords();
      if (str(values.checkout)) { const main = await S.mainCheckout(values.checkout); rs = rs.filter((r) => r.project.path === main); }
      else if (!values.all) { const main = await S.mainCheckout(process.cwd()).catch(() => null); if (main) rs = rs.filter((r) => r.project.path === main); }
      return show(json, "worktrees", rs, rs.length ? rs.map(line).join("\n") : "no worktrees (capcomd worktree create <name>)");
    }
    case "show": case "current": {
      const r = await S.describe(S.findWorktree(sub === "current" ? "current" : (sel ?? "current")));
      return show(json, "worktree", r, detail(r));
    }
    case "env": {
      const r = S.findWorktree(sel ?? "current");
      const { envFileText } = await import("../../worktrees/model");
      return show(json, "env", r.env, envFileText(r.env).trimEnd());
    }
    case "set": {
      if (!sel) usage(`a worktree is required\n${WORKTREE_USAGE}`);
      const status = str(values.status) as WorktreeStatus | undefined;
      if (status && !(SET_STATUSES as readonly string[]).includes(status)) usage(`--status: one of ${SET_STATUSES.join(", ")}`);
      const ttl = values["ttl-hours"] !== undefined ? Number(values["ttl-hours"]) : undefined;
      if (ttl !== undefined && !(Number.isInteger(ttl) && ttl >= 0)) usage("--ttl-hours: a whole number of hours (0: never swept)");
      const links = linksOf(values);
      if (!status && !links && ttl === undefined) usage("nothing to set: --status, --run-id, --agent, --goal, --pr, --issue or --ttl-hours");
      const r = S.setWorktree(sel!, { ...(status ? { status } : {}), ...(links ? { links } : {}), ...(ttl !== undefined ? { ttlHours: ttl } : {}) });
      return show(json, "worktree", r, line(r));
    }
    case "note": {
      const text = positionals.slice(3).join(" ") || str(values.note) || usage("note text required: capcomd worktree note <SEL> <text>");
      const r = await S.noteWorktree(sel ?? usage("a worktree is required"), text, { by: "cli" });
      return show(json, "worktree", r, `${r.id}: noted at ${r.notes.at(-1)!.sha?.slice(0, 12) ?? "no commit"}`);
    }
    case "rm": case "remove": {
      const r = await S.removeWorktree(sel ?? usage("a worktree is required"), { force: !!values.force, deleteBranch: !!values["delete-branch"] });
      return show(json, "removed", r, `${r.id}: ${r.why}`);
    }
    case "sweep": {
      const r = await S.sweepWorktrees({ dryRun: !!values["dry-run"] });
      return show(json, "swept", r, r.length ? r.map((x) => `${x.id} ${x.name}: ${x.action} (${x.why})`).join("\n") : "nothing past its lifetime");
    }
    case "push": {
      const r = await S.pushWorktree(sel ?? usage("a worktree is required"), { ...(str(values["run-id"]) ? { runId: values["run-id"] } : {}) });
      return show(json, "worktree", r, `${r.id}: pushed ${r.branch} at ${r.sha.slice(0, 12)}`);
    }
    case "verify": {
      const r = await S.verifyWorktree(sel ?? usage("a worktree is required"), { ...(str(values["run-id"]) ? { runId: values["run-id"] } : {}), ...(str(values.check) ? { check: values.check } : {}), ...(values["timeout-ms"] !== undefined ? { timeoutMs: Number(values["timeout-ms"]) } : { timeoutMs: 0 }) });
      return show(json, "verify", r, `${r.worktree.id}: verify ${r.verify.id} ${r.verify.state}${r.verify.next ? `\n${r.verify.next}` : ""}`);
    }
    case "merge": {
      const r = await S.mergeWorktree(sel ?? usage("a worktree is required"), { ...(str(values["run-id"]) ? { runId: values["run-id"] } : {}), ...(str(values.require) ? { require: values.require } : {}), ...(str(values.id) ? { id: values.id } : {}), ...(values["timeout-ms"] !== undefined ? { timeoutMs: Number(values["timeout-ms"]) } : { timeoutMs: 0 }) });
      return show(json, "merge", r, `${r.worktree.id}: merge ${r.merge.id} ${r.merge.state}${r.merge.next ? `\n${r.merge.next}` : ""}`);
    }
    case undefined: case "help":
      console.log(WORKTREE_USAGE);
      return 0;
    default:
      throw new RelayError("usage", `unknown worktree command: ${sub}`, WORKTREE_USAGE);
  }
}
