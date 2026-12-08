// The one glob matcher of the verification layer: the policy's `when.paths`, `testGlobs`, `protected` and `scope`
// all go through it. It is the runtime's own (`Bun.Glob`), as scripts/eval-context/deliver.ts uses it: `*` stays
// inside one path segment, `**` crosses them, `{a,b}` and `[ab]` work, and a leading dot is matched like any character.

const compiled = new Map<string, Bun.Glob>();

function glob(pattern: string): Bun.Glob {
	let g = compiled.get(pattern);
	if (!g) { g = new Bun.Glob(pattern); compiled.set(pattern, g); }
	return g;
}

/** A repository path as the globs see it: forward slashes, no leading "./". */
function normalize(path: string): string {
	return path.replaceAll("\\", "/").replace(/^(\.\/)+/, "");
}

/** Whether `path` (relative to the repository root) matches `pattern`. */
export function matchGlob(pattern: string, path: string): boolean {
	return glob(pattern).match(normalize(path));
}

/** Whether `path` matches at least one of `patterns`. No pattern matches nothing. */
export function matchAny(patterns: readonly string[], path: string): boolean {
	return patterns.some((p) => matchGlob(p, path));
}
