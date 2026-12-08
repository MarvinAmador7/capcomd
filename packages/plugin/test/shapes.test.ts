// Spec §3: the package's harness.v1 mirrors are assignable from the kernel's zod schemas (src/api/contract.ts), so a
// contract change that breaks a hook payload fails typecheck here. Compile-time only; the one runtime test keeps bun
// from reporting an empty file.
import { expect, test } from "bun:test";
import type { z } from "zod";
import type { Agent as AgentSchema, AgentStatus as AgentStatusSchema, ApprovalKind as ApprovalKindSchema, ApprovalStatus as ApprovalStatusSchema, ArtifactRef as ArtifactRefSchema, Cause as CauseSchema, Claim as ClaimSchema, ClaimKind as ClaimKindSchema, ClaimVerdict as ClaimVerdictSchema, Decision as DecisionSchema, Evidence as EvidenceSchema, EvidenceOutcome as EvidenceOutcomeSchema, Recipe as RecipeSchema, Run as RunSchema, Strength as StrengthSchema, Subject as SubjectSchema, Verification as VerificationSchema, VerificationDecision as VerificationDecisionSchema } from "../../../src/api/contract";
import type { HarnessEvent } from "../../../src/api/envelope";
import type { ClientScope } from "../../../src/api/clients";
import type { HarnessEventEnvelope } from "../src/context";
import type { PluginScope } from "../src/manifest";
import type { Agent, AgentStatus, ApprovalKind, ApprovalStatus, ArtifactRef, Cause, Claim, ClaimKind, ClaimVerdict, Decision, Evidence, EvidenceOutcome, Recipe, Run, Strength, Subject, Verification, VerificationDecision } from "../src/shapes";

type Assignable<From, To> = From extends To ? true : never;

// Each `true` fails to compile when the contract stops satisfying the mirror.
const _run: Assignable<z.infer<typeof RunSchema>, Run> = true;
const _agent: Assignable<z.infer<typeof AgentSchema>, Agent> = true;
const _agentStatus: Assignable<z.infer<typeof AgentStatusSchema>, AgentStatus> = true;
const _approvalKind: Assignable<z.infer<typeof ApprovalKindSchema>, ApprovalKind> = true;
const _approvalStatus: Assignable<z.infer<typeof ApprovalStatusSchema>, ApprovalStatus> = true;
const _decision: Assignable<z.infer<typeof DecisionSchema>, Decision> = true;
const _envelope: Assignable<HarnessEvent, HarnessEventEnvelope> = true;
// A plugin's scopes are a subset of the client scopes, and never `approve`.
const _scopes: Assignable<PluginScope, Exclude<ClientScope, "approve">> = true;
// The verification layer's shapes (ADR-030), both ways: the mirror and the schema say the same.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const _verification: Assignable<z.infer<typeof VerificationSchema>, Verification> = true;
const _layer: [
  Same<z.infer<typeof SubjectSchema>, Subject>, Same<z.infer<typeof ClaimKindSchema>, ClaimKind>, Same<z.infer<typeof ClaimSchema>, Claim>,
  Same<z.infer<typeof EvidenceOutcomeSchema>, EvidenceOutcome>, Same<z.infer<typeof CauseSchema>, Cause>, Same<z.infer<typeof StrengthSchema>, Strength>,
  Same<z.infer<typeof RecipeSchema>, Recipe>, Same<z.infer<typeof ArtifactRefSchema>, ArtifactRef>, Same<z.infer<typeof EvidenceSchema>, Evidence>,
  Same<z.infer<typeof ClaimVerdictSchema>, ClaimVerdict>, Same<z.infer<typeof VerificationDecisionSchema>, VerificationDecision>,
] = [true, true, true, true, true, true, true, true, true, true, true];

test("harness.v1 mirrors compile", () => {
  expect([_run, _agent, _agentStatus, _approvalKind, _approvalStatus, _decision, _envelope, _scopes, _verification, ..._layer].every(Boolean)).toBe(true);
});
