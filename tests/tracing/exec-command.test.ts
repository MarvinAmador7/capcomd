// A sandbox command's span says which command ran: `sandbox.command`, at most 120 characters, with secrets redacted
// (src/agents/redact.ts) before it is cut, so a trace never holds a token.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { getDependencies, initDependencies, resetDependencies } from "../../src/dependencies";
import { FakeProvider } from "../../src/providers/fake";
import { getFinishedSpans, resetSpans } from "../../src/utils/tracing-simple";

const TOKEN = "ghp_0123456789abcdefghijklmnopqrstuvwxyzAB";
const URL_SECRET = "s3cr3t-in-the-url-0123456789";
let vm: string;

beforeAll(async () => {
  initDependencies({ provider: new FakeProvider() });
  const p = getDependencies().provider;
  vm = (await p.ensure({ idemKey: "exec-command", isolated: true, ttlSeconds: 60, egressAllow: [], labels: {} })).id;
  await p.waitReady(vm, 1000);
});
afterAll(() => { resetDependencies(); resetSpans(); });
beforeEach(() => resetSpans());

const spanNamed = (name: string) => getFinishedSpans().filter((s) => s.name === name).at(-1)!;

test("F5b: a sandbox.exec span carries its command, at most 120 characters, without the token in it", async () => {
  const script = `curl -sS -H 'Authorization: Bearer ${TOKEN}' https://x-access-token:${URL_SECRET}@github.com/acme/widgets.git && echo ${"padding ".repeat(40)}`;
  await getDependencies().provider.exec(vm, ["sh", "-c", script]);
  const span = spanNamed("sandbox.exec");
  const command = span.attributes["sandbox.command"];
  expect(typeof command).toBe("string");
  expect(command.startsWith("sh -c curl -sS -H 'Authorization: Bearer [REDACTED]'")).toBe(true);
  expect(command.length).toBeLessThanOrEqual(120);
  expect(JSON.stringify(span)).not.toContain(TOKEN);
  expect(JSON.stringify(span)).not.toContain(URL_SECRET);
});

test("F5b: a token that the 120-character cut would split is redacted whole, not cut in half", async () => {
  // The token starts before character 120 and ends after it.
  const script = `echo ${"x".repeat(95)} ${TOKEN}`;
  await getDependencies().provider.exec(vm, ["sh", "-c", script]);
  const span = spanNamed("sandbox.exec");
  expect(span.attributes["sandbox.command"].length).toBeLessThanOrEqual(120);
  expect(JSON.stringify(span)).not.toContain(TOKEN.slice(0, 12));
});

test("F5b: a git command's span (git.<op>) carries it too, redacted", async () => {
  await getDependencies().provider.exec(vm, ["git", "-c", `http.extraheader=Authorization: Bearer ${TOKEN}`, "push", "origin", "agent/abc"]);
  const span = spanNamed("git.push");
  expect(span.attributes["sandbox.command"]).toBe("git -c http.extraheader=Authorization: Bearer [REDACTED] push origin agent/abc");
  expect(JSON.stringify(span)).not.toContain(TOKEN);
});
