// The kernel's evidence writer: what a verifier writes
// through, with the fields a verifier may not choose (run, verification, verifier, origin, subject, environment,
// start time, id and seal) filled here, whatever the caller passed. The verifier-facing wrapper is the pipeline's.
import { createHash } from "crypto";
import { EvidenceStoreError, type ArtifactRef, type Evidence, type EvidenceStore } from "./store";

/** A verifier descriptor's `kind` (verifier-interface.md §2). */
export type VerifierKind = "static" | "command" | "contrast" | "artifact" | "monitor" | "judge" | "person" | "service";
export interface WriterContext {
	runId: string;
	vfyId: string | null;
	/** `kind` decides the record's origin and is not stored. `exhibit`: something an agent added (origin `agent`). */
	verifier: { name: string; version: string; kind: VerifierKind | "exhibit" };
	/** The agent that adds an exhibit, from its token. */
	agentId?: string;
	subject: Evidence["subject"];
	environment: Evidence["environment"];
	/** The clock (ms); a record's `startedAt` is the time it is written less its `durationMs`. */
	now?: () => number;
}
export type EvidenceDraft = Omit<Evidence, "evidenceId" | "seal" | "runId" | "vfyId" | "verifier" | "origin" | "agentId" | "subject" | "environment" | "startedAt">;
export interface KernelEvidenceWriter {
	/** Stores an artifact. Refused (`verification_full`, `run_full`) once the verification's or the run's artifacts reach their bound. */
	artifact(name: string, data: Uint8Array | string, mediaType: string): Promise<ArtifactRef>;
	/** Writes one record and returns its evidenceId. `invalid_result` for one the contract refuses. */
	record(e: EvidenceDraft): Promise<string>;
}

/** Who produced a record, from the verifier's kind: a verifier cannot claim to be the runner. */
export function originOf(kind: VerifierKind | "exhibit"): Evidence["origin"] {
	return kind === "judge" || kind === "person" || kind === "service" ? kind : kind === "exhibit" ? "agent" : "runner";
}

/** evidence-store.md §6: what makes two attempts the same one (the tree, the recipe, the verifier and the place). */
export function fingerprintOf(of: { subject: { tree: string }; recipe: NonNullable<Evidence["recipe"]>; verifier: { name: string; version: string }; environment: { envId: string } }): string {
	const { command, cwd, overlay } = of.recipe;
	const parts = [of.subject.tree, command, cwd, overlay ? { fromTree: overlay.fromTree, paths: overlay.paths } : null, of.verifier.name, of.verifier.version, of.environment.envId];
	return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function evidenceWriter(store: EvidenceStore, ctx: WriterContext): KernelEvidenceWriter {
	const verifier = { name: ctx.verifier.name, version: ctx.verifier.version };
	const origin = originOf(ctx.verifier.kind);
	// Artifacts stored through this writer and not yet in a record: they count against the bounds too.
	const pending = new Set<string>();
	/** The bytes on disk of the artifacts these records and the pending ones name, each blob once. */
	const used = (records: Evidence[]) => {
		const digests = new Set([...pending, ...records.flatMap((r) => r.artifacts.map((a) => a.digest))]);
		let bytes = 0;
		for (const d of digests) bytes += store.blobBytes(d);
		return bytes;
	};
	return {
		async artifact(name, data, mediaType) {
			// What it will take at most: a text artifact over the bound is cut to it, a binary one refused by the store.
			const size = Math.min(typeof data === "string" ? Buffer.byteLength(data) : data.byteLength, store.limits.artifactBytes);
			const records = store.listRecords(ctx.runId);
			if (used(records) + size > store.limits.runBytes) throw new EvidenceStoreError("run_full", `the run's artifacts are at their bound (${store.limits.runBytes} bytes): ${name} (${size} bytes) was not stored`);
			if (used(records.filter((r) => r.vfyId === ctx.vfyId)) + size > store.limits.verificationBytes) throw new EvidenceStoreError("verification_full", `the verification's artifacts are at their bound (${store.limits.verificationBytes} bytes): ${name} (${size} bytes) was not stored`);
			const ref = store.putArtifact(name, data, mediaType);
			pending.add(ref.digest);
			return ref;
		},
		async record(e) {
			const startedAt = new Date((ctx.now?.() ?? Date.now()) - (Number.isFinite(e.durationMs) ? e.durationMs : 0)).toISOString();
			const fingerprint = e.fingerprint ?? (e.recipe ? fingerprintOf({ subject: ctx.subject, recipe: e.recipe, verifier, environment: ctx.environment }) : null);
			const stored = store.putRecord({ ...e, fingerprint, runId: ctx.runId, vfyId: ctx.vfyId, verifier, origin, ...(ctx.agentId ? { agentId: ctx.agentId } : {}), subject: ctx.subject, environment: ctx.environment, startedAt });
			for (const a of stored.artifacts) pending.delete(a.digest);
			return stored.evidenceId;
		},
	};
}
