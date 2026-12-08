// The one glob matcher of the verification layer (WP-03). Stub: the red commit.

/** Whether `path` (relative to the repository root) matches `pattern`. */
export function matchGlob(_pattern: string, _path: string): boolean {
	throw new Error("not implemented");
}

/** Whether `path` matches at least one of `patterns`. No pattern matches nothing. */
export function matchAny(_patterns: readonly string[], _path: string): boolean {
	throw new Error("not implemented");
}
