// `capcomd evidence list|show|cat|add` and what the evidence routes share with it (WP-05, the pilot cut;
// docs/specs/verification-layer/evidence-store.md §7).
import type { z } from "zod";
import type { ExhibitBody } from "../../api/contract";
import type { ArtifactRef, ArtifactSlice, Evidence, EvidenceStore } from "../../verification/store";
import type { KernelCommand } from "../groups/common";

/** The store the daemon's routes and the CLI both read. */
export function evidenceStore(): EvidenceStore { throw new Error("not implemented"); }
/** One page of a run's records, newest first. */
export function evidencePage(_records: Evidence[], _q: { fields?: string[]; limit?: number; cursor?: string }): { records: Array<Partial<Evidence>>; total: number; next: string | null } { throw new Error("not implemented"); }
/** A slice of a record's text artifact, within the bounds a caller may ask for. */
export function artifactSlice(_store: EvidenceStore, _artifact: ArtifactRef, _q: { from?: number; lines?: number; grep?: string; tail?: number }): ArtifactSlice | null { throw new Error("not implemented"); }
/** Stores an exhibit: an agent's record, whoever asks. */
export async function addExhibit(_store: EvidenceStore, _runId: string, _body: z.infer<typeof ExhibitBody>): Promise<Evidence> { throw new Error("not implemented"); }
/** `capcomd evidence` */
export const evidenceCommand: KernelCommand = async () => { throw new Error("not implemented"); };
