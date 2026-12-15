// A fake `boxd` command-line tool for Connect boxd's tests: no account, no network, no real key. Its behaviour is set by
// small files in its folder (the fake reads them on every call), and every call is appended to calls.log.
//   installed   the tool exists (the installer script the tests hand the daemon copies it to bin/boxd)
//   logged-in   `boxd auth --json` shows a user; `boxd auth login` creates it
//   orgs        one (default: Alpha, active) | multi (Alpha and Beta, none active) | multi-active (Beta active) | none |
//               stale (the sign-in on file has expired: like the real tool, `auth --json` then starts a sign-in)
//   login       ok (default) | fail | hang (prints the page, then waits; its pid is in login.pid)
//   mint        ok (default) | fail | exists-once | bad (a key boxd then rejects) | leak (fails, printing a key)
//   rm          ok (default) | fail
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = (dir: string) => `#!/bin/sh
D=${JSON.stringify(dir)}
echo "$*" >> "$D/calls.log"
mode() { if [ -f "$D/$1" ]; then cat "$D/$1"; else echo "$2"; fi; }
case "$1 $2" in
"auth --json")
  echo "  A new version of boxd is available (v9.9.9)." >&2
  # The real tool with no sign-in doesn't just say so: it starts one (checked 2026-12-01). A status check must never run this.
  [ -f "$D/logged-in" ] || { echo "Not logged in. Let's fix that." >&2; echo "started a sign-in" >> "$D/signins.log"; exit 1; }
  case "$(mode orgs one)" in
    stale) echo "Not logged in. Let's fix that." >&2; printf '\n  Opened your browser to sign in. If nothing appeared, use this URL:\n\n  https://app.boxd.sh/?session=stale-session\n\n' >&2; sleep 0.2; exit 1 ;;
    multi) echo '{"active_org":null,"display_name":"Dev","orgs":[{"active":false,"id":"org-a","name":"Alpha"},{"active":false,"id":"org-b","name":"Beta"}],"user_id":"usr_1"}' ;;
    multi-active) echo '{"active_org":"org-b","display_name":"Dev","orgs":[{"active":false,"id":"org-a","name":"Alpha"},{"active":true,"id":"org-b","name":"Beta"}],"user_id":"usr_1"}' ;;
    none) echo '{"active_org":null,"display_name":"Dev","orgs":[],"user_id":"usr_1"}' ;;
    *) echo '{"active_org":null,"display_name":"Dev","orgs":[{"active":true,"id":"org-a","name":"Alpha"}],"user_id":"usr_1"}' ;;
  esac ;;
"auth login")
  echo "see https://evil.example.com/steal for help" >&2
  printf '\\n  Opened your browser to sign in. If nothing appeared, use this URL:\\n\\n  https://app.boxd.sh/?session=test-session\\n\\n  Waiting for confirmation...\\n' >&2
  case "$(mode login ok)" in
    fail) echo "error: sign-in was denied" >&2; exit 1 ;;
    hang) echo $$ > "$D/login.pid.tmp"; mv "$D/login.pid.tmp" "$D/login.pid"; exec sleep 30 ;;
    *) sleep 0.3; touch "$D/logged-in" ;;
  esac ;;
"auth keys")
  case "$3" in
    create)
      case "$(mode mint ok)" in
        fail) echo "error: quota exceeded" >&2; exit 1 ;;
        leak) echo "error: could not make bxd_supersecret999 for you" >&2; exit 1 ;;
        exists-once) if [ ! -f "$D/mint-tried" ]; then touch "$D/mint-tried"; echo "error: a key named $4 already exists" >&2; exit 1; fi ;;
        bad) echo '{"id":"key_1","api_key":"bxd_bad_key"}'; exit 0 ;;
      esac
      sleep 0.1
      echo "{\\"id\\":\\"key_1\\",\\"api_key\\":\\"bxd_made_$4\\"}" ;;
    rm|remove) [ "$(mode rm ok)" = fail ] && { echo "error: not signed in" >&2; exit 1; }; exit 0 ;;
  esac ;;
*) exit 2 ;;
esac
`;

export interface FakeBoxd {
	dir: string;
	/** The path the daemon runs (CAPCOMD_BOXD_CLI): missing until the installer runs, unless created `installed`. */
	bin: string;
	/** The installer script boxd.sh would serve: it puts the fake at `bin` (taking a moment, so a test can see `installing`). */
	installer: string;
	set(file: string, value: string): void;
	clear(file: string): void;
	has(file: string): boolean;
	calls(): string[];
	cleanup(): void;
}

export function fakeBoxd(o: { installed?: boolean; loggedIn?: boolean } = {}): FakeBoxd {
	const dir = mkdtempSync(join(tmpdir(), "capcomd-fakeboxd-"));
	const src = join(dir, "src-boxd"), bin = join(dir, "bin", "boxd");
	writeFileSync(src, SCRIPT(dir));
	chmodSync(src, 0o755);
	if (o.installed !== false) { mkdirSync(join(dir, "bin"), { recursive: true }); writeFileSync(bin, SCRIPT(dir)); chmodSync(bin, 0o755); }
	if (o.loggedIn) writeFileSync(join(dir, "logged-in"), "");
	return {
		dir, bin,
		installer: `#!/bin/sh\nset -e\nsleep 0.15\nmkdir -p ${JSON.stringify(join(dir, "bin"))}\ncp ${JSON.stringify(src)} ${JSON.stringify(bin)}\nchmod +x ${JSON.stringify(bin)}\n`,
		set: (f, v) => writeFileSync(join(dir, f), v),
		clear: (f) => rmSync(join(dir, f), { force: true }),
		has: (f) => existsSync(join(dir, f)),
		calls: () => (existsSync(join(dir, "calls.log")) ? readFileSync(join(dir, "calls.log"), "utf8").split("\n").filter(Boolean) : []),
		cleanup: () => rmSync(dir, { recursive: true, force: true }),
	};
}
