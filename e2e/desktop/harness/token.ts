// How the app gets its token. This is the ONE module that knows. The harness never touches the Keychain: a test copy of
// the app is launched with `-capcomd.tokenPath <file>` (PR #329's override), so it reads the token from a 0600 file in
// the session directory and never reads or writes the Keychain or ~/.capcomd/app-token.
//
// Open point to confirm against #329 when it merges: the file's FORMAT. The harness writes the bare token followed by a
// newline. If #329's reader wants something else (JSON, no newline), change `tokenFileText` and nothing else.
// To go back to another mechanism (the Keychain, an env var), replace this module: `launchArguments()` and the
// harness call only the four functions below.
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";

/** The UserDefaults key (a `-capcomd.tokenPath <file>` launch argument) the app reads its token file from. */
export const TOKEN_ARG = "capcomd.tokenPath";

export const tokenFileText = (token: string): string => `${token}\n`;

export function writeTokenFile(path: string, token: string): void {
  writeFileSync(path, tokenFileText(token), { mode: 0o600 });
  chmodSync(path, 0o600);
}

export function readTokenFile(path: string): string | null {
  try { return readFileSync(path, "utf8").trim() || null; } catch { return null; }
}

/** Launch arguments that point the app at the token. */
export const tokenLaunchArguments = (path: string): Record<string, string> => ({ [TOKEN_ARG]: path });

/** Delete the file; true when it is gone afterwards. */
export function removeTokenFile(path: string): boolean {
  rmSync(path, { force: true });
  return !existsSync(path);
}
