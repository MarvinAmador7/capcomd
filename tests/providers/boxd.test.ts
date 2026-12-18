import { describe, expect, jest, test, beforeEach } from "bun:test";
import {
  BoxdProvider, vmNameFor, SandboxConfigError, SandboxQuotaError, SandboxTimeoutError,
  SandboxHibernatedError, SandboxNotFoundError, type BoxdLike, type BoxdMachine,
} from "../../src/providers/boxd";
import { providerFromEnv } from "../../src/dependencies";
import { FakeProvider } from "../../src/providers/fake";

// Error classes named like the SDK's so mapBoxdError matches them by name + gRPC code.
class NotFoundError extends Error { grpcCode = 5; }
class RateLimitError extends Error { grpcCode = 8; }
class ConflictError extends Error { grpcCode = 9; }
class APIStatusError extends Error { constructor(m: string, public grpcCode: number) { super(m); } }

type Call = [string, ...any[]];
function mockSdk() {
  const calls: Call[] = [];
  const vms = new Map<string, BoxdMachine>();
  let n = 0;
  const find = (idOrName: string) => vms.get(idOrName) ?? [...vms.values()].find((m) => m.name === idOrName);
  const sdk: BoxdLike & { calls: Call[]; vms: typeof vms; fail: Record<string, Error | undefined> } = {
    calls, vms, fail: {},
    machines: {
      async create(p) {
        calls.push(["create", p]);
        if (sdk.fail.create) throw sdk.fail.create;
        const m = { id: `m_${++n}`, name: p.name as string, status: "pending", egressAllow: [] };
        vms.set(m.id, m); return m;
      },
      async get(id) { calls.push(["get", id]); const m = find(id); if (!m) throw new NotFoundError(`no ${id}`); return m; },
      async list() { calls.push(["list"]); return [...vms.values()]; },
      async delete(id) { calls.push(["delete", id]); if (!vms.delete(id)) throw new NotFoundError(`no ${id}`); },
      async waitUntilReady(id, p) {
        calls.push(["waitUntilReady", id, p]);
        if (sdk.fail.wait) throw sdk.fail.wait;
        const m = find(id)!; m.status = "running"; return m;
      },
      async exec(id, p) {
        calls.push(["exec", id, p]);
        if (sdk.fail.exec) throw sdk.fail.exec;
        return { stdout: "ok\n", stderr: "", exitCode: 0 };
      },
      async setEgressAllow(id, entries) { calls.push(["setEgressAllow", id, entries]); find(id)!.egressAllow = entries; return entries; },
      async setDeleteAfter(id, seconds) { calls.push(["setDeleteAfter", id, seconds]); if (!find(id)) throw new NotFoundError(`no ${id}`); return new Date(Date.now() + seconds * 1000); },
      async pause(id) { calls.push(["pause", id]); return {}; },
      async resume(id) { calls.push(["resume", id]); find(id)!.status = "running"; return {}; },
      async hibernate(id) { calls.push(["hibernate", id]); if (sdk.fail.hibernate) throw sdk.fail.hibernate; const m = find(id); if (!m) throw new NotFoundError(`no ${id}`); m.status = "hibernated"; },
      async wake(id) { calls.push(["wake", id]); if (sdk.fail.wake) throw sdk.fail.wake; find(id)!.status = "running"; },
      files: { async upload() { return 0; }, async download() { return new Uint8Array(); } },
      checkpoints: { async create() { return {}; }, async restore() {} },
    },
    snapshots: { async create() { return {}; } },
  };
  return sdk;
}

const spec = (over: Partial<Parameters<BoxdProvider["ensure"]>[0]> = {}) => ({
  idemKey: "relay-run1-task-1-e1", isolated: true as const, ttlSeconds: 3600,
  egressAllow: ["github.com", "registry.npmjs.org"], labels: { taskId: "task-1" }, ...over,
});

describe("BoxdProvider (mocked SDK)", () => {
  let sdk: ReturnType<typeof mockSdk>;
  let p: BoxdProvider;
  beforeEach(() => { sdk = mockSdk(); p = new BoxdProvider({ client: sdk, dbPath: ":memory:", keepaliveMs: 0 }); });

  test("create uses a deterministic name from the idempotency key, isolated, deleteAfter=ttl", async () => {
    const r = await p.ensure(spec());
    expect(r.created).toBe(true);
    const create = sdk.calls.find((c) => c[0] === "create")![1];
    expect(create.name).toBe(vmNameFor("relay-run1-task-1-e1"));
    expect(create.isolated).toBe(true);
    expect(create.deleteAfter).toBe(3600);
  });

  test("agents run in isolated VMs only: a spec that isn't isolated is refused, and a VM boxd reports as not isolated is deleted", async () => {
    await expect(p.ensure({ ...spec(), isolated: false as unknown as true })).rejects.toThrow("refusing to create a boxd VM that isn't isolated");
    expect(sdk.calls.filter((c) => c[0] === "create")).toEqual([]);
    const create = sdk.machines.create;
    sdk.machines.create = async (q: Record<string, unknown>) => ({ ...(await create(q)), isolated: false });
    await expect(p.ensure(spec())).rejects.toThrow("isn't isolated (its processes could mint org credentials); deleted it");
    expect(sdk.calls.some((c) => c[0] === "delete")).toBe(true);
  });

  test("VM id is recorded in SQLite before the VM is used (before setEgressAllow)", async () => {
    let recordedAtEgress: any = "unset";
    const orig = sdk.machines.setEgressAllow;
    sdk.machines.setEgressAllow = async (id, e) => { recordedAtEgress = p.record("relay-run1-task-1-e1"); return orig(id, e); };
    const { id } = await p.ensure(spec());
    expect(recordedAtEgress.vm_id).toBe(id);
    expect(recordedAtEgress.state).toBe("created");
  });

  test("retry with the same key reuses the recorded VM (no second create)", async () => {
    const a = await p.ensure(spec());
    const b = await p.ensure(spec());
    expect(b).toEqual({ id: a.id, created: false });
    expect(sdk.calls.filter((c) => c[0] === "create").length).toBe(1);
  });

  test("crash after create but before record: a fresh provider reuses the VM by name", async () => {
    // Simulate: VM exists remotely with our deterministic name, ledger is empty.
    sdk.vms.set("m_orphan", { id: "m_orphan", name: vmNameFor("relay-run1-task-1-e1"), status: "running" });
    const fresh = new BoxdProvider({ client: sdk, dbPath: ":memory:", keepaliveMs: 0 });
    const r = await fresh.ensure(spec());
    expect(r).toEqual({ id: "m_orphan", created: false });
    expect(sdk.calls.some((c) => c[0] === "create")).toBe(false);
    expect(fresh.record("relay-run1-task-1-e1")!.vm_id).toBe("m_orphan");
  });

  test("create racing ConflictError (name already taken by our own earlier attempt) adopts that VM", async () => {
    const name = vmNameFor("relay-run1-task-1-e1");
    let hidden = true; // pre-create lookup misses; the VM appears once create reports the conflict
    const origGet = sdk.machines.get;
    sdk.machines.get = async (id) => { if (hidden && id === name) throw new NotFoundError("no"); return origGet(id); };
    sdk.machines.create = async (prm) => {
      sdk.calls.push(["create", prm]); hidden = false;
      sdk.vms.set("m_9", { id: "m_9", name, status: "running" });
      throw new ConflictError("already exists");
    };
    const r = await p.ensure(spec());
    expect(r).toEqual({ id: "m_9", created: false });
    expect(p.record("relay-run1-task-1-e1")!.vm_id).toBe("m_9");
  });

  test("a recorded VM that was destroyed remotely is recreated", async () => {
    const a = await p.ensure(spec());
    sdk.vms.delete(a.id);
    const b = await p.ensure(spec());
    expect(b.created).toBe(true);
    expect(b.id).not.toBe(a.id);
  });

  test("always sends an explicit non-empty egress allowlist; empty is refused before any create", async () => {
    const { id } = await p.ensure(spec());
    expect(sdk.calls.find((c) => c[0] === "setEgressAllow")).toEqual(["setEgressAllow", id, ["github.com", "registry.npmjs.org"]]);
    await expect(p.ensure(spec({ idemKey: "k2", egressAllow: [] }))).rejects.toBeInstanceOf(SandboxConfigError);
    await expect(p.ensure(spec({ idemKey: "k3", egressAllow: ["  "] }))).rejects.toBeInstanceOf(SandboxConfigError);
    await expect(p.setEgress(id, [])).rejects.toBeInstanceOf(SandboxConfigError);
    expect(sdk.calls.filter((c) => c[0] === "create").length).toBe(1);
    // Unrestricted only when asked for by name ("*", the agents' default): boxd's [].
    const open = await p.ensure(spec({ idemKey: "k4", egressAllow: ["*"] }));
    expect(sdk.calls.find((c) => c[0] === "setEgressAllow" && c[1] === open.id)).toEqual(["setEgressAllow", open.id, []]);
  });

  test("hibernated VM on reuse is woken; keepalive execs run on the interval", async () => {
    const a = await p.ensure(spec());
    sdk.vms.get(a.id)!.status = "hibernated";
    await p.ensure(spec());
    expect(sdk.calls.some((c) => c[0] === "wake" && c[1] === a.id)).toBe(true);

    const k = new BoxdProvider({ client: sdk, dbPath: ":memory:", keepaliveMs: 20 });
    const { id } = await k.ensure(spec({ idemKey: "ka" }));
    const pings = () => sdk.calls.filter((c) => c[0] === "exec" && c[1] === id && c[2].command[0] === "true");
    // Wait for the condition (two keepalive ticks), not a fixed time: a busy machine delays timers.
    for (let i = 0; i < 500 && pings().length < 2; i++) await Bun.sleep(20);
    expect(pings().length).toBeGreaterThanOrEqual(2);
    await k.destroy(id);
    const after = sdk.calls.length; await Bun.sleep(50);
    expect(sdk.calls.slice(after).some((c) => c[0] === "exec")).toBe(false);
  });

  test("git execs get no credentials: exactly the env they were given (plugin API §11.7)", async () => {
    const saved = process.env.GITHUB_TOKEN;
    process.env.GITHUB_TOKEN = "ghs_mustnotreachthevm0123456789";
    try {
      const q = new BoxdProvider({ client: sdk, dbPath: ":memory:", keepaliveMs: 0 });
      const { id } = await q.ensure(spec());
      await q.exec(id, ["git", "push", "origin", "b"]);
      await q.exec(id, ["git", "fetch", "origin"], { env: { HOME: "/home/agent" } });
      const execs = sdk.calls.filter((c) => c[0] === "exec");
      expect(execs[0]![2].env).toBeUndefined();
      expect(execs[1]![2].env).toEqual({ HOME: "/home/agent" });
      expect(JSON.stringify(execs)).not.toContain("ghs_");
    } finally { if (saved === undefined) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = saved; }
  });

  test("typed errors: quota, timeout, hibernated, not found", async () => {
    sdk.fail.create = new RateLimitError("quota exceeded");
    await expect(p.ensure(spec())).rejects.toBeInstanceOf(SandboxQuotaError);
    sdk.fail.create = undefined;

    const { id } = await p.ensure(spec());
    sdk.fail.wait = new Error("machine not ready after 10ms");
    await expect(p.waitReady(id, 10)).rejects.toBeInstanceOf(SandboxTimeoutError);
    sdk.fail.wait = new APIStatusError("deadline exceeded", 4);
    await expect(p.waitReady(id, 10)).rejects.toBeInstanceOf(SandboxTimeoutError);

    sdk.vms.get(id)!.status = "hibernated";
    sdk.fail.exec = new ConflictError("machine is not running");
    await expect(p.exec(id, ["ls"])).rejects.toBeInstanceOf(SandboxHibernatedError);

    sdk.fail.exec = new NotFoundError("gone");
    await expect(p.exec(id, ["ls"])).rejects.toBeInstanceOf(SandboxNotFoundError);
    await expect(p.waitReady("m_nope", 10)).rejects.toBeInstanceOf(SandboxNotFoundError);
  });

  test("extendTtl moves the VM's delete deadline (a lease renewed while an agent runs)", async () => {
    const { id } = await p.ensure(spec());
    await p.extendTtl(id, 3600);
    expect(sdk.calls.find((c) => c[0] === "setDeleteAfter")).toEqual(["setDeleteAfter", id, 3600]);
  });

  test("ADR-026 §6: hibernate parks with boxd's hibernate (never pause) and stops the keepalive; wake wakes and keeps it awake again", async () => {
    const k = new BoxdProvider({ client: sdk, dbPath: ":memory:", keepaliveMs: 20 });
    jest.useFakeTimers();
    try {
      const { id } = await k.ensure(spec({ idemKey: "park" }));
      await k.extendTtl(id, 86_400);
      await k.hibernate(id);
      expect(sdk.vms.get(id)!.status).toBe("hibernated");
      expect(sdk.calls.some((c) => c[0] === "pause")).toBe(false);
      expect(sdk.calls.filter((c) => c[0] === "setDeleteAfter").at(-1)).toEqual(["setDeleteAfter", id, 86_400]);
      const pings = () => sdk.calls.filter(c => c[0] === "exec" && c[1] === id).map(c => c[2].command);
      // Drive three intervals while parked, then check the exact boundaries after waking.
      jest.advanceTimersByTime(60);
      expect(pings()).toEqual([]);
      // Hibernating a hibernated machine is a no-op.
      await k.hibernate(id);
      expect(sdk.calls.filter((c) => c[0] === "hibernate")).toHaveLength(1);
      await k.wake(id);
      expect(sdk.vms.get(id)!.status).toBe("running");
      expect(sdk.calls.filter((c) => c[0] === "wake")).toEqual([["wake", id]]);
      jest.advanceTimersByTime(19);
      expect(pings()).toEqual([]);
      jest.advanceTimersByTime(1);
      expect(pings()).toEqual([["true"]]);
      jest.advanceTimersByTime(20);
      expect(pings()).toEqual([["true"], ["true"]]);
      // A machine that is gone (deleted after its retention) can't be woken: not_found, so the caller takes a fresh one.
      await k.destroy(id);
      jest.advanceTimersByTime(60);
      expect(pings()).toHaveLength(2);
      await expect(k.wake(id)).rejects.toBeInstanceOf(SandboxNotFoundError);
      await expect(k.hibernate("m_nope")).rejects.toBeInstanceOf(SandboxNotFoundError);
      // boxd's own failure to wake is the provider's typed error.
      const { id: other } = await p.ensure(spec({ idemKey: "park2" }));
      await p.hibernate(other);
      sdk.fail.wake = new APIStatusError("deadline exceeded", 4);
      await expect(p.wake(other)).rejects.toBeInstanceOf(SandboxTimeoutError);
    } finally {
      jest.useRealTimers();
      await k.close();
    }
  });

  test("destroy is idempotent, marks the ledger, and list filters by prefix", async () => {
    const { id } = await p.ensure(spec());
    sdk.vms.set("m_x", { id: "m_x", name: "someone-else", status: "running" });
    expect((await p.list("relay-")).map((v) => v.id)).toEqual([id]);
    await p.destroy(id);
    await p.destroy(id); // NotFound swallowed
    expect(p.record("relay-run1-task-1-e1")!.state).toBe("destroyed");
    expect(await p.list("relay-")).toEqual([]);
  });

  test("CAPCOMD_SANDBOX selects the provider; fake is the default", () => {
    expect(providerFromEnv({})).toBeInstanceOf(FakeProvider);
    expect(providerFromEnv({ CAPCOMD_SANDBOX: "fake" })).toBeInstanceOf(FakeProvider);
    expect(() => providerFromEnv({ CAPCOMD_SANDBOX: "nope" })).toThrow();
  });
});

test("no key: refused outside a boxd machine; inside one (even known only from capcomd's config) the SDK uses its credentials", async () => {
  const saved = { BOXD_API_KEY: process.env.BOXD_API_KEY, CAPCOMD_BOXD_MACHINE: process.env.CAPCOMD_BOXD_MACHINE };
  const hints = ["BOXD_VM_ID", "BOXD_VM_NAME", "BOXD_PROXY_ENDPOINT"].filter((h) => process.env[h]);
  if (hints.length) return; // running inside a boxd machine: the first half doesn't apply
  try {
    delete process.env.BOXD_API_KEY;
    delete process.env.CAPCOMD_BOXD_MACHINE;
    expect(() => new BoxdProvider({ dbPath: ":memory:", keepaliveMs: 0 })).toThrow(SandboxConfigError);
    process.env.CAPCOMD_BOXD_MACHINE = "hermes";
    const p = new BoxdProvider({ dbPath: ":memory:", keepaliveMs: 0 });
    await (p as any).close?.();
  } finally { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});
