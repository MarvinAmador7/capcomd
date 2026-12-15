// One fresh Bun process per independent file. TestReporter is an out-of-band channel.
// The reporter and exit status are evidence about tests on a trusted host, not a sandbox.
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { reconcileFile, type BunFile, type FileResult, type ReporterEvent } from "./bun-cases";

export type Observation = FileResult & { teardown: boolean };
export type Runner = { cwd: string; env: Record<string, string>; tmp: string; bun: string };

export function incomplete(file: BunFile, reason: string): Observation {
	const result = reconcileFile(file, [], null);
	return { ...result, reasons: [reason], teardown: false };
}

export async function observeFile(file: BunFile, runner: Runner, timeoutMs: number): Promise<{ result: Observation; log: string }> {
	const { cwd, env, tmp, bun } = runner;
	const dir = mkdtempSync(join(tmp, "bun-observe-"));
	const hook = join(dir, "completion.ts"), receipt = join(dir, "finished");
	const nonce = randomUUID();
	const events: ReporterEvent[] = [];
	let socket: WebSocket | undefined;
	let broken = false, timedOut = false, wrongFile = false, flushing = false, flushed = false;
	let closed!: () => void;
	const disconnected = new Promise<void>(resolve => { closed = resolve; });
	const ready = new Set<number>();
	let child: ReturnType<typeof Bun.spawn> | undefined;
	let deadline: ReturnType<typeof setTimeout> | undefined;
	let handshake: ReturnType<typeof setTimeout> | undefined;
	function stop() {
		if (!child || child.exitCode !== null) return;
		try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill(); }
	}
	try {
		const path = resolve(cwd, file.path);
		if (realpathSync(path) !== resolve(realpathSync(cwd), file.path)) throw new Error("unexpected test path");
		// Bun runs the preload's outer afterAll after the file hooks. An early exit(0)
		// cannot satisfy the obligation merely by finishing the last test.
		writeFileSync(hook, `import { afterAll } from "bun:test"; import { writeFileSync } from "node:fs";
afterAll(async () => {
	await new Promise(resolve => {
		process.once("message", ack => { if (ack === ${JSON.stringify(nonce)}) resolve(); });
		process.send(${JSON.stringify(nonce)});
	});
	writeFileSync(${JSON.stringify(receipt)}, "done", {flag:"wx"});
});`, { mode: 0o600 });
		const proc = Bun.spawn([bun, "test", "--isolate", "--inspect-wait=127.0.0.1:0/" + nonce, "--preload", hook, "./" + file.path],
			{ cwd, env: { ...env, TMPDIR: dir }, stdin: "ignore", stdout: "pipe", stderr: "pipe", detached: true,
				ipc(message) {
					if (message !== nonce || flushing || socket?.readyState !== WebSocket.OPEN) { broken = true; stop(); return; }
					// A short process can exit with its last events still in the inspector's queue.
					// A round trip on that same ordered channel drains them before we release afterAll.
					flushing = true;
					socket.send(JSON.stringify({ id: 5, method: "Inspector.enable", params: {} }));
				},
			});
		child = proc;
		if (timeoutMs > 0) deadline = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
		// This bounds connection establishment only. It never decides a test result.
		handshake = setTimeout(() => { broken = true; stop(); }, 15_000);
		const connect = (port: string) => {
			const ws = socket = new WebSocket("ws://127.0.0.1:" + port + "/" + nonce);
			ws.onopen = () => {
				for (const [i, method] of ["TestReporter.enable", "LifecycleReporter.enable", "Inspector.enable", "Inspector.initialized"].entries())
					ws.send(JSON.stringify({ id: i + 1, method, params: {} }));
			};
			ws.onmessage = e => {
				try {
					const msg = JSON.parse(String(e.data));
					if (msg.error) throw new Error();
					if (msg.id >= 1 && msg.id <= 4 && msg.result) {
						ready.add(msg.id);
						if (ready.size === 4) clearTimeout(handshake);
					} else if (msg.id === 5 && msg.result && flushing && !flushed) {
						flushed = true;
						proc.send(nonce);
					} else if (msg.method?.startsWith("TestReporter.") || msg.method === "LifecycleReporter.error") {
						if (!msg.params || events.length >= 300_000) throw new Error();
						if (msg.method === "TestReporter.found" && msg.params.type === "test" && msg.params.url &&
							realpathSync(msg.params.url) !== realpathSync(path)) wrongFile = true;
						events.push(msg);
					}
				} catch { broken = true; stop(); }
			};
			ws.onerror = () => { broken = true; stop(); };
			ws.onclose = closed;
		};
		const drain = async (stream: ReadableStream<Uint8Array>, watch: boolean) => {
			let tail = "";
			const decoder = new TextDecoder();
			for await (const block of stream) {
				tail += decoder.decode(block, { stream: true });
				if (watch && !socket) {
					const port = new RegExp("ws://127[.]0[.]0[.]1:([0-9]+)/" + nonce).exec(tail)?.[1];
					if (port) connect(port);
				}
				tail = tail.slice(-32_768);
			}
			return (tail + decoder.decode()).replaceAll(nonce, "[private]");
		};
		const pipes = Promise.all([drain(proc.stdout, false), drain(proc.stderr, true)]);
		const exit = await proc.exited;
		clearTimeout(deadline);
		// A leaked descendant must not hold verification open after the test process ends.
		let drainTimer: ReturnType<typeof setTimeout> | undefined;
		const [stdout, stderr] = await Promise.race([pipes, new Promise<[string, string]>(done => {
			drainTimer = setTimeout(() => {
				broken = true;
				try { process.kill(-proc.pid, "SIGKILL"); } catch { /* group exited */ }
				done(["", "output streams remained open"]);
			}, 2_000);
		})]);
		clearTimeout(drainTimer);
		if (socket) {
			let timer: ReturnType<typeof setTimeout> | undefined;
			await Promise.race([disconnected, new Promise<void>(done => { timer = setTimeout(() => { broken = true; done(); }, 2_000); })]);
			clearTimeout(timer);
		}
		let teardown = false;
		try { teardown = readFileSync(receipt, "utf8") === "done"; } catch { /* no completion receipt */ }
		const observed = reconcileFile(file, events, proc.signalCode ? null : exit);
		if (ready.size !== 4 || broken || !flushed) observed.reasons.push("reporter_lost");
		if (timedOut) observed.reasons.push("timeout");
		if (wrongFile) observed.reasons.push("unexpected_file");
		if (!teardown) observed.reasons.push("teardown_missing");
		if (observed.status === "pass" && observed.reasons.length) observed.status = "hold";
		return { result: { ...observed, teardown }, log: stdout + stderr };
	} catch (error) {
		stop();
		if (child) await child.exited;
		return { result: incomplete(file, "runner_unavailable"), log: String(error).slice(0, 500) };
	} finally {
		clearTimeout(deadline);
		clearTimeout(handshake);
		socket?.close();
		rmSync(dir, { recursive: true, force: true });
	}
}
