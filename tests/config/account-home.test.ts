// Project discovery under Bun with a scratch HOME: Bun's os.userInfo().homedir follows HOME (Node's reads the account
// database), so the walk's stop at the account's own home must not come from it, or a checkout nested under a home
// with its own .capcomd/config.json gets that user config as its project's. Every case runs in a Bun child process (the
// runtime the bug lives in; setting process.env.HOME in this process changes nothing a fresh lookup sees) with HOME set
// to a separate scratch folder. The real account home can't be moved in a test, so the walk gets an account-like home
// through projectConfigPath's resolver seam, and the default resolver is checked on its own against what Bun reports
// with no HOME at all. Nothing reads the real home's config.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const SRC = join(import.meta.dir, "..", "..", "src");
let root: string, account: string, scratch: string, checkout: string, bare: string, inHome: string, capHome: string, outer: string, below: string, probe: string;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "capcomd-account-home-")));
  account = join(root, "account"); // the account-like home: an ancestor of the checkouts, with its own user config
  scratch = join(root, "scratch"); // HOME in the child
  checkout = join(account, "work", "app"); // a real project below the account-like home
  bare = join(account, "work", "bare"); // a checkout there with no project config
  inHome = join(scratch, "work", "proj"); // a real project inside HOME
  for (const d of [join(account, ".capcomd"), join(scratch, ".capcomd"), join(checkout, ".capcomd"), join(checkout, "src"), bare, join(inHome, ".capcomd"), join(inHome, "src")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(account, ".capcomd", "config.json"), JSON.stringify({ env: { CAPCOMD_SANDBOX: "boxd" } }));
  writeFileSync(join(checkout, ".capcomd", "config.json"), JSON.stringify({ run: { checks: { unit: "true" } } }));
  writeFileSync(join(inHome, ".capcomd", "config.json"), JSON.stringify({ run: { checks: { unit: "true" } } }));
  // Project configs that are links to a user config: HOME's, CAPCOMD_HOME's (its own folder here) and the account's.
  capHome = join(root, "capcomd-home");
  mkdirSync(capHome);
  writeFileSync(join(scratch, ".capcomd", "config.json"), JSON.stringify({ env: { CAPCOMD_SANDBOX: "boxd" } }));
  writeFileSync(join(capHome, "config.json"), JSON.stringify({ env: { CAPCOMD_SANDBOX: "boxd" } }));
  const link = (dir: string, to: string) => { mkdirSync(join(dir, ".capcomd"), { recursive: true }); symlinkSync(to, join(dir, ".capcomd", "config.json")); };
  link(join(scratch, "work", "to-home"), join(scratch, ".capcomd", "config.json"));
  link(join(scratch, "work", "to-capcomd-home"), join(capHome, "config.json"));
  link(join(scratch, "work", "to-account"), join(account, ".capcomd", "config.json"));
  link(join(account, "work", "to-account"), join(account, ".capcomd", "config.json"));
  // The account's home BELOW a scratch HOME (HOME an ancestor of it, like HOME=/ or HOME=/Users): `below` under
  // `outer`, with its own user config, a config between the two, a real project below it and a link to its config.
  outer = join(root, "outer");
  below = join(outer, "users", "me");
  for (const d of [join(outer, ".capcomd"), join(below, ".capcomd"), join(outer, "users", ".capcomd"), join(below, "work", "app", ".capcomd"), join(below, "work", "app", "src"), join(below, "work", "bare"), join(outer, "work", "proj", ".capcomd")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(below, ".capcomd", "config.json"), JSON.stringify({ env: { CAPCOMD_SANDBOX: "boxd" } }));
  writeFileSync(join(outer, "users", ".capcomd", "config.json"), JSON.stringify({ run: { checks: { unit: "true" } } }));
  writeFileSync(join(below, "work", "app", ".capcomd", "config.json"), JSON.stringify({ run: { checks: { unit: "true" } } }));
  writeFileSync(join(outer, "work", "proj", ".capcomd", "config.json"), JSON.stringify({ run: { checks: { unit: "true" } } }));
  // A project at the fixture's top, so with HOME=/ no walk leaves the fixture (toward the real account's home).
  writeFileSync(join(outer, ".capcomd", "config.json"), JSON.stringify({ run: { checks: { unit: "true" } } }));
  link(join(outer, "work", "to-account"), join(below, ".capcomd", "config.json"));
  probe = join(root, "probe.ts");
  writeFileSync(probe, `
import { userInfo } from "os";
import { accountHome, accountHomeLookups, lookupAccountHome } from ${JSON.stringify(join(SRC, "config", "account-home.ts"))};
import { projectConfigPath } from ${JSON.stringify(join(SRC, "config", "store.ts"))};
import { isHome } from ${JSON.stringify(join(SRC, "api", "projects.ts"))};
const [mode, account, checkout, bare, inHome] = process.argv.slice(2);
const env = process.env;
const out: Record<string, unknown> = { home: env.HOME };
if (mode === "walk") {
  const fake = () => account;
  out.inProject = projectConfigPath(checkout + "/src", env, fake);
  out.inBare = projectConfigPath(bare, env, fake);
  // The old stop (Bun's userInfo, i.e. HOME): shows this setup reaches the ancestor's config without the fix.
  out.bunFollowsHome = userInfo().homedir === env.HOME;
  out.inBareOld = projectConfigPath(bare, env, () => userInfo().homedir);
} else if (mode === "lookup") {
  out.lookup = lookupAccountHome();
  out.accountHome = accountHome();
  out.isAccountHome = isHome(accountHome()!, env);
  out.isScratchHome = isHome(env.HOME!, env);
} else if (mode === "failed") {
  out.failedLookup = lookupAccountHome("/nonexistent/sh");
  out.inProject = projectConfigPath(checkout + "/src", env, () => null);
  out.inBare = projectConfigPath(bare, env, () => null);
  out.insideHome = projectConfigPath(inHome + "/src", env, () => null);
  out.isHomeInside = isHome(inHome, env, () => null);
} else if (mode === "nested") {
  const [outer, below] = process.argv.slice(3);
  let asked = 0;
  const acct = () => { asked++; return below; };
  out.atAccount = projectConfigPath(below, env, acct);
  out.belowBare = projectConfigPath(below + "/work/bare", env, acct);
  out.belowApp = projectConfigPath(below + "/work/app/src", env, acct);
  out.betweenTheHomes = projectConfigPath(outer + "/users", env, acct);
  out.linkToAccount = projectConfigPath(outer + "/work/to-account", env, acct);
  out.inHomeProject = projectConfigPath(outer + "/work/proj", env, acct);
  out.isHomeAccount = isHome(below, env, acct);
  out.isHomeApp = isHome(below + "/work/app", env, acct);
  out.asked = asked;
  out.failedApp = projectConfigPath(below + "/work/app/src", env, () => null);
  out.failedIsHome = isHome(below + "/work/app", env, () => null);
} else if (mode === "symlinks") {
  const [scratch] = process.argv.slice(7);
  out.toHome = projectConfigPath(scratch + "/work/to-home", env);
  out.toCapcomdHome = projectConfigPath(scratch + "/work/to-capcomd-home", env);
  out.regular = projectConfigPath(inHome, env);
  out.lookups = accountHomeLookups.count;
  let asked = 0;
  const fake = () => { asked++; return account; };
  out.toAccountInHome = projectConfigPath(scratch + "/work/to-account", env, fake);
  out.toAccountOutside = projectConfigPath(account + "/work/to-account", env, fake);
  out.regularFake = projectConfigPath(inHome + "/src", env, fake);
  out.asked = asked;
} else if (mode === "common") {
  out.insideHome = projectConfigPath(inHome + "/src", env);
  out.isHomeInside = isHome(inHome, env);
  out.lookupsInside = accountHomeLookups.count;
  out.outside = projectConfigPath(checkout + "/src", env);
  out.outsideAgain = projectConfigPath(checkout, env);
  out.lookupsOutside = accountHomeLookups.count;
}
process.stdout.write(JSON.stringify(out));
`);
});

afterAll(() => { if (root) rmSync(root, { recursive: true, force: true }); });

const bun = (args: string[], env: Record<string, string>) => {
  const r = Bun.spawnSync([process.execPath, ...args], { env, cwd: root, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`bun ${args.join(" ")} exited ${r.exitCode}: ${r.stderr.toString()}`);
  return r.stdout.toString();
};
const base = () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin", TMPDIR: tmpdir() });
const run = (mode: string, capcomdHome = join(scratch, ".capcomd")) => {
  const out = JSON.parse(bun([probe, mode, account, checkout, bare, inHome, scratch], { ...base(), HOME: scratch, CAPCOMD_HOME: capcomdHome }));
  expect(out.home).toBe(scratch);
  return out;
};

test("a Bun child with a scratch HOME and a nested checkout: the ancestor home's config is no project, the checkout's is", () => {
  const out = run("walk");
  expect(out.inProject).toBe(join(checkout, ".capcomd", "config.json"));
  expect(out.inBare).toBeNull();
  // While Bun's userInfo follows HOME (Bun 1.x on macOS), the old stop would have handed out the ancestor's config.
  if (out.bunFollowsHome) expect(out.inBareOld).toBe(join(account, ".capcomd", "config.json"));
});

test("the account-home lookup ignores HOME: it is what Bun reports with no HOME at all", () => {
  // Bun with no HOME to follow reads the account database.
  const expected = bun(["-e", "process.stdout.write(require('os').userInfo().homedir)"], base());
  expect(expected.startsWith("/")).toBe(true);
  expect(expected).not.toBe(scratch);
  const out = run("lookup");
  expect(out.lookup).toBe(expected);
  expect(out.accountHome).toBe(expected);
  expect(out.isAccountHome).toBe(true);
  expect(out.isScratchHome).toBe(true);
});

test("a failed lookup fails closed: any folder might be the account's home, so nothing is a project and every folder a home", () => {
  const out = run("failed");
  expect(out.failedLookup).toBeNull();
  expect(out.inProject).toBeNull();
  expect(out.inBare).toBeNull();
  expect(out.insideHome).toBeNull();
  expect(out.isHomeInside).toBe(true);
});

for (const [name, home] of [["a scratch HOME above it", () => outer], ["HOME=/", () => "/"]] as const) {
  test(`the account's home below ${name}: the walk stops there, its config (direct or linked) is no project, projects below it are found`, () => {
    const out = JSON.parse(bun([probe, "nested", outer, below], { ...base(), HOME: home(), CAPCOMD_HOME: join(root, "capcomd-home") }));
    expect(out.home).toBe(home());
    expect(out.atAccount).toBeNull();
    expect(out.belowBare).toBeNull(); // stops at the account's home, never reaching the config above it
    expect(out.belowApp).toBe(join(below, "work", "app", ".capcomd", "config.json"));
    expect(out.betweenTheHomes).toBe(join(outer, "users", ".capcomd", "config.json"));
    // The link is passed over: the walk goes on to HOME (null), or with HOME=/ to the fixture's top project.
    expect(out.linkToAccount).toBe(home() === "/" ? join(outer, ".capcomd", "config.json") : null);
    expect(out.inHomeProject).toBe(join(outer, "work", "proj", ".capcomd", "config.json"));
    expect(out.isHomeAccount).toBe(true);
    expect(out.isHomeApp).toBe(false);
    expect(out.asked).toBe(8); // asked once per call, before the walk looks at anything
    expect(out.failedApp).toBeNull();
    expect(out.failedIsHome).toBe(true);
  });
}

test("one account lookup per process, however many walks and isHome checks", () => {
  const out = run("common");
  expect(out.insideHome).toBe(join(inHome, ".capcomd", "config.json"));
  expect(out.isHomeInside).toBe(false);
  expect(out.lookupsInside).toBe(1);
  expect(out.outside).toBe(join(checkout, ".capcomd", "config.json"));
  expect(out.outsideAgain).toBe(join(checkout, ".capcomd", "config.json"));
  expect(out.lookupsOutside).toBe(1);
});

test("a project config that links to a user config (HOME's, CAPCOMD_HOME's, the account's) is no project; a regular one is", () => {
  const out = run("symlinks", capHome);
  expect(out.toHome).toBeNull();
  expect(out.toCapcomdHome).toBeNull();
  expect(out.regular).toBe(join(inHome, ".capcomd", "config.json"));
  expect(out.lookups).toBe(1); // the process's one lookup (the real account home, whose config is never looked at)
  expect(out.toAccountInHome).toBeNull();
  expect(out.toAccountOutside).toBeNull();
  expect(out.regularFake).toBe(join(inHome, ".capcomd", "config.json"));
  expect(out.asked).toBe(3); // once per walk
});
