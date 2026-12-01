// Connect boxd for the mocks (capability `sandboxes.connect`; the app's Settings > Accounts > Cloud card,
// design/ConnectBoxd.dc.html): GET/POST/DELETE /v1/sandboxes/boxd/connect, POST …/connect/cancel and PUT
// /v1/sandboxes/boxd/key. Shapes as the daemon's (the daemon side is its own PR; follow it where they differ).
//
//   CONNECT=<state>     the state the daemon starts in: idle (the default when set), needs-install, installing,
//                       waiting-for-signin, choose-org, making-key, connected, failed.
//   CONNECT_STEP_MS=<n> a moving state (installing, waiting-for-signin, making-key) moves on by itself after n ms; 0 (the
//                       default) holds it, so a screenshot or a test can look at it. A click (POST) always moves it.
//   CONNECT_ORGS=<n>    how many orgs the signed-in person has (default 2: the pop-up shows; 1 skips it).
//   CONNECT_FAIL=<step> the next run of the flow fails at install, signin or key; the next Try again goes through.
//   CONNECT_STORED=<where> where a connected key lives: keychain (default), file, environment or machine; the last two
//                       can't be disconnected (409).
//   With a connected state the scene's boxd key is on, so run-options list Cloud as usable; Disconnect turns it off.
import type { SettingsScene } from "./settings";

type State = "idle" | "needs-install" | "installing" | "waiting-for-signin" | "choose-org" | "making-key" | "connected" | "failed";
export type ConnectScene = {
  state: State;
  cli: { installed: boolean; loggedIn: boolean };
  orgs: { id: string; name: string }[];
  org: string | null;
  stepMs: number;
  failAt: string | null;
  failed: { reason: string; step: string } | null;
  stored: "keychain" | "file" | "environment" | "machine";
  keyName: string;
  user: string;
  timer: ReturnType<typeof setTimeout> | null;
};

const STATES: State[] = ["idle", "needs-install", "installing", "waiting-for-signin", "choose-org", "making-key", "connected", "failed"];
const ORGS = [{ id: "org_acme", name: "Acme" }, { id: "org_side", name: "Side projects" }, { id: "org_lab", name: "Lab" }];
const FAILS: Record<string, string> = {
  install: "The boxd tool could not be downloaded. Check your network and try again.",
  signin: "The browser window was closed, or sign-in took longer than 5 minutes.",
  key: "boxd refused to make a key: this org's key limit is reached. Delete one in boxd, or pick another org.",
};

export function connectScene(): ConnectScene | null {
  const initial = process.env.CONNECT;
  if (!initial) return null;
  if (!STATES.includes(initial as State)) throw new Error(`unknown CONNECT ${initial}; one of ${STATES.join(", ")}`);
  const state = initial as State;
  const orgs = ORGS.slice(0, Math.max(1, Math.min(3, Number(process.env.CONNECT_ORGS ?? 2))));
  const failAt = process.env.CONNECT_FAIL ?? null;
  const c: ConnectScene = {
    state, orgs, org: state === "connected" || state === "making-key" ? orgs[0].name : null, stepMs: Number(process.env.CONNECT_STEP_MS ?? 0),
    cli: { installed: state !== "needs-install" && state !== "installing", loggedIn: ["choose-org", "making-key", "connected"].includes(state) },
    failAt, failed: state === "failed" ? { reason: FAILS[failAt ?? "signin"] ?? FAILS.signin, step: failAt ?? "signin" } : null,
    stored: (process.env.CONNECT_STORED as ConnectScene["stored"]) ?? "keychain", keyName: "capcomd-mbp", user: "marvin", timer: null,
  };
  return c;
}

export const connectBody = (c: ConnectScene) => {
  switch (c.state) {
    case "idle": return { state: c.state, cli: c.cli };
    case "needs-install": case "installing": return { state: c.state };
    case "waiting-for-signin": return { state: c.state, url: "https://boxd.sh/cli/login" };
    case "choose-org": return { state: c.state, orgs: c.orgs };
    case "making-key": return { state: c.state, keyName: c.keyName, org: c.org };
    case "connected": return { state: c.state, user: c.user, org: c.org, keyName: c.keyName, storedIn: c.stored };
    case "failed": return { state: c.state, ...c.failed };
  }
};

const json = (c: ConnectScene) => Response.json(connectBody(c));
const fail = (status: number, code: string, message: string) => Response.json({ code, message }, { status });

/** Moves the flow to `state`; a moving state moves on by itself when CONNECT_STEP_MS says so. */
function enter(c: ConnectScene, s: SettingsScene, state: State) {
  if (c.timer) { clearTimeout(c.timer); c.timer = null; }
  c.state = state;
  if (state === "connected") s.boxdKey = true;
  if (c.stepMs > 0 && (state === "installing" || state === "waiting-for-signin" || state === "making-key")) c.timer = setTimeout(() => advance(c, s), c.stepMs);
}
const failAtStep = (c: ConnectScene, step: string) => {
  if (c.failAt !== step) return false;
  c.failAt = null; // the next try goes through
  c.failed = { reason: FAILS[step], step };
  return true;
};
/** After sign-in: the pop-up when there are several orgs and none is chosen, else the key. */
function afterSignIn(c: ConnectScene, s: SettingsScene) {
  c.cli.loggedIn = true;
  if (c.orgs.length > 1 && !c.org) enter(c, s, "choose-org"); else { c.org ??= c.orgs[0].name; enter(c, s, "making-key"); }
}
function advance(c: ConnectScene, s: SettingsScene) {
  c.timer = null;
  if (c.state === "installing") {
    if (failAtStep(c, "install")) return enter(c, s, "failed");
    c.cli.installed = true; return c.cli.loggedIn ? afterSignIn(c, s) : enter(c, s, "waiting-for-signin");
  }
  if (c.state === "waiting-for-signin") { if (failAtStep(c, "signin")) return enter(c, s, "failed"); return afterSignIn(c, s); }
  if (c.state === "making-key") { if (failAtStep(c, "key")) return enter(c, s, "failed"); return enter(c, s, "connected"); }
}

export const isConnectPath = (path: string) => path === "/v1/sandboxes/boxd/connect" || path === "/v1/sandboxes/boxd/connect/cancel" || path === "/v1/sandboxes/boxd/key";

/** The connect routes (see isConnectPath); a method they don't have is 405. */
export async function connectRoute(path: string, s: SettingsScene, req: Request): Promise<Response> {
  const c = s.connect!;
  if (req.method === "GET" && path === "/v1/sandboxes/boxd/connect") return json(c);
  if (!s.scopes.includes("configure")) return fail(403, "forbidden", "token lacks the configure scope");
  const body: any = req.method === "GET" ? null : await req.json().catch(() => ({}));
  if (path === "/v1/sandboxes/boxd/key" && req.method !== "PUT") return fail(405, "method_not_allowed", "no such route");
  if (path === "/v1/sandboxes/boxd/key") {
    const key = typeof body?.key === "string" ? body.key.trim() : "";
    if (!key.startsWith("bxd_")) return fail(422, "invalid", "boxd didn't accept that key: it should start with bxd_. Copy the whole key and try again.");
    if (c.timer) { clearTimeout(c.timer); c.timer = null; }
    c.stored = "keychain"; c.keyName = "pasted key"; c.org ??= c.orgs[0].name;
    enter(c, s, "connected"); return json(c);
  }
  if (path === "/v1/sandboxes/boxd/connect/cancel" && req.method === "POST") {
    if (c.state !== "connected") enter(c, s, "idle");
    return json(c);
  }
  if (path !== "/v1/sandboxes/boxd/connect") return fail(405, "method_not_allowed", "no such route");
  if (req.method === "DELETE") {
    if (c.state !== "connected") return json(c);
    if (c.stored === "environment" || c.stored === "machine") return fail(409, "conflict", c.stored === "environment" ? "The key comes from capcomd's environment, so capcomd can't forget it." : "The key is this boxd machine's own, so capcomd can't forget it.");
    s.boxdKey = false; c.org = null; c.cli.loggedIn = c.cli.loggedIn && !body?.revoke; enter(c, s, "idle");
    return json(c);
  }
  if (req.method !== "POST") return fail(405, "method_not_allowed", "no such route");
  switch (c.state) {
    case "idle": case "failed":
      c.failed = null;
      if (!c.cli.installed) return json((enter(c, s, body?.installCli ? "installing" : "needs-install"), c));
      return json((c.cli.loggedIn ? afterSignIn(c, s) : enter(c, s, "waiting-for-signin"), c));
    case "needs-install": if (body?.installCli) enter(c, s, "installing"); return json(c);
    case "choose-org": {
      const org = c.orgs.find(o => o.id === body?.org);
      if (!org) return fail(422, "invalid", "org: pick one of the orgs listed");
      c.org = org.name; enter(c, s, "making-key"); return json(c);
    }
    default: return json(c); // moving or connected: nothing to start
  }
}
