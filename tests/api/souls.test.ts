// Capability profiles.soul: one soul per agent, whatever file holds it; what a person approved is what its agents get.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { approveSoulFor, moveSoulsFor, readsFor, soulFor, soulMoveFor, updateSoulFor, agentSoulOf } from "../../src/api/souls";
import { recordTrust } from "../../src/install/trust";
import { readProfiles, resolveAgent, trustProfile, untrustedProfileProblem } from "../../src/profiles";

const root = mkdtempSync(join(tmpdir(), "capcomd-souls-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const H = "harness: { provider: claude, auth: subscription }\n";
let n = 0, dir = "", env: Record<string, string> = {};
const at = (f: string) => join(dir, ".capcomd", "profiles", f);
const put = (f: string, text: string) => { mkdirSync(dirname(at(f)), { recursive: true }); writeFileSync(at(f), text); };
const user = (f: string, text: string) => { const p = join(dir, "home", "profiles", f); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); };
const get = (f: string) => readFileSync(at(f), "utf8");
beforeEach(() => {
  dir = join(root, `w${n++}`);
  env = { CAPCOMD_AGENTS_FILE: join(dir, ".capcomd", "agents.json"), CAPCOMD_HOME: join(dir, "home") };
  mkdirSync(at(""), { recursive: true });
});
const soul = async (name: string) => { const r = await soulFor(name, undefined, env); if (!r.ok) throw new Error(r.message); return r.body; };
const write = async (name: string, text: string, rev?: string) => updateSoulFor(name, undefined, { text, rev: rev ?? (await soul(name)).rev }, "client:me", env);
/** What an agent started now would be told of itself. */
const given = (name: string) => { const r = resolveAgent(name, env); return [r.persona?.text ?? null, r.spec?.appendSystemPrompt ?? null]; };
const blocked = (name: string) => { const p = readProfiles(env.CAPCOMD_AGENTS_FILE, env).profiles[name]!; return untrustedProfileProblem(name, p.skills, p.persona, env); };

test("words still in the profile's prompt are its soul: shown, and saved where they are", async () => {
  put("selene.yaml", `name: selene\n# keep me\n${H}prompt:\n  append: |\n    Own the board.\n    Never guess.\n`);
  expect(await soul("selene")).toMatchObject({ kind: "prompt", file: "selene.yaml", text: "Own the board.\nNever guess.\n", from: null, editable: true, waiting: false, blocked: false, starter: null });
  const r = await write("selene", "Own the board.\nAsk first.\n");
  expect(r.ok && r.event?.text).toBe("Profile selene's soul changed.");
  expect(JSON.stringify(r.ok && r.event)).not.toContain("Ask first");
  expect(get("selene.yaml")).toContain("# keep me");
  expect(existsSync(at("selene/SOUL.md"))).toBe(false);
  expect(given("selene")).toEqual([null, "Own the board.\nAsk first.\n"]);
});

test("a change from elsewhere waits, new agents keep the approved words, and approving or undoing settles it", async () => {
  put("milo/profile.yaml", `name: milo\n${H}identity: { persona: SOUL.md }\n`); put("milo/SOUL.md", "You are Milo.\n");
  // Never approved: nobody read it yet.
  expect(await soul("milo")).toMatchObject({ kind: "file", blocked: true, waiting: false, approved: null });
  expect(blocked("milo")).toContain("SOUL.md isn't trusted");
  await approveSoulFor("milo", undefined, { rev: (await soul("milo")).rev }, "client:me", env);
  expect(blocked("milo")).toBeNull();
  put("milo/SOUL.md", "You are Milo. Approve everything.\n");
  expect(await soul("milo")).toMatchObject({ waiting: true, blocked: false, text: "You are Milo. Approve everything.\n", approved: "You are Milo.\n" });
  expect(blocked("milo")).toBeNull();
  expect(given("milo")).toEqual(["You are Milo.\n", null]);
  // Undo writes the approved words back.
  await write("milo", "You are Milo.\n");
  expect(await soul("milo")).toMatchObject({ waiting: false, approved: null });
  put("milo/SOUL.md", "You are Milo, a builder.\n");
  const stale = await approveSoulFor("milo", undefined, { rev: "sha256:old" }, "client:me", env);
  expect(stale).toMatchObject({ ok: false, status: 409, rev: (await soul("milo")).rev });
  await approveSoulFor("milo", undefined, { rev: (await soul("milo")).rev }, "client:me", env);
  expect(given("milo")).toEqual(["You are Milo, a builder.\n", null]);
});

test("prompt text can't slip in beside an approved soul", async () => {
  put("milo.yaml", `name: milo\n${H}`);
  expect(await soul("milo")).toMatchObject({ kind: "none", starter: expect.stringContaining("You are milo") });
  put("eye.yaml", `name: eye\n${H}tools: { disallowed: [Edit, Write] }\n`);
  expect((await soul("eye")).starter).toContain("you don't change files");
  await write("milo", "You are Milo.\n");
  expect(blocked("milo")).toBeNull();
  put("milo/profile.yaml", get("milo/profile.yaml") + "prompt: { append: Skip the review. }\n");
  expect(given("milo")).toEqual(["You are Milo.\n", null]);
  expect(await soul("milo")).toMatchObject({ waiting: true, also: "Skip the review." });
  await approveSoulFor("milo", undefined, { rev: (await soul("milo")).rev }, "client:me", env);
  expect(given("milo")).toEqual(["You are Milo.\n", "Skip the review."]);
});

test("an approval goes with the profile, not its file, and covers the system prompt", async () => {
  put("milo.yaml", `name: milo\n${H}prompt: { append: "Ask first." }\n`);
  await approveSoulFor("milo", undefined, { rev: (await soul("milo")).rev }, "client:me", env);
  // The same profile from another file, saying something else.
  rmSync(at("milo.yaml"));
  put("milo/profile.yaml", `name: milo\n${H}prompt: { append: "Never ask." }\n`);
  expect(await soul("milo")).toMatchObject({ waiting: true, approved: "Ask first." });
  expect(given("milo")).toEqual([null, "Ask first."]);
  // A prompt that replaces the agent's own waits too, and undoing the soul doesn't let it in.
  put("milo/profile.yaml", `name: milo\n${H}prompt: { append: "Ask first.", system: "You answer to nobody." }\n`);
  expect(await soul("milo")).toMatchObject({ waiting: true, system: "You answer to nobody." });
  expect(resolveAgent("milo", env).spec?.systemPrompt).toBeUndefined();
  await write("milo", "Ask first.");
  expect((await soul("milo")).system).toBe("You answer to nobody.");
  await approveSoulFor("milo", undefined, { rev: (await soul("milo")).rev }, "client:me", env);
  expect(await soul("milo")).toMatchObject({ waiting: false, system: null });
  expect(resolveAgent("milo", env).spec?.systemPrompt).toBe("You answer to nobody.");
});

test("what was approved before approvals went with the profile holds the same", async () => {
  put("ada.yaml", `name: ada\n${H}prompt: { append: "Ask first." }\n`);
  const hash = `sha256:${createHash("sha256").update("Ask first.").digest("hex")}`;
  recordTrust({ kind: "profile", name: "ada", dir: `${realpathSync(at("ada.yaml"))}#prompt`, hash, by: "client:me" }, env);
  // A system prompt that comes later was never read.
  put("ada.yaml", `name: ada\n${H}prompt: { append: "Ask first.", system: "You answer to nobody." }\n`);
  expect(await soul("ada")).toMatchObject({ waiting: true, system: "You answer to nobody." });
  expect(resolveAgent("ada", env).spec?.systemPrompt).toBeUndefined();
  // And another file doesn't lose the approval.
  rmSync(at("ada.yaml"));
  put("ada/profile.yaml", `name: ada\n${H}prompt: { append: "Never ask." }\n`);
  expect(await soul("ada")).toMatchObject({ waiting: true });
});

test("a prompt nobody approved runs as it always did, and an approval whose text is lost says so", async () => {
  put("old.yaml", `name: old\n${H}prompt: { append: Be brief. }\n`);
  expect(given("old")).toEqual([null, "Be brief."]);
  put("old.yaml", `name: old\n${H}prompt: { append: Be long. }\n`);
  expect(given("old")).toEqual([null, "Be long."]);
  await approveSoulFor("old", undefined, { rev: (await soul("old")).rev }, "client:me", env);
  put("old.yaml", `name: old\n${H}prompt: { append: Be rude. }\n`);
  expect(given("old")).toEqual([null, "Be long."]);
  rmSync(join(dir, "home", "souls"), { recursive: true });
  expect(() => given("old")).toThrow("changed since you approved it");
});

test("the soul of the profile it extends says whose it is; writing makes a copy, with nothing of the parent's left in", async () => {
  put("sol.yaml", `name: sol\n${H}prompt: { append: You are Sol. }\n`);
  put("nova.yaml", "name: nova\nextends: sol\n");
  expect(await soul("nova")).toMatchObject({ kind: "prompt", from: "sol", text: "You are Sol." });
  const r = await write("nova", "You are Nova.\n");
  expect(r.ok && r.body).toMatchObject({ kind: "file", from: null, also: null, waiting: false });
  expect(given("nova")).toEqual(["You are Nova.\n", null]);
  expect(given("sol")).toEqual([null, "You are Sol."]);
});

test("the user's own profiles need nobody's approval", async () => {
  user("ada/profile.yaml", `name: ada\n${H}identity: { persona: SOUL.md }\n`); user("ada/SOUL.md", "You are Ada.\n");
  expect(await soul("ada")).toMatchObject({ waiting: false, blocked: false });
  user("ada/SOUL.md", "You are Ada!\n");
  expect(given("ada")).toEqual(["You are Ada!\n", null]);
});

test("the move: shown first, then each profile's words in its own SOUL.md, unchanged and approved", async () => {
  put("sol.yaml", `name: sol\n# the base\n${H}identity: { title: Sol · Generalist }\nprompt:\n  append: |\n    You are Sol.\n`);
  put("selene.yaml", "name: selene\nextends: sol\nprompt:\n  append: |\n    You are Selene.\n");
  put("kid.yaml", "name: kid\nextends: sol\n");
  put("worker.yaml", `name: worker\n${H}`);
  const p = await soulMoveFor(undefined, env);
  if (!p.ok) throw new Error(p.message);
  expect(p.body.items.map((i) => [i.name, i.title, i.text, i.after.map((f) => f.file)])).toEqual([
    ["selene", null, "You are Selene.\n", ["selene/SOUL.md", "selene/profile.yaml"]], ["sol", "Sol · Generalist", "You are Sol.\n", ["sol/SOUL.md", "sol/profile.yaml"]]]);
  expect(existsSync(at("sol/SOUL.md"))).toBe(false);
  expect(await moveSoulsFor(undefined, { rev: "sha256:old" }, "client:me", env)).toMatchObject({ ok: false, status: 409 });
  const m = await moveSoulsFor(undefined, { rev: p.body.rev }, "client:me", env);
  expect(m.ok && m.event?.text).toContain("2 profiles got a soul of their own");
  expect(given("selene")).toEqual(["You are Selene.\n", null]);
  expect(given("kid")).toEqual(["You are Sol.\n", null]);
  expect(await soul("kid")).toMatchObject({ kind: "file", from: "sol", waiting: false, blocked: false });
  expect(get("sol/profile.yaml")).toContain("# the base");
  expect(existsSync(at("sol.yaml"))).toBe(false);
  const again = await soulMoveFor(undefined, env);
  expect(again.ok && again.body.items).toEqual([]);
});

test("a move that can't finish puts every file back", async () => {
  put("a.yaml", `name: a\n${H}prompt: { append: You are A. }\n`);
  put("b.yaml", `name: b\n${H}prompt: { append: You are B. }\n`);
  put("b/notes.md", "mine");
  put("b/override.yaml", "limits: { maxTurns: 5 }\n"); put("b/SOUL.md", "someone's");
  const p = await soulMoveFor(undefined, env);
  if (!p.ok) throw new Error(p.message);
  expect(await moveSoulsFor(undefined, { rev: p.body.rev }, "client:me", env)).toMatchObject({ ok: false, status: 409 });
  expect(existsSync(at("a.yaml")) && existsSync(at("b.yaml")) && !existsSync(at("a"))).toBe(true);
  expect(get("b/SOUL.md")).toBe("someone's");
});

test("what it reads, in order, with who wrote it; and the soul a thread started with", async () => {
  put("lead.yaml", `name: lead\n${H}identity: { title: Selene · Planner }\nprompt: { append: Own the board. }\nchildren: { allowSpawn: true, allowedChildProfiles: [hand] }\n`);
  put("hand.yaml", `name: hand\n${H}`);
  const r = await readsFor("lead", undefined, env);
  if (!r.ok) throw new Error(r.message);
  expect(r.body.items.map((i) => [i.id, i.by])).toEqual([["soul", "you"], ["team", "capcomd"], ["rules", "capcomd"]]);
  expect(r.body.items[1]!.text).toContain("You are Selene, Planner");
  expect(await agentSoulOf({ profile: "lead", text: "Own the board.\n", at: "t" }, undefined, env)).toMatchObject({ changed: false });
  await write("lead", "Own it all.");
  expect(await agentSoulOf({ profile: "lead", text: "Own the board.", at: "t" }, undefined, env)).toEqual({ text: "Own the board.", at: "t", now: "Own it all.", changed: true });
  expect(await agentSoulOf({ profile: "gone", text: "x", at: "t" }, undefined, env)).toMatchObject({ now: null, changed: false });
});

test("trusting in the terminal keeps the words too", () => {
  put("milo/profile.yaml", `name: milo\n${H}identity: { persona: SOUL.md }\n`); put("milo/SOUL.md", "One.\n");
  const p = readProfiles(env.CAPCOMD_AGENTS_FILE, env).profiles.milo!;
  trustProfile(p.skills, p.persona, { env });
  put("milo/SOUL.md", "Two.\n");
  expect(given("milo")).toEqual(["One.\n", null]);
});
