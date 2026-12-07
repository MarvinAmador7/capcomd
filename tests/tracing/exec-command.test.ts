// A sandbox command's span says which command ran: `sandbox.command`, at most 120 characters, with secrets redacted
// (src/agents/redact.ts) before it is cut, so a trace never holds a token.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { getDependencies, initDependencies, resetDependencies, spanCommand, SPAN_COMMAND_INPUT_MAX, SPAN_COMMAND_MAX } from "../../src/dependencies";
import { withoutPlacedSecrets } from "../../src/agents/redact";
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

// Secrets with no known token shape: redacted by where they stand (after an Authorization header or scheme, or as the
// value of a name that says it is a secret), before the command is cut.
const opaque = () => `Zq${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}x9`;
const commandOf = async (argv: string[]) => {
  await getDependencies().provider.exec(vm, argv);
  const span = getFinishedSpans().filter((s) => s.name === "sandbox.exec" || s.name.startsWith("git.")).at(-1)!;
  return { command: span.attributes["sandbox.command"] as string, json: JSON.stringify(span) };
};
const FORMS: Array<[string, (v: string) => string[], (r: string) => string]> = [
  ["a curl -H Authorization: Bearer header", (v) => ["sh", "-c", `curl -H 'Authorization: Bearer ${v}' https://example.com/x`], (r) => `sh -c curl -H 'Authorization: Bearer ${r}' https://example.com/x`],
  ["a double-quoted Authorization: Basic header", (v) => ["sh", "-c", `curl -H "Authorization: Basic ${v}" https://example.com/x`], (r) => `sh -c curl -H "Authorization: Basic ${r}" https://example.com/x`],
  ["an Authorization header with no scheme", (v) => ["curl", "-H", `Authorization: ${v}`, "https://example.com/x"], (r) => `curl -H Authorization: ${r} https://example.com/x`],
  ["a bare Bearer value", (v) => ["sh", "-c", `echo Bearer ${v} > /tmp/h`], (r) => `sh -c echo Bearer ${r} > /tmp/h`],
  ["a bare Basic value", (v) => ["sh", "-c", `printf 'Basic ${v}' > /tmp/h`], (r) => `sh -c printf 'Basic ${r}' > /tmp/h`],
  ["an environment assignment (FOO_TOKEN=…)", (v) => ["sh", "-c", `FOO_TOKEN=${v} npm publish`], (r) => `sh -c FOO_TOKEN=${r} npm publish`],
  ["a lowercase quoted assignment (export db_password=\"…\")", (v) => ["sh", "-c", `export db_password="${v}" && ./migrate`], (r) => `sh -c export db_password=${r} && ./migrate`],
  ["names with SECRET, PASSWD, API_KEY, APIKEY and one ending in _KEY", (v) => ["sh", "-c", `A_SECRET=${v}a DB_PASSWD=${v}b X_API_KEY=${v}c apikey=${v}d SIGN_KEY=${v}e run`], (r) => `sh -c A_SECRET=${r} DB_PASSWD=${r} X_API_KEY=${r} apikey=${r} SIGN_KEY=${r} run`],
  ["a flag and its value (--token …)", (v) => ["deploy", "--token", v, "--verbose"], (r) => `deploy --token ${r} --verbose`],
  ["a flag with = (--token=…)", (v) => ["deploy", `--token=${v}`, "--verbose"], (r) => `deploy --token=${r} --verbose`],
  ["a password flag with = (--password=…)", (v) => ["sh", "-c", `mysql --password=${v} -e 'select 1'`], (r) => `sh -c mysql --password=${r} -e 'select 1'`],
];
for (const [name, argv, want] of FORMS) {
  test(`F5b opaque secrets: ${name} keeps its name and loses its value`, async () => {
    const v = opaque();
    const { command, json } = await commandOf(argv(v));
    expect(command).toBe(want("[REDACTED]"));
    expect(json).not.toContain(v);
  });
}

test("F5b opaque secrets: redacted before the cut, so a secret the 120-character cut would split leaves nothing", async () => {
  const v = opaque() + opaque();
  const { command, json } = await commandOf(["sh", "-c", `echo ${"x".repeat(88)} && API_TOKEN=${v} run`]);
  expect(command.length).toBeLessThanOrEqual(120);
  expect(json).not.toContain(v.slice(0, 6));
});

test("F5b opaque secrets: a flag followed by another flag, and names that are not secrets, are left as they are", async () => {
  const { command } = await commandOf(["sh", "-c", "tool --token --verbose KEYBOARD=us MONKEY=1 --key-file /etc/k git log"]);
  expect(command).toBe("sh -c tool --token --verbose KEYBOARD=us MONKEY=1 --key-file /etc/k git log");
});

// spanCommand runs in the daemon on every sandbox command: a very long argument must not hold it up.
for (const [name, big] of [["alphanumeric", "a1B2".repeat(50_000)], ["a-a-…", "a-".repeat(100_000)], ["NAME=NAME=…", "X_TOKEN=".repeat(25_000)]] as const) {
  test(`F5b: a 200 KB ${name} argument is handled fast, and the span still has the start of the command`, () => {
    const t = performance.now();
    const command = spanCommand(["sh", "-c", `echo start && cat <<EOF ${big}`]);
    expect(performance.now() - t).toBeLessThan(200);
    expect(command.startsWith("sh -c echo start && cat <<EOF ")).toBe(true);
    expect(command.length).toBeLessThanOrEqual(SPAN_COMMAND_MAX);
  });
}

test("F5b: a token cut by the input cap is not left half in the command when what is before it shrinks", () => {
  // Enough redacted values before the cap that its end comes within the first 120 characters.
  const head = Array.from({ length: 30 }, () => `A_TOKEN=${"q".repeat(130)}`).join(" ");
  const secret = `ghp_${"Z9".repeat(400)}`;
  const command = spanCommand(["sh", "-c", `${head.slice(0, SPAN_COMMAND_INPUT_MAX - 8 - 20)} ${secret}`]);
  expect(command).not.toContain("ghp_");
  expect(command).not.toContain("Z9Z9");
});

test("F5b opaque secrets: a quoted value and a simple $(…) or `…` are one value", async () => {
  expect(spanCommand(["sh", "-c", "PASSWORD=$(cat f) y"])).toBe("sh -c PASSWORD=[REDACTED] y");
  expect(spanCommand(["sh", "-c", "export API_TOKEN=\"$(cat /run/secrets/t)\" && run"])).toBe("sh -c export API_TOKEN=[REDACTED] && run");
  expect(spanCommand(["sh", "-c", "X_SECRET=`cat f` y"])).toBe("sh -c X_SECRET=[REDACTED] y");
  expect(spanCommand(["sh", "-c", "tool --token $(pass show x) --go"])).toBe("sh -c tool --token [REDACTED] --go");
  expect(spanCommand(["sh", "-c", "DB_PASSWORD='two words' y"])).toBe("sh -c DB_PASSWORD=[REDACTED] y");
  // Not simple (a substitution inside a substitution): redacted up to its first space, the rest is left as written.
  expect(spanCommand(["sh", "-c", "PASSWORD=$(cat $(find f)) y"])).toBe("sh -c PASSWORD=[REDACTED] $(find f)) y");
});

test("F5b: the positional redaction is the project redactor's (src/agents/redact.ts)", () => {
  expect(withoutPlacedSecrets("curl -H 'Authorization: Bearer abc123' && NPM_TOKEN=xyz npm publish --otp 1"))
    .toBe("curl -H 'Authorization: Bearer [REDACTED]' && NPM_TOKEN=[REDACTED] npm publish --otp 1");
});
