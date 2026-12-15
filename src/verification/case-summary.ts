import { createHash } from "node:crypto";
import type { Evidence } from "./store";
import type { CaseReport } from "./bun-recovery";

export type CaseSummary = { total: number; passed: number; failed: number; unanswered: number; resumedFiles: number; files: number };

/** Only called for the selected, sealed runner evidence. The seal binds the digest, not the bytes on disk. */
export function caseSummary(record: Evidence, read: (digest: string) => Uint8Array | null) {
	const artifact = record.artifacts.find(a => a.name === "cases.json");
	if (!artifact || artifact.kept !== "full") return null;
	try {
		const bytes = read(artifact.digest);
		if (!bytes || "sha256:" + createHash("sha256").update(bytes).digest("hex") !== artifact.digest) return null;
		const report: CaseReport = JSON.parse(new TextDecoder().decode(bytes));
		if (report.version !== 1 || !report.files.length) return null;
		const counts: CaseSummary = { files: report.files.length, resumedFiles: 0, total: 0, passed: 0, failed: 0, unanswered: 0 };
		let complete = report.status === "pass" && record.outcome === "pass";
		for (const file of report.files) {
			if (!file.teardown || file.exit !== 0 || file.status !== "pass" || file.reasons.length || !file.cases.length) complete = false;
			if (file.resumed) counts.resumedFiles++;
			for (const item of file.cases) {
				counts.total++;
				if (item.status === "pass") counts.passed++;
				else if (item.status === "fail") counts.failed++;
				else counts.unanswered++;
			}
		}
		return { counts, complete: complete && counts.passed === counts.total && counts.total > 0 };
	} catch { return null; }
}
