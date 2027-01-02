// Capability profiles.avatar.v2: unified Boop avatar/2 specs in profile manifests, PUT /v1/profiles/{name} (`identity.avatar`),
// profile proposals, Agent / agent.spawned contract schemas, backward-compatible legacy migration, and lockstep parity with packages/bot-avatar.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	AVATAR_EXPRESSIONS,
	AVATAR_EYE_STYLES,
	AVATAR_FLAT_COLORS,
	AVATAR_MODES,
	AVATAR_SHAPES,
	AVATAR_SKINS,
	AVATAR_VIEWS,
	checkAvatarBlock,
	normalizeProfileAvatar,
	parseProposal,
	proposalEdit,
	resolveAgent,
} from "../../src/profiles";
import { Agent, CAPABILITY_NAMES, Profiles } from "../../src/api/contract";
import { LegacyEventData } from "../../src/api/legacy-events";
import { addClient, loadClients } from "../../src/api/clients";
import { profileFor, profilesFor, updateProfileFor } from "../../src/api/profiles";
import { harnessApp } from "../../src/api/server";
import { harnessState } from "../../src/api/state";
import { memorySource } from "../../src/api/source";
import {
	AVATAR_EXPRESSIONS as PKG_EXPRESSIONS,
	AVATAR_EYE_STYLES as PKG_EYE_STYLES,
	AVATAR_FLAT_COLORS as PKG_FLAT_COLORS,
	AVATAR_MODES as PKG_MODES,
	AVATAR_SHAPES as PKG_SHAPES,
	AVATAR_SKINS as PKG_SKINS,
	AVATAR_VIEWS as PKG_VIEWS,
} from "../../packages/bot-avatar/src";

const dirs: string[] = [];
afterEach(() => {
	while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function world(files: Record<string, string>) {
	const root = mkdtempSync(join(tmpdir(), "capcomd-avatar-v2-"));
	dirs.push(root);
	const repo = join(root, "repo"), home = join(root, "home"), cpath = join(root, "clients.json");
	mkdirSync(join(repo, ".capcomd"), { recursive: true });
	writeFileSync(join(repo, ".capcomd", "config.json"), JSON.stringify({ env: { CAPCOMD_REPO: "/srv/git/app.git" } }));
	mkdirSync(home, { recursive: true });
	for (const [k, v] of Object.entries(files)) {
		const p = k.startsWith("P/") ? join(repo, ".capcomd", "profiles", k.slice(2)) : join(home, "profiles", k.slice(2));
		mkdirSync(dirname(p), { recursive: true });
		writeFileSync(p, v);
	}
	const { token } = addClient("cfg", ["read", "configure"], cpath);
	const env = { HOME: home, CAPCOMD_HOME: home, CAPCOMD_NO_CONFIG: "1", CAPCOMD_AGENTS_FILE: join(repo, ".capcomd", "agents.json"), PATH: process.env.PATH ?? "" };
	const state = harnessState(null);
	const src = {
		...memorySource(),
		profiles: (r?: string) => profilesFor(r, env),
		profile: (n: string, r?: string) => profileFor(n, r, env),
		updateProfile: (n: string, r: string | undefined, b: { values: Record<string, string | null>; rev: string }) => updateProfileFor(n, r, b, env),
	};
	const app = harnessApp({ source: src, clients: () => loadClients(cpath), state, pollMs: 20 });
	const req = async (method: string, path: string, body?: unknown) => {
		const headers: Record<string, string> = { authorization: `Bearer ${token}` };
		if (body !== undefined) {
			headers["content-type"] = "application/json";
			headers["idempotency-key"] = `idem-${Math.random().toString(36).slice(2)}`;
		}
		const r = await app.request(path, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
		return { status: r.status, body: (await r.json()) as any };
	};
	return {
		repo, env, state, q: `?repo=${encodeURIComponent(repo)}`, req,
		read: (k: string) => readFileSync(k.startsWith("P/") ? join(repo, ".capcomd", "profiles", k.slice(2)) : join(home, "profiles", k.slice(2)), "utf8"),
	};
}

describe("avatar/2 Boop contract and catalog parity", () => {
	test("src/profiles/avatar constants stay in lockstep with packages/bot-avatar", () => {
		expect([...AVATAR_SHAPES]).toEqual([...PKG_SHAPES]);
		expect([...AVATAR_MODES]).toEqual([...PKG_MODES]);
		expect([...AVATAR_VIEWS]).toEqual([...PKG_VIEWS]);
		expect([...AVATAR_EYE_STYLES]).toEqual([...PKG_EYE_STYLES]);
		expect([...AVATAR_FLAT_COLORS]).toEqual([...PKG_FLAT_COLORS]);
		expect([...AVATAR_SKINS]).toEqual([...PKG_SKINS]);
		expect([...AVATAR_EXPRESSIONS]).toEqual([...PKG_EXPRESSIONS]);
		expect(AVATAR_SKINS.length).toBe(45);
	});

	test("capability profiles.avatar.v2 and wire schemas expose avatar", () => {
		expect(CAPABILITY_NAMES).toContain("profiles.avatar.v2");
		expect(Agent.shape).toHaveProperty("avatar");
		expect(LegacyEventData["agent.spawned"].shape).toHaveProperty("avatar");
	});

	test("checkAvatarBlock & normalizeProfileAvatar validate Boop specs, v1 { seed }, and migrate legacy v2 manifests", () => {
		expect(checkAvatarBlock({ seed: "alpha" })).toBeNull();
		expect(checkAvatarBlock({
			version: 2,
			seed: "alpha",
			shape: "squircle",
			roundness: 58,
			mode: "skin",
			skin: "adularia-moon",
			view: "3d",
			eyeStyle: "capsule",
			eyeTint: "auto",
			knockoutEyes: false,
			crest: true,
			expression: "thinking",
		})).toBeNull();
		expect(checkAvatarBlock({ seed: "hex-bot", mode: "flat", color: "#2b9348", view: "2d" })).toBeNull();

		// Rejects malformed values
		expect(checkAvatarBlock({ seed: "" })).toContain("seed");
		expect(checkAvatarBlock({ seed: "a", shape: "octagon" })).toContain("shape");
		expect(checkAvatarBlock({ seed: "a", roundness: 120 })).toContain("roundness");
		expect(checkAvatarBlock({ seed: "a", skin: "unobtanium" })).toContain("skin");
		expect(checkAvatarBlock({ seed: "a", color: "not-a-color" })).toContain("color");
		expect(checkAvatarBlock({ seed: "a", eyeTint: "red" })).toContain("eyeTint");
		expect(checkAvatarBlock({ seed: "a", expression: "flying" })).toContain("expression");
		expect(checkAvatarBlock({ seed: "a", unknownKey: 1 })).toContain("unknown key");

		// Normalization
		expect(normalizeProfileAvatar({ seed: "alpha" })).toEqual({ version: 1, seed: "alpha" });
		expect(normalizeProfileAvatar({ seed: "alpha", mode: "flat", color: "#2b9348", expression: "puppy-eyes" })).toEqual({
			version: 2,
			seed: "alpha",
			mode: "flat",
			color: "#2B9348",
			expression: "puppy",
		});

		// Graceful backward-compatible migration of legacy v2 blocks
		expect(
			normalizeProfileAvatar({
				version: 2,
				seed: "legacy-lead",
				collection: "sculpted",
				palette: "cobalt",
				surface: { finish: "ceramic", texture: "grain", textureIntensity: "med", backdrop: "squircle" },
				traits: { shell: "orb" },
			}),
		).toEqual({
			version: 2,
			seed: "legacy-lead",
			shape: "squircle",
			mode: "skin",
			skin: "cobalt-glaze",
			view: "3d",
			color: "sky",
		});
	});
});

describe("profiles.avatar.v2 persistence & API", () => {
	test("GET/PUT /v1/profiles/{name} reads and writes v2 Boop identity.avatar, preserves YAML comments, does not inherit, and resolves on spawn", async () => {
		const w = world({
			"P/lead.yaml": [
				"# Lead profile comment",
				"name: lead",
				"identity:",
				"  title: Lead",
				"  avatar:",
				"    version: 2",
				"    seed: captain",
				"    shape: squircle",
				"    roundness: 58",
				"    mode: skin",
				"    skin: adularia-moon",
				"    view: 3d",
				"    eyeStyle: capsule",
				"    crest: true",
				"harness: { provider: claude, auth: subscription }",
				"",
			].join("\n"),
			"P/helper.yaml": "# Helper profile comment\nname: helper\nextends: lead\n",
		});

		const list = (await w.req("GET", `/v1/profiles${w.q}`)).body;
		expect(Profiles.parse(list)).toEqual(list);
		const leadRow = list.profiles.find((p: any) => p.name === "lead");
		const helperRow = list.profiles.find((p: any) => p.name === "helper");
		expect(leadRow.avatarSeed).toBe("captain");
		expect(leadRow.avatar).toEqual({
			version: 2,
			seed: "captain",
			shape: "squircle",
			roundness: 58,
			mode: "skin",
			skin: "adularia-moon",
			view: "3d",
			eyeStyle: "capsule",
			crest: true,
		});
		// Not inherited through extends
		expect(helperRow.avatarSeed).toBeNull();
		expect(helperRow.avatar).toBeNull();

		// resolveAgent carries both avatarSeed and avatar
		const resolvedLead = resolveAgent("lead", w.env);
		expect(resolvedLead.avatarSeed).toBe("captain");
		expect(resolvedLead.avatar?.skin).toBe("adularia-moon");
		expect(resolveAgent("helper", w.env).avatar).toBeUndefined();

		// PUT identity.avatar writes structured YAML and keeps comments
		const detail = (await w.req("GET", `/v1/profiles/helper${w.q}`)).body;
		const v2Spec = {
			version: 2,
			seed: "prism-helper",
			shape: "hexagon",
			mode: "skin",
			skin: "black-labradorite",
			view: "3d",
			eyeStyle: "capsule",
			knockoutEyes: false,
			crest: true,
		};
		const put = await w.req("PUT", `/v1/profiles/helper${w.q}`, {
			values: { "identity.avatar": JSON.stringify(v2Spec) },
			rev: detail.rev,
		});
		expect(put.status).toBe(200);
		expect(put.body.profile.avatarSeed).toBe("prism-helper");
		expect(put.body.profile.avatar).toEqual(v2Spec);
		expect(put.body.changes).toEqual([{ path: "identity.avatar", from: null, to: JSON.stringify(v2Spec) }]);
		expect(w.state.daemonEvents()[0]!.text).toBe("Profile helper changed: identity.avatar changed.");
		const yamlAfter = w.read("P/helper.yaml");
		expect(yamlAfter).toContain("# Helper profile comment");
		expect(yamlAfter).toContain("shape: hexagon");
		expect(yamlAfter).toContain("skin: black-labradorite");

		// Invalid skin returns 422 on field identity.avatar
		const bad = await w.req("PUT", `/v1/profiles/helper${w.q}`, {
			values: { "identity.avatar": JSON.stringify({ seed: "x", skin: "invalid-skin" }) },
			rev: put.body.rev,
		});
		expect(bad.status).toBe(422);
		expect(bad.body).toMatchObject({ code: "invalid", field: "identity.avatar" });

		// Clearing with null removes the avatar block
		const cleared = await w.req("PUT", `/v1/profiles/helper${w.q}`, {
			values: { "identity.avatar": null },
			rev: put.body.rev,
		});
		expect(cleared.status).toBe(200);
		expect(cleared.body.profile.avatar).toBeNull();
		expect(cleared.body.profile.avatarSeed).toBeNull();
		expect(w.read("P/helper.yaml")).not.toContain("avatar:");
	});

	test("a seed-only write (identity.avatar.seed, what the macOS app sends) keeps a profile's avatar/2 look", async () => {
		const harness = "harness: { provider: claude, auth: subscription }\n";
		const w = world({
			"P/seeded.yaml": `name: seeded\nidentity:\n  avatar:\n    seed: v1-seed\n${harness}`,
			"P/boop.yaml": `name: boop\nidentity:\n  avatar:\n    version: 2\n    seed: captain\n    shape: hexagon\n    mode: skin\n    skin: adularia-moon\n    view: 3d\n    eyeStyle: capsule\n    crest: true\n${harness}`,
			"P/legacy.yaml": `name: legacy\nidentity:\n  avatar:\n    version: 2\n    seed: legacy-lead\n    collection: sculpted\n    palette: cobalt\n    surface: { finish: ceramic, texture: grain }\n${harness}`,
		});
		// What a client that reads only the seed gets: `avatarSeed` on every row that has a face, whatever else it carries.
		const rows = new Map<string, any>((await w.req("GET", `/v1/profiles${w.q}`)).body.profiles.map((p: any) => [p.name, p]));
		expect(["seeded", "boop", "legacy"].map((n) => rows.get(n).avatarSeed)).toEqual(["v1-seed", "captain", "legacy-lead"]);
		const newFace = async (name: string) => {
			const detail = (await w.req("GET", `/v1/profiles/${name}${w.q}`)).body;
			expect(detail.fields.find((f: any) => f.id === "identity.avatar.seed")).toMatchObject({ value: rows.get(name).avatarSeed, editable: true });
			expect(detail.fields.some((f: any) => f.id === "identity.avatar")).toBe(false);
			const put = await w.req("PUT", `/v1/profiles/${name}${w.q}`, { values: { "identity.avatar.seed": `${name}-new` }, rev: detail.rev });
			expect(put.status).toBe(200);
			expect(put.body.profile.avatarSeed).toBe(`${name}-new`);
			return put.body;
		};

		const seeded = await newFace("seeded");
		expect(seeded.profile.avatar).toEqual({ version: 1, seed: "seeded-new" });
		expect(seeded.changes).toEqual([{ path: "identity.avatar.seed", from: "v1-seed", to: "seeded-new" }]);

		const boop = await newFace("boop");
		expect(boop.profile.avatar).toEqual({ version: 2, seed: "boop-new", shape: "hexagon", mode: "skin", skin: "adularia-moon", view: "3d", eyeStyle: "capsule", crest: true });
		expect(w.read("P/boop.yaml")).toContain("skin: adularia-moon");

		// A legacy v2 block keeps the look it was migrated to.
		const legacy = await newFace("legacy");
		expect(legacy.profile.avatar).toEqual({ version: 2, seed: "legacy-new", shape: "squircle", mode: "skin", skin: "cobalt-glaze", view: "3d", color: "sky" });

		// null on the seed still removes the face.
		const gone = await w.req("PUT", `/v1/profiles/boop${w.q}`, { values: { "identity.avatar.seed": null }, rev: boop.rev });
		expect(gone.status).toBe(200);
		expect(gone.body.profile).toMatchObject({ avatarSeed: null, avatar: null });
	});

	test("profile proposals accept unified Boop identity.avatar JSON and materialize it in proposalEdit", () => {
		const spec = {
			version: 2,
			seed: "mineral-scout",
			shape: "cloud",
			mode: "skin",
			skin: "borealis-tourmaline",
			view: "3d",
			eyeStyle: "classic",
			crest: true,
		};
		const parsed = parseProposal({
			name: "scout",
			extends: "worker",
			values: { "identity.avatar": JSON.stringify(spec) },
		});
		const edit = proposalEdit(parsed);
		expect(edit["identity.avatar"]).toEqual(spec);
		// The seed beside it (a new face picked on the proposal, by a client that writes only seeds) keeps the proposed look.
		for (const values of [{ "identity.avatar": JSON.stringify(spec), "identity.avatar.seed": "scout-2" }, { "identity.avatar.seed": "scout-2", "identity.avatar": JSON.stringify(spec) }]) {
			expect(proposalEdit(parseProposal({ name: "scout", values }))["identity.avatar"]).toEqual({ ...spec, seed: "scout-2" });
		}
		expect(proposalEdit(parseProposal({ name: "scout", values: { "identity.avatar.seed": "scout-2" } }))["identity.avatar"]).toEqual({ seed: "scout-2" });
	});
});
