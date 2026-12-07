import type { ModelClient } from "./models/fake";
import type { SandboxProvider } from "./providers/sandbox";
import { FakeModelClient } from "./models/fake";
import { FakeProvider } from "./providers/fake";
import { traceMethods } from "./utils/tracing-simple";
import { REDACTED, redactShapes, withoutUrlCredentials } from "./agents/redact";
import { sandboxName } from "./providers/registry";
import { resilientProvider } from "./providers/resilient";
import { hookedProvider } from "./plugins/sandbox";
import { placeInUse, sandboxPluginOf, sandboxProvider } from "./plugins/sandboxes";

interface Dependencies {
  model: ModelClient;
  provider: SandboxProvider;
  /** True when the sandbox is the in-memory fake: task commits are produced locally (src/merge/fakework). */
  fakeWork: boolean;
}

let deps: Dependencies | null = null;

function tracedModel(model: ModelClient, name: string): ModelClient {
  return traceMethods("model", model, (method, _args, result) => ({
    name: `model.${method}`,
    attributes: result
      ? {
          "gen_ai.system": name,
          "gen_ai.request.model": name,
          "gen_ai.usage.input_tokens": result.usage?.promptTokens,
          "gen_ai.usage.output_tokens": result.usage?.completionTokens,
          "gen_ai.response.cost": result.cost,
        }
      : { "gen_ai.system": name },
  }));
}

/** A git argv's subcommand, past global options (`git -c k=v -C dir push …`), and for a push the ref it pushes. */
export function gitSpanOf(argv: string[]): { op: string; ref?: string } {
  let i = 1;
  for (let a = argv[i]; a?.startsWith("-"); a = argv[i]) i += a === "-c" || a === "-C" ? 2 : 1;
  const op = argv[i] ?? "git";
  if (op !== "push") return { op };
  const positional = argv.slice(i + 1).filter((a) => !a.startsWith("-"));   // [remote, ref…]
  return { op, ref: positional[1] };
}

/** The longest command a span holds (`sandbox.command`). */
export const SPAN_COMMAND_MAX = 120;
// A secret a command line carries with no token shape to know it by is known by where it stands. Its value: a quoted
// string, or up to the next space or quote.
const VALUE = String.raw`"[^"]*"|'[^']*'|[^\s'"]+`;
// A name that says its value is a secret: it has TOKEN, SECRET, PASSWORD, PASSWD, API_KEY or APIKEY in it, or ends in
// _KEY (any case; `-` as `_`, for flags).
const SECRET_NAME = String.raw`[A-Za-z0-9_-]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API[_-]?KEY)[A-Za-z0-9_-]*|[A-Za-z0-9_-]*[_-]KEY`;
const AUTH_HEADER = new RegExp(String.raw`(\bAuthorization\s*[:=]\s*)(?:(Bearer|Basic)\s+)?(?:${VALUE})`, "gi");
const AUTH_SCHEME = new RegExp(String.raw`(\b(?:Bearer|Basic)\s+)(?:${VALUE})`, "gi");
const SECRET_ASSIGNED = new RegExp(String.raw`((?<![A-Za-z0-9_])(?:${SECRET_NAME})=)(?:${VALUE})`, "gi");
const SECRET_FLAG = new RegExp(String.raw`((?<![^\s'"])--?(?:${SECRET_NAME})\s+)(?!-)(?:${VALUE})`, "gi");

/** A command line with the values that stand where a secret does replaced (the name, header or scheme is kept): after
 *  `Authorization:`, `Bearer ` or `Basic `, and of an assignment or a flag whose name says so (SECRET_NAME:
 *  `FOO_TOKEN=x`, `--token x`, `--password=x`). */
function withoutPlacedSecrets(line: string): string {
  return line
    .replace(AUTH_HEADER, (_m, head: string, scheme?: string) => `${head}${scheme ? `${scheme} ` : ""}${REDACTED}`)
    .replace(AUTH_SCHEME, (_m, head: string) => `${head}${REDACTED}`)
    .replace(SECRET_ASSIGNED, (_m, head: string) => `${head}${REDACTED}`)
    .replace(SECRET_FLAG, (_m, head: string) => `${head}${REDACTED}`);
}

/**
 * A sandbox command as its span shows it: the argv on one line, its secrets redacted before it is cut to
 * SPAN_COMMAND_MAX characters, so a token the cut would split is never left half in the trace. Redacted: the token
 * shapes of src/agents/redact.ts, credentials in a URL, and values that stand where a secret does
 * (withoutPlacedSecrets).
 */
export function spanCommand(argv: string[]): string {
  const line = withoutPlacedSecrets(withoutUrlCredentials(redactShapes(argv.map(String).join(" ")))).replace(/\s+/g, " ").trim();
  return line.length > SPAN_COMMAND_MAX ? `${line.slice(0, SPAN_COMMAND_MAX - 1)}…` : line;
}

/** Each call a `sandbox.<method>` (or `git.<op>`) span; `place`: the sandbox it is, whose plugin the span names (plugin
 *  API §13.4), looked up per call as the daemon's plugin host may start after this is made. */
function tracedProvider(provider: SandboxProvider, name: string, place: string | null): SandboxProvider {
  return traceMethods("sandbox", provider, (method, args, result) => {
    const attributes: Record<string, any> = { "sandbox.provider": name, "sandbox.operation": method };
    const plugin = place ? sandboxPluginOf(place) : null;
    if (plugin) attributes.plugin = plugin;
    if (typeof args[0] === "string") attributes["sandbox.vm_id"] = args[0];
    if (result && typeof result === "object" && "id" in result) attributes["sandbox.vm_id"] = result.id;
    if (method === "exec" && Array.isArray(args[1])) attributes["sandbox.command"] = spanCommand(args[1] as string[]);
    if (method === "exec" && Array.isArray(args[1]) && args[1][0] === "git") {
      const { op, ref } = gitSpanOf(args[1] as string[]);
      attributes["git.operation"] = op;
      if (ref) attributes["git.ref"] = ref;
      return { name: `git.${op}`, attributes };
    }
    return { name: `sandbox.${method}`, attributes };
  });
}

/** The provider CAPCOMD_SANDBOX names (src/providers/registry.ts); the in-memory fake by default. */
export function providerFromEnv(env: Record<string, string | undefined> = process.env): SandboxProvider {
  const kind = sandboxName(env);
  // Every provider rides out an outage of a few minutes (src/providers/resilient.ts).
  // The sandbox hooks (src/plugins/sandbox.ts) see every machine capcomd ensures or destroys there.
  return hookedProvider(resilientProvider(rawProviderFromEnv(env, kind), { name: kind }), kind);
}

/** The sandbox plugin's provider (src/plugins/sandboxes.ts): the kernel asks for a place by name (§7.1). */
function rawProviderFromEnv(env: Record<string, string | undefined>, kind: ReturnType<typeof sandboxName>): SandboxProvider {
  return sandboxProvider(kind, env);
}

export function initDependencies(config?: { model?: ModelClient; provider?: SandboxProvider }) {
  const model = config?.model || new FakeModelClient();
  const provider = resilientProvider(config?.provider || providerFromEnv());
  deps = {
    fakeWork: provider instanceof FakeProvider,
    model: tracedModel(model, model.constructor?.name === "FakeModelClient" ? "fake" : model.constructor?.name ?? "model"),
    provider: tracedProvider(provider, provider.constructor?.name === "FakeProvider" ? "fake" : provider.constructor?.name ?? "provider", config?.provider ? null : sandboxName()),
  };
}

export function getDependencies(): Dependencies {
  if (!deps) initDependencies();
  return deps!;
}

export function resetDependencies() {
  deps = null;
  bySandbox.clear();
}

// Runs started on another sandbox than the daemon's (`capcomd run --sandbox`): one provider per sandbox name.
const bySandbox = new Map<string, SandboxProvider>();
/** The provider for a sandbox name; the daemon's own (getDependencies) for its CAPCOMD_SANDBOX or no name. */
export function providerNamed(name: string | null | undefined): SandboxProvider {
  if (!name || name === sandboxName()) return getDependencies().provider;
  let p = bySandbox.get(name);
  if (!p) {
    const raw = providerFromEnv({ ...process.env, CAPCOMD_SANDBOX: name, RELAY_SANDBOX: undefined });
    // A place that doesn't delete idle machines by itself (Docker, ADR-020): its plugin's timer sweeps the daemon's own
    // sandbox; this one's too.
    placeInUse(name);
    p = tracedProvider(raw, raw.constructor?.name === "FakeProvider" ? "fake" : raw.constructor?.name ?? "provider", name);
    bySandbox.set(name, p);
  }
  return p;
}
/** The provider a run's agents and checks use: its recorded sandbox, else the daemon's. */
export async function providerForRun(runId: string | null | undefined): Promise<{ provider: SandboxProvider; sandbox: string | null }> {
  const { runSandbox } = await import("./providers/run-sandbox");
  const sandbox = await runSandbox(runId);
  return { provider: providerNamed(sandbox), sandbox };
}
/** The provider one agent's machine is on: its profile's sandbox (`own`, ADR-024 `sandbox.provider`), else its run's. */
export async function providerForAgent(runId: string | null | undefined, own: string | null | undefined): Promise<{ provider: SandboxProvider; sandbox: string | null }> {
  return own ? { provider: providerNamed(own), sandbox: own } : providerForRun(runId);
}
