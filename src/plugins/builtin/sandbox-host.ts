// sandbox-host (ADR-028, docs/spec/plugin-api.md §17.1): This Mac as a built-in sandbox plugin. Agents run on the
// user's Mac with no VM, each in a git worktree of its own, with its CLI's own sandbox and permission mode (Codex's
// workspace-write Seatbelt sandbox, Claude Code's sandbox) and the user's own logins. It is what "Local" means and the
// default place of a run that names none (ADR-028, amended 2026-12-01; `localMode` "isolated" picks Docker instead).
// macOS only.
// The provider is src/providers/host.ts HostProvider; its sweep runs on this plugin's timer, as Docker's does.
import { definePlugin } from "../../../packages/plugin/src/context";
import { PluginError } from "../../../packages/plugin/src/errors";
import type { ErrorClass, SandboxDescriptor } from "../../../packages/plugin/src/seams";
import { builtinSandbox, classifySandboxError, type NativeSandbox } from "../../providers/seam";
import type { HostProvider } from "../../providers/host";
import { VERSION } from "../../utils/self";
import { contributeRows, rowContributions } from "./sandbox-rows";

/** What the apps and the CLI say of This Mac, next to its name (ADR-028 §7). */
export const HOST_CAVEAT = "Runs on your Mac with your agent's own permissions and sandbox; no VM.";

export const DESCRIPTOR = {
  name: "host", descriptorVersion: 1, label: "Local", kind: "local", vendor: "this Mac", title: "Local · This Mac", mark: "host", listed: true,
  // isolation host: commands run on this Mac as the user (listed, so the kernel treats its agents as real ones).
  caps: { isolation: "host", snapshots: false, hostBoundSecrets: false, egressAllowlist: false, interactive: false, idleLifetime: "sweep", shell: false, hibernate: "memory" },
  // hibernate memory: a planner between messages keeps its worktree and its CLI running (src/agents/warm.ts).
  // agentMemory: the Mac's memory each agent is counted at, which caps how many run at once (src/providers/capacity.ts).
  // agentPermissions: how its agents run unless their profile says otherwise (ADR-028 §4).
  settings: ["idleLifetime", "agentMemory", "agentPermissions", "localMode"], info: ["agentSlots"], resourceKinds: ["machine"], actions: ["delete"],
} as const satisfies SandboxDescriptor;

export const manifest = {
  schema: "capcomd.plugin/v1", name: "sandbox-host", version: VERSION,
  description: "This Mac: agents run on your Mac (no VM), each in its own git worktree, with their CLI's own sandbox and permissions and your logins. For Apple apps (Xcode, the Simulator). macOS only; the default Local place.",
  apiVersion: 1, engines: { capcomd: VERSION }, entry: { runtime: "in-process", module: "./sandbox-host.ts" },
  provides: ["seam:sandbox/host"], scopes: ["steer"],
  contributes: { seams: [{ kind: "sandbox", name: "host" }], hooks: { "job.changed": { changes: ["fired"] } }, ui: rowContributions(DESCRIPTOR) },
  config: { type: "object", additionalProperties: false, properties: {} },
} as const;

export const SWEEP_EVERY_MS = 5 * 60_000;
export const SWEEP_TIMER = { kind: "timer", runId: null, owner: { plugin: true }, label: "sweep idle This Mac machines", everyMs: SWEEP_EVERY_MS } as const;

/** Why This Mac can't run agents here, or null when it can. */
export function hostUnavailable(platform: string = process.platform, env: Record<string, string | undefined> = process.env): { reason: string; fix: string | null } | null {
  if (platform === "darwin" || env.CAPCOMD_HOST_ANY_OS === "1") return null;
  return { reason: `This Mac runs agents on macOS only (this is ${platform})`, fix: "Use Docker (Isolated) or boxd (Cloud) here." };
}

export function classifyHostError(e: unknown): ErrorClass {
  if (/This Mac machine \S+ not found/.test(String((e as Error)?.message ?? e ?? ""))) return { kind: "not_found", retryable: false };
  return classifySandboxError(e, null);
}

const native: NativeSandbox = {
  create(env) {
    const { HostProvider } = require("../../providers/host") as typeof import("../../providers/host");
    return new HostProvider({ env: { ...process.env, ...env } });
  },
};

async function sweepIfInUse(): Promise<void> {
  const S = await import("../sandboxes");
  if (S.inUse(DESCRIPTOR.name)) await S.sweepPlace(DESCRIPTOR.name);
}

export const plugin = definePlugin({
  activate(ctx) {
    ctx.seams.sandbox(builtinSandbox({
      descriptor: DESCRIPTOR,
      native,
      classifyError: classifyHostError,
      async available() {
        const no = hostUnavailable();
        return no ? { ok: false, ...no } : { ok: true };
      },
      async sweep(p) {
        const { sweepIdleHost } = await import("../../providers/host");
        return sweepIdleHost(p as HostProvider);
      },
    }));
    contributeRows(ctx, DESCRIPTOR);
    ctx.hooks.on("job.changed", (call) => {
      const { job, change } = call.payload;
      if (job.plugin === ctx.plugin.name && change.kind === "fired" && job.spec.label === SWEEP_TIMER.label) void sweepIfInUse().catch(() => {});
    });
    ctx.jobs.start({ ...SWEEP_TIMER, owner: { plugin: true } }, { key: "sweep" })
      .then(() => sweepIfInUse(), (e) => { if (!(e instanceof PluginError && e.code === "unsupported")) ctx.log.warn("This Mac's sweep timer did not start", { error: String((e as Error)?.message ?? e) }); })
      .catch(() => {});
  },
});

export const sandboxHost = { manifest, module: plugin, descriptor: DESCRIPTOR } as const;
