// The evidence store (docs/specs/verification-layer/evidence-store.md §2-6).
import type { z } from "zod";
import type { ArtifactRef as ArtifactRefSchema, Evidence as EvidenceSchema } from "../api/contract";
import type { StoreLimits } from "./store-limits";

export type Evidence = z.infer<typeof EvidenceSchema>;
export type ArtifactRef = z.infer<typeof ArtifactRefSchema>;

export class EvidenceStoreError extends Error {
	constructor(readonly code: string, message: string) { super(message); this.name = "EvidenceStoreError"; }
}

export interface ArtifactSlice { lines: Array<{ n: number; text: string }>; total: number; matched: number; truncated: boolean }
export interface StoreUsage { bytes: number; blobs: number; runs: number; oldest: string | null }
export interface SweepResult { removed: number; freedBytes: number; runs: string[] }
export interface EvidenceStore {
	readonly dir: string;
	readonly limits: StoreLimits;
	putArtifact(name: string, data: Uint8Array | string, mediaType: string): ArtifactRef;
	putRecord(record: Omit<Evidence, "evidenceId" | "seal">): Evidence;
	getRecord(runId: string, evidenceId: string): Evidence | null;
	listRecords(runId: string, filter?: { vfyId?: string; claimId?: string; outcome?: Evidence["outcome"] }): Evidence[];
	readArtifact(digest: string, o: { from?: number; lines?: number; grep?: string; tail?: number }): ArtifactSlice | null;
	readBlob(digest: string): Uint8Array | null;
	blobBytes(digest: string): number;
	seal(record: Omit<Evidence, "seal"> & { seal?: string }): string;
	verifySeal(record: Evidence): boolean;
	sweep(now: number, endedAt?: (runId: string) => number | null): SweepResult;
	usage(): StoreUsage;
}

export function openStore(_stateDir: string, _o: { limits?: Partial<StoreLimits>; redact?: (text: string) => string } = {}): EvidenceStore {
	throw new Error("not implemented");
}
export function excerptOf(_text: string, _pattern?: RegExp): string {
	throw new Error("not implemented");
}
export function formatUsage(_u: StoreUsage): string {
	throw new Error("not implemented");
}
