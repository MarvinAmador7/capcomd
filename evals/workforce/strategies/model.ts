import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const protocol = "You are a stateless function. Return a single requested value without explanation or markup.";

// One fresh, tool-free invocation per decision. No ambient MCP servers, plugins
// from the checkout, prior messages or worker output in the next decision.
export function modelClient(model: string) {
  const usage = { invocations: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, usd: 0 };
  function ask(prompt: string): string {
    const cwd = mkdtempSync(join(tmpdir(), "workforce-model-"));
    try {
      const result = spawnSync("claude", ["-p", "--system-prompt", protocol, "--model", model, "--max-turns", "1", "--no-session-persistence",
        "--disable-slash-commands", "--setting-sources", "project", "--tools", "", "--strict-mcp-config",
        "--mcp-config", '{"mcpServers":{}}', "--output-format", "json"], {
        cwd, input: prompt, encoding: "utf8", timeout: 90_000, killSignal: "SIGKILL",
      });
      if (result.status !== 0) throw new Error("Claude planner unavailable. Check login, usage limits and CLI version.");
      const response = JSON.parse(result.stdout);
      const u = response.usage;
      if (response.is_error || typeof response.result !== "string" || !Number.isFinite(u?.input_tokens) ||
          !Number.isFinite(u.output_tokens) || !Number.isFinite(response.total_cost_usd)) throw new Error("Incomplete model response");
      usage.invocations++;
      usage.input += u.input_tokens;
      usage.output += u.output_tokens;
      usage.cacheRead += u.cache_read_input_tokens ?? 0;
      usage.cacheWrite += u.cache_creation_input_tokens ?? 0;
      usage.usd += response.total_cost_usd;
      return response.result.trim();
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  }
  return { ask, usage };
}
