// The verifier interface (ADR-030; docs/specs/verification-layer/verifier-interface.md §2-3; spec §4.7.6). A verifier
// is a named adapter that tests claims and returns evidence. It never decides a merge: the kernel folds the evidence
// into verdicts and asks the policy. Types only: the kernel's registry is src/verification/registry.ts.
import type { ArtifactRef, Claim, ClaimKind, Evidence, Recipe, Subject, Untrusted } from "./shapes";

export const VERIFIER_KINDS = ["static", "command", "contrast", "artifact", "monitor", "judge", "person", "service"] as const;
/**
 * How a verifier gets its answer:
 * `static` reads the diff only, no sandbox (scope, tests_not_weakened); `command` runs a command on the subject tree
 * (checks_pass); `contrast` runs a recipe on two trees and compares (fails_without_change, no_regression); `artifact`
 * drives the built product (behavior_observed); `monitor` checks an event feed or a trace; `judge`: a model reads and
 * answers (accepted_by_judge); `person`: a person answers (accepted_by_person); `service`: an outside system answers
 * (CI, a scanner).
 */
export type VerifierKind = (typeof VERIFIER_KINDS)[number];

/** What a verifier needs from the place it runs in; checked against the place before the verifier is planned. */
export type Capability = "git" | "exec" | "network" | "display" | "accessibility" | "screen_recording" | "docker";

export interface VerifierDescriptor {
  /** Unique: `<plugin>/<name>` for a plugin's verifier (`<name>` as declared in `contributes.verifiers`), bare for the
   *  kernel's own. */
  name: string;
  /** Part of every fingerprint. */
  version: string;
  kind: VerifierKind;
  /** What it can test. */
  claimKinds: ClaimKind[];
  needs: Capability[];
  /** The pipeline stage it runs in: 0 static, 1 command, 2 contrast, 3 artifact, 4 judge and service, 5 person. */
  stage: 0 | 1 | 2 | 3 | 4 | 5;
  /** false: its evidence is never reused by fingerprint. */
  hermetic: boolean;
  /** Verifiers of one lock class run one at a time (`heavy`, `desktop-e2e`); null: no lock. */
  lockClass: string | null;
  /** It waits, or answers inconclusive/environment, on a loaded host. */
  loadSensitive: boolean;
  /** A declared estimate, for ordering and budgets. */
  cost: { typicalMs: number; usd?: number };
  /** May it read the author's report and thread? */
  seesAuthorContext: boolean;
  /** Its starting maturity; the project's reliability record, when it has one, wins. */
  maturity: "experimental" | "soak" | "blocking";
}

/**
 * What a verifier reads of the run's pinned policy: a narrow, structural view. The kernel's policy type
 * (src/verification/policy-types.ts) has more fields and MUST stay assignable to this one: a field is added here only
 * when a verifier reads it.
 */
export interface VerifierPolicy {
  /** Globs of the project's test files. */
  testGlobs: string[];
  /** Globs no agent change may touch without a person (snapshots, baselines, the policy itself). */
  protected: string[];
  /** Project-wide path rules for `scope_respected`. */
  scope?: { allow?: string[]; deny?: string[] };
  /** Allowed narrowings of a check: check name → a pattern the narrowed command must match. */
  narrow?: Record<string, string>;
}

export interface Workspace {
  /** A real git checkout of `tree` in the run's place, prepared as agents' are. */
  checkout(tree: string, o?: { overlay?: Recipe["overlay"] }): Promise<{ path: string; dispose(): Promise<void> }>;
  /** Runs under the verifier's lock class, with the place's check environment. Output goes to the store. */
  exec(recipe: Recipe): Promise<{ code: number; stage?: "setup" | "deps"; timedOut: boolean; output: ArtifactRef; durationMs: number }>;
}

/** What a verifier writes of an evidence record. The kernel, not the verifier, fills `verifier`, `origin`, `subject`,
 *  `environment`, the ids, the start time and the seal: a verifier cannot claim to be the runner. */
export type EvidenceDraft = Omit<Evidence, "evidenceId" | "seal" | "runId" | "vfyId" | "verifier" | "origin" | "subject" | "environment" | "startedAt">;

export interface EvidenceWriter {
  artifact(name: string, data: Uint8Array | string, mediaType: string): Promise<ArtifactRef>;
  /** Writes one record; answers its evidence id. */
  record(e: EvidenceDraft): Promise<string>;
}

export interface VerifierContext {
  runId: string; vfyId: string;
  subject: Subject;
  /** Only claims of kinds the verifier declared. */
  claims: Claim[];
  /** The task text of the agent whose work this is. */
  task: Untrusted | null;
  acceptance: unknown;
  diff: { files: Array<{ path: string; status: "A" | "M" | "D" | "R"; added: number; removed: number }>; read(path: string, side: "base" | "head"): Promise<string | null> };
  /** The run's pinned policy, as far as a verifier reads it. */
  policy: VerifierPolicy;
  /** null for static, judge and person verifiers. */
  workspace: Workspace | null;
  evidence: EvidenceWriter;
  /** Records already written for this subject in this verification. */
  prior: Evidence[];
  signal: AbortSignal; deadline: string;
  /** At most 120 characters. */
  heartbeat(note: string): void;
}

export interface Verifier {
  describe(): VerifierDescriptor;
  /** Cheap and pure: does it have anything to say about these claims on this diff? */
  applies(ctx: Pick<VerifierContext, "claims" | "diff" | "task">): boolean;
  /** Does the work. Writes evidence through `ctx.evidence`; returns the ids. Never throws for a failed check. */
  run(ctx: VerifierContext): Promise<{ evidenceIds: string[] }>;
}

/** Who an evidence record's `origin` is, by its verifier's kind. */
export function originOf(kind: VerifierKind): Evidence["origin"] {
  return kind === "judge" ? "judge" : kind === "person" ? "person" : kind === "service" ? "service" : "runner";
}
