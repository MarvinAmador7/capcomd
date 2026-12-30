// Capability profiles.avatar.v2: full avatar/2 specs in profile manifests, PUT /v1/profiles/{name} (`identity.avatar`),
// profile proposals, Agent / agent.spawned contract schemas, and parity with packages/bot-avatar constants.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	AVATAR_BACKDROPS,
	AVATAR_COLLECTIONS,
	AVATAR_FINISHES,
	AVATAR_INTENSITIES,
	AVATAR_TEXTURES,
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
	BACKDROPS,
	COLLECTIONS,
	SURFACE_FINISHES,
	SURFACE_TEXTURES,
	TEXTURE_INTENSITIES,
} from "../../packages/bot-avatar/src";

const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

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

describe("avatar/2 contract and catalog parity", () => {
	test("src/profiles/avatar constants stay in lockstep with packages/bot-avatar CATALOG_V2", () => {
		expect([...AVATAR_COLLECTIONS]).toEqual([...COLLECTIONS]);
		expect([...AVATAR_FINISHES]).toEqual([...SURFACE_FINISHES]);
		expect([...AVATAR_TEXTURES]).toEqual([...SURFACE_TEXTURES]);
		expect([...AVATAR_INTENSITIES]).toEqual([...TEXTURE_INTENSITIES]);
		expect([...AVATAR_BACKDROPS]).toEqual([...BACKDROPS]);
	});

	test("capability profiles.avatar.v2 and wire schemas expose avatar", () => {
		expect(CAPABILITY_NAMES).toContain("profiles.avatar.v2");
		expect(Agent.shape).toHaveProperty("avatar");
		expect(LegacyEventData["agent.spawned"].shape).toHaveProperty("avatar");
	});

	test("checkAvatarBlock validates v1 and v2 blocks and rejects malformed values", () => {
		expect(checkAvatarBlock({ seed: "alpha" })).toBeNull();
		expect(checkAvatarBlock({
			version: 2,
			seed: "alpha",
			collection: "sculpted",
			palette: "sage",
			surface: { finish: "ceramic", texture: "grain", textureIntensity: "med", backdrop: "squircle" },
			traits: { shell: "orb", eyes: "visor" },
		})).toBeNull();
		expect(checkAvatarBlock({ seed: "" })).toContain("seed");
		expect(checkAvatarBlock({ seed: "a", collection: "watercolor" })).toContain("collection");
		expect(checkAvatarBlock({ seed: "a", surface: { finish: "neon" } })).toContain("finish");
		expect(checkAvatarBlock({ seed: "a", surface: { texture: "marble" } })).toContain("texture");
		expect(checkAvatarBlock({ seed: "a", traits: { "bad key": "x" } })).toContain("invalid slot");
		expect(checkAvatarBlock({ seed: "a", unknownKey: 1 })).toContain("unknown key");

		expect(normalizeProfileAvatar({ seed: "alpha" })).toEqual({ version: 1, seed: "alpha", collection: "pixel" });
		expect(normalizeProfileAvatar({ seed: "alpha", collection: "aura", surface: { finish: "glass" } })).toEqual({
			version: 2,
			seed: "alpha",
			collection: "aura",
			surface: { finish: "glass" },
		});
	});
});

describe("profiles.avatar.v2 persistence & API", () => {
	test("GET/PUT /v1/profiles/{name} reads and writes v2 identity.avatar, preserves YAML comments, does not inherit, and resolves on spawn", async () => {
		const w = world({
			"P/lead.yaml": [
				"# Lead profile comment",
				"name: lead",
				"identity:",
				"  title: Lead",
				"  avatar:",
				"    version: 2",
				"    seed: captain",
				"    collection: sculpted",
				"    palette: cobalt",
				"    surface:",
				"      finish: ceramic",
				"      texture: grain",
				"      textureIntensity: low",
				"      backdrop: squircle",
				"    traits:",
				"      shell: orb",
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
			collection: "sculpted",
			palette: "cobalt",
			surface: { finish: "ceramic", texture: "grain", textureIntensity: "low", backdrop: "squircle" },
			traits: { shell: "orb" },
		});
		// Not inherited through extends
		expect(helperRow.avatarSeed).toBeNull();
		expect(helperRow.avatar).toBeNull();

		// resolveAgent carries both avatarSeed and avatar
		const resolvedLead = resolveAgent("lead", w.env);
		expect(resolvedLead.avatarSeed).toBe("captain");
		expect(resolvedLead.avatar?.collection).toBe("sculpted");
		expect(resolveAgent("helper", w.env).avatar).toBeUndefined();

		// PUT identity.avatar writes structured YAML and keeps comments
		const detail = (await w.req("GET", `/v1/profiles/helper${w.q}`)).body;
		const v2Spec = {
			version: 2,
			seed: "prism-helper",
			collection: "geometric",
			palette: "violet",
			surface: { finish: "metallic", texture: "brushed", textureIntensity: "med", backdrop: "disc" },
			traits: { frame: "hex", emblem: "spark" },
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
		expect(yamlAfter).toContain("collection: geometric");
		expect(yamlAfter).toContain("finish: metallic");

		// Invalid JSON or invalid collection returns 422 on field identity.avatar
		const bad = await w.req("PUT", `/v1/profiles/helper${w.q}`, {
			values: { "identity.avatar": JSON.stringify({ seed: "x", collection: "invalid-style" }) },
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

	test("profile proposals accept identity.avatar JSON and materialize it in proposalEdit", () => {
		const spec = { version: 2, seed: "aura-scout", collection: "aura", palette: "mint", surface: { finish: "glass", texture: "holo" } };
		const parsed = parseProposal({
			name: "scout",
			extends: "worker",
			values: { "identity.avatar": JSON.stringify(spec) },
		});
		const edit = proposalEdit(parsed);
		expect(edit["identity.avatar"]).toEqual(spec);
	});
});
