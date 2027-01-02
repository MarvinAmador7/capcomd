// Files that look like they hold a secret, by name: never in a first commit, never in the copy of a folder agents get.
import { readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";

/**
 * Why a file looks like it holds a secret (and must not go into a first commit), or null. Deliberately simple, by name:
 * `.env` and `.env.*` (but `.env.example`, `.env.sample`, `.env.template`), private keys (`*.pem`, `*.key`, `*.p12`,
 * `*.pfx`, `id_rsa`/`id_dsa`/`id_ecdsa`/`id_ed25519` without `.pub`), `.netrc`, `.git-credentials`, and an `.npmrc` that
 * holds an auth token (the only one read).
 */
export function secretReason(rel: string, root: string): string | null {
	const b = basename(rel);
	if (b === ".env" || (b.startsWith(".env.") && ![".env.example", ".env.sample", ".env.template"].includes(b))) return "an environment file, which usually holds secrets";
	if (/^id_(rsa|dsa|ecdsa|ed25519)(?!.*\.pub$)/.test(b)) return "an SSH private key";
	if (/\.(pem|key)$/i.test(b)) return "a private key or certificate";
	if (/\.(p12|pfx)$/i.test(b)) return "a certificate bundle with its private key";
	if (b === ".netrc" || b === ".git-credentials") return "saved login credentials";
	if (b === ".npmrc") {
		try {
			const f = join(root, rel);
			if (statSync(f).size <= 256 << 10 && /_auth(Token)?\s*=/.test(readFileSync(f, "utf8"))) return "an npm config with an auth token";
		} catch { /* unreadable: not read */ }
	}
	return null;
}

