// The kernel's evidence writer (docs/specs/verification-layer/verifier-interface.md §3).
import type { ArtifactRef, Evidence, EvidenceStore } from "./store";

export type VerifierKind = "static" | "command" | "contrast" | "artifact" | "monitor" | "judge" | "person" | "service";
export interface WriterContext {
	runId: string;
	vfyId: string | null;
	verifier: { name: string; version: string; kind: VerifierKind | "exhibit" };
	subject: Evidence["subject"];
	environment: Evidence["environment"];
	now?: () => number;
}
export type EvidenceDraft = Omit<Evidence, "evidenceId" | "seal" | "runId" | "vfyId" | "verifier" | "origin" | "subject" | "environment" | "startedAt">;
export interface KernelEvidenceWriter {
	artifact(name: string, data: Uint8Array | string, mediaType: string): Promise<ArtifactRef>;
	record(e: EvidenceDraft): Promise<string>;
}

export function originOf(_kind: VerifierKind | "exhibit"): Evidence["origin"] {
	throw new Error("not implemented");
}
export function fingerprintOf(_of: { subject: { tree: string }; recipe: NonNullable<Evidence["recipe"]>; verifier: { name: string; version: string }; environment: { envId: string } }): string {
	throw new Error("not implemented");
}
export function evidenceWriter(_store: EvidenceStore, _ctx: WriterContext): KernelEvidenceWriter {
	throw new Error("not implemented");
}
