// The CLI's help (`capcomd --help`, `capcomd <command> --help`): the kernel's commands, its own and its built-in front
// doors' (src/plugins/front/). A plugin's command shows its own usage lines (src/cli/front-doors.ts).
import { SCHEMA } from "../core/errors";

export const HELP = `
capcomd - agent orchestration CLI

Usage:
  capcomd serve [--harness-socket PATH]  Start the Rivet engine (port 6420) and the harness.v1 API socket
  capcomd run review <runId> --brief --json  progress counts and a revision, without per-agent history
  capcomd run review <runId> --since-seq N [--timeout-ms MS] --json  wait for an update
  capcomd run review <runId> [--vfy ID [--ref AGENT|BRANCH] [--target T] [--require-verified | --require-cases | --inspect-only]]
                                       --vfy requires current proof by default. --inspect-only returns success for a readable verdict.
  capcomd run list | inbox [--limit N] [--cursor RUN]  page through runs or pending decisions
  capcomd run --literal-goal <goal>     use a command name such as list as your goal
  capcomd run --goal-file PATH          read the goal from a text file
  capcomd run <goal> --profile P --report  return a report without creating a goal branch
  capcomd run <goal> [--run-id ID] [--base B] [--goal-branch G | --no-goal-branch] [--detach]
             [--profile NAME] [--set key=value]... [--overrides JSON] [--operator]
                                       Pick an agent profile; overrides only narrow it
                                       (e.g. --set children.maxDepth=1 --set maxTurns=10)
                                       unless --operator
                                       Start or resume a run (EXPERIMENTAL: the recipe's planner
                                       and judge still use a fake model; see STATUS.md)
  capcomd status <runId>                 Show run status (and its agents' open questions)
  capcomd cancel <runId>                 Cancel a run
  capcomd events <runId> [--cursor N] [--limit N]
                                       List lifecycle events (alias: replay)
  capcomd trace <runId>                  Show the span waterfall
  capcomd evidence list <runId> [--vfy ID] [--claim ID] [--failed] [--limit 20] [--cursor ID] | show <evidenceId> --run-id <runId> | cat <evidenceId> [<artifact>] --run-id <runId> [--lines 120:180 | --grep TEXT | --tail 60] | add <file|-> --run-id <runId> --summary TEXT [--claim ID] [--name N] [--local]
                                       What a run's verifications recorded: its evidence records, one record with its excerpt, an artifact's lines; add attaches a file as an exhibit.
                                       Asks the running daemon (--grep: a fixed string, any case). --local reads and writes this computer's store directly instead
                                       (show and cat then find the run without --run-id; --grep is a regular expression). stderr names the store used
  capcomd approve <runId> <taskId|mrgId> [--deny] [--reason R]
                                       Approve (or deny) a merge parked in awaiting_approval
  capcomd answer <runId> <qst-…|agt-…> "<answer>" [--note N] | --recommended
                                       Answer an agent's open question (\`capcomd status\` lists them); the
                                       agent continues with your answer as its next turn
  capcomd env build [--force]            Bake agent CLIs + repo deps into a snapshot (no secrets)
  capcomd env build --project [--repo URL] [--force]
                                       boxd: the project's template (its whole history, setup step run), which
                                       each agent's VM boots from and then gets only what changed since
  capcomd env templates [rm --repo URL]  The project templates: age, size, how far behind, the delta an agent gets
  capcomd env status | env rm [name|all] List / delete env snapshots (env, auth, doctor: --sandbox docker|boxd
                                       works on that sandbox instead of CAPCOMD_SANDBOX)
  capcomd profiles list|show|add|set|rm|schema|validate|migrate|install|update|export|trust
                                       Named agent profiles: profile files (<name>.yaml, <name>/profile.yaml)
                                       in .capcomd/profiles/ and ~/.capcomd/profiles/, and .capcomd/agents.json
                                       (the old format, still read: docs/agents.md).
                                       show <name>: the files laid together and which one set each value;
                                       schema: a profile file's JSON Schema (schema v1: agents.json's).
                                       set and rm change the file a profile is defined in (its agents.json
                                       entry or its profile file; a profile file's version goes up); add
                                       writes agents.json, or a profile file with --extends P (or a --set
                                       only a profile file holds, e.g. tags, or when the project has
                                       profile files and no agents.json entries): provider, auth
                                       (apikey|subscription, exactly one), model, limits, prompts, tools.
                                       add/set flags: --provider --auth --model --effort --max-turns --budget
                                       --timeout-ms --idle-after-ms --stuck-repeats --no-change-after-ms --checkpoint-every-ms --sandbox --egress --system-prompt
                                       --append-system-prompt --allowed-tools --disallowed-tools
                                       --description --default --spec JSON --set path=value (limits.maxTurns=40,
                                       tags=a,b) --unset k1,k2 --extends P (add)
  capcomd profiles migrate [--dry-run] [--keep]
                                       Move agents.json's profiles into profile files beside it
                                       (.capcomd/profiles/<name>.yaml), each resolving exactly as before;
                                       agents.json stays with a note (--keep: as it was, entries and all)
  capcomd profiles install <owner/repo>[#<name>][@<ref>] [--project]
                                       Install a profile package from a git repository (a git URL or a
                                       local repository path works too) into ~/.capcomd/profiles/<name>/
                                       (--project: .capcomd/profiles/<name>/), with a LOCK (source, commit,
                                       each file's sha256); profiles are data: no executables
  capcomd profiles update <name> [--project] [--dry-run]
                                       Fetch it again and show the changed files and skill hashes first
  capcomd profiles export <name> [--flat] [--out DIR]
                                       Write a profile as a package (--flat: resolved, no extends)
  capcomd profiles trust [<name>] [--yes]
                                       Show a project profile's skills and trust them as they are; until
                                       then a spawn of it is refused (a changed SKILL.md needs it again)
  capcomd agents …                     The old name of capcomd profiles, until the next minor release
                                       (agents schema: agents.json's; agents list --json: the rows under "agents")
  Primitives (ADR-016; all --json, stable ids, --key idempotent):
  capcomd run <goal> [--planner PROFILE]   a planner agent splits the goal into child agents, verifies and merges their work
                                           onto the run's goal branch: --goal-branch G (default: named from the goal in
                                           the repository's branch convention, else <type>/<slug> like feat/csv-export),
                                           cut from --base B (default: the project's target, else origin's default
                                           branch); reviewed work lands on it with no approval. --no-goal-branch: merge into the
                                           target (--target-branch) as before
  capcomd goal <runId> [--json]            the goal branch against its base: what landed, what didn't, the planner's summary
  capcomd pr open <runId> [--yes]          open a pull request from the goal branch into its base (your gh login; idempotent;
                                           capcomd never merges it; a run whose planner stopped asks first, --yes without a
                                           terminal)  ·  capcomd goal keep <runId>: keep the branch, no PR
  capcomd goal done <runId> [--summary S]  a run you drive yourself (no planner agent): its work is done, the goal
                                           branch is ready for a pull request (refused while an agent still works)
                                           (default on boxd: the profile named "planner", which capcomd setup writes)
             [--planner-provider claude|codex|fx]  run the planner on that provider (its model and login: the project's
                                           profile on it, else the provider's defaults)
             [--planner-effort LEVEL]      the planner's reasoning effort (claude low..max, codex minimal..high)
             [--planner-model ID]          the planner's model (one its provider offers: GET /v1/run-options models;
                                           claude-opus-5-5, claude-sonnet-5-5, claude-haiku-5-5; codex gpt-5.6)
             [--file PATH]…               give the agent a file or a folder with the goal, without adding it to the repository
             [--skill NAME]…              have the agent use a skill for the goal (capcomd skills lists them)
             [--tag PROFILE]…             write the goal to someone of the team: they answer, the planner stays free
             [--fork RUN[/AGENT]]          start from another run's conversation: its planner reads what was said there,
                                           and work starts from that run's goal branch when something landed on it
             [--sandbox docker|boxd]       where this run's agents and checks run (default: CAPCOMD_SANDBOX);
                                           every agent, whatever its profile's sandbox.provider
             [--plugin-config P.K=V]…      a plugin's per-run setting for this run (also with run new)
  capcomd run <goal> [--recipe|--legacy]   (CAPCOMD_RUN_PATH) the built-in flow with a placeholder planner: offline and tests
  capcomd clients add <name> [--scopes read,steer,approve,configure] | list | revoke <id>   harness.v1 API tokens (shown once; steer: start, pause/resume/cancel runs, messages; configure: change settings, set up projects)
  capcomd clients pair --app <name> [--scopes …] [--json]   a token for an app on this computer, printed alone on stdout
                                       for the app to keep (the capcomd app runs it to connect; all four scopes unless
                                       --scopes); revokes the token that app paired before
  capcomd run new [--budget 5|usd=5,turns=200,wallSeconds=3600] [--label L] [--goal G] [--key K] [--checks-set name='cmd']… [--reviewer PROFILE] [--target T [--target-from BASE] | --goal-branch G --base B] [--sandbox docker|boxd]  → runId (a scope; plans nothing; sandbox default: the project's, then your user config's)
  capcomd run archive|restore <runId>  → an archived run is read-only (its agents take no messages) until restored
  capcomd spawn <runId> --task T [--title "2-4 words"] [--profile P] [--set k=v] [--parent agt] [--key K] [--budget usd=…,turns=…,wallSeconds=…] [--contract JSON|file] [--check NAME] [--owns GLOBS] [--report] [--continue agt] [--no-start] [--operator]
  capcomd await <runId> <agt…> [--timeout-ms N] [--notices]  ·  capcomd wait-any <runId> <agt…> [--notices]
  capcomd cancel <runId> [agt] [--reason R]     (propagates to all descendants)  ·  capcomd tree <runId>
  capcomd pause <runId> [agt]                   pause agents (and their descendants): each stops with its work kept on its branch
  capcomd resume <runId> [agt]                  run paused agents (and their paused descendants) again now (paused with \`capcomd pause\` or by a provider usage limit)
  capcomd grant <runId> [agt] --budget usd=…,turns=…,wallSeconds=… [--key K]   give a live agent more budget (from its parent's), or raise the run's
  capcomd verify <runId> --ref <agt|branch> [--check NAME | --checks CMD] [--red CMD] [--acceptance JSON|file] [--review-profile P] [--target T] [--key K] [--require-verified | --require-cases]  → vfy-…
                                       Agent refs require a fresh receipt. For a branch use --require-verified. --require-cases also requires complete case evidence.
                                       (checks, then the reviewer agent: the run's --reviewer or --review-profile; both must pass)
                                       --red '<command>': for a fix, also run that command (a check, or a narrowing of one the policy allows) on the
                                       base with only the change's test files: they must fail there and pass on the change
  capcomd merge <runId> --ref <agt|branch> --require <vfyId> [--target T] [--operator] [--key K]   (only the verified commit lands)
                                       a protected target needs --request-approval (parked for \`capcomd approve\`, every
                                       plugin's gate still asked) or --operator (lands it, recorded as bypassing their vetoes)
  capcomd check <runId> [<agt|branch>] [--check NAME | --checks CMD] [--key K]  → chk-…  the run's checks on that branch's
                                       commit as it is (default: the run's target), in a sandbox like verify's; merges and
                                       reviews nothing; prints pass/fail and the output (--id chk-… shows a check again)
  ADR-017 sub-agents (agents allowed to spawn get the same verbs in their VM as \`capcomd\` + MCP tools):
  capcomd spawn … [--children.maxChildren=N --children.maxDepth=N --children.maxTotalDescendants=N --children.allowedChildProfiles=a,b --children.budgetShare=F]
                                       (the parent sets the child's fan-out; narrow-only, refused above the ceiling)
  capcomd tree <runId> [--root agt]      subtree with cost/turn rollups and stuck flags
  capcomd tui [runId] [--view live|waterfall|timeline|rollups|events]   the terminal debugger (no runId: the latest run)
  capcomd inspect <runId> <agt> [--tail N]  ·  capcomd logs <runId> <agt> [--tail N] [--follow]  ·  capcomd budget show <runId> [agt]
  capcomd send <runId> <agt> <text> [--from agt] [--skill NAME]… [--provider claude|codex|fx] [--model M] [--effort E]  ·  capcomd token revoke <runId> <jti> [--reason R]
  capcomd title <runId> <agt> <2-4 words>   name an agent's tab (as the driving harness: the agent's own later renames
                                       replace it; a title the user gave in the apps stays until they clear it)
  capcomd skills                         skills to use here with run --skill and send --skill: the project's, yours, your plugins' and capcomd's
  capcomd task schema [verb] --json    use dataSchema for --data and outsideData for routing and leases
  For each outcome, task work and task show give submit.required and submit.data. Add the missing fields and pass --epoch E.
  capcomd task match <runId> [wrk-ID] --data '{"capabilities":["browser"],"preferred":["ui"]}' [--limit N]   reported and unknown capabilities, optional preferences
  capcomd task roster <runId> [--data '{"agent":"agt-ID"}'] [--limit N]   worker profiles, pinned skills and current reports
  capcomd task advertise <runId> --data '{"report":{"capabilities":["browser"],"capacity":1}}' --key K   report as driver
  capcomd task plan <runId> --data '{"version":2,"tasks":[…]}' [--key K]   ·   task work <runId> [--brief] [--next ACTION] [--since-seq N] [--limit N]
  capcomd task work <runId> --brief --next decision   reviews, requests, offers and declines in one page
  capcomd task wait <runId> --next decision   wait for any of these, then read work again
  Discover with work --brief --next claim, then show the chosen task. Follow more even on empty pages. Refresh at refreshAt.
  capcomd task take <runId> [--next claim] [--lease-ms MS] [--key K]   claim one ready contract with its full detail
  capcomd task wait <runId> --next ACTION [--timeout-ms MS]   ·   task stats <runId>   your effort and outcomes
  For verify.handbacks, submit handbacks with each owned child output, revision and submission. Then verify the integration.
  Shared ruling: plan an outcome with publishTo, pin its output and revision with need.data.decision, then accept with ruling.
  capcomd task stats <runId> --data '{"scope":"run"}' --json   driver only, team effort per accepted outcome
  capcomd task options <runId> <wrk-id> --data '{"outcome":"ID","capabilities":["sql"]}'   owner compares repair paths without acting
  capcomd task transfer <runId> <wrk-id> --data '{"to":"agt-ID","reason":"…"}'   preview, follow next.data then send confirm.data
  capcomd task recover <runId> <wrk-id> [--data '{"outcome":"ID"}'] [--vfy ID]   owner supplies outcome, verification or both
  capcomd task reject <runId> <wrk-id> --data JSON   add reason and optional evidenceRequest to reject.data. Supply evidenceRef on resubmission if requested.
  capcomd task show|history|wait <runId> <wrk-id>   (history/wait resume with --since-seq N)
  capcomd task claim|renew|release|checkpoint|need|respond|resolve|submit <runId> <wrk-id> [--epoch E] [--data JSON] [--key K]
  capcomd task assign|route|withdraw|accept|reject|revise <runId> <wrk-id> --data JSON [--key K]    v2 defaults to driver
  capcomd task add <runId> --title T [--data JSON] [--after tsk,…] [--key K]  ·  task list <runId> [--status open|claimed|done]  ·  task show <runId> <tsk>
  capcomd task claim <runId> [tsk] --holder H [--lease-ms N] [--key K]   → {taskId, epoch, leaseUntil}; no id = next free (expired leases are taken over)
  capcomd task renew|release|done <runId> <tsk> --holder H --epoch E [--lease-ms N] [--result JSON] [--key K]   (fenced: a stale epoch is rejected)
  capcomd kv get <runId> <k>  ·  kv put <runId> <k> <json> [--key K]  ·  kv cas <runId> <k> <json> --expect V [--key K]  ·  kv del <runId> <k> [--expect V]  ·  kv list <runId> [--prefix P] [--all]   (values ≤ 64KB; _ keys are run settings, listed with --prefix _)
  capcomd worktree create <name> [--branch B] [--base REF] [--parent SEL] [--run-id R] [--agent A] [--goal G] [--pr URL]   a git worktree for an agent, outside the
                                       checkout, with its own ports and env (Apple: DerivedData, a simulator set); list · show [SEL] · current · env [SEL]
  capcomd worktree set <SEL> [--status S] [--run-id R] [--pr URL] [--ttl-hours N]  ·  note <SEL> <text>  ·  rm <SEL> [--force] [--delete-branch]  ·  sweep
  capcomd worktree verify <SEL> [--run-id R]  ·  merge <SEL>   push its branch through the host, verify it, land exactly the verified commit
                                       (SEL: id:… name:… branch:… path:… current)
  capcomd inspect <runId> [--json] [--follow [--since-seq N] [--until TYPE]]   run bundle: status + tree + trace + events
  capcomd events <runId> --follow [--until TYPE] [--timeout-ms N] [--from-start | --since-seq N]   (with --json: one JSON line per event; resume with --since-seq <last seq>)
  capcomd triggers log [--source S] [--limit N]   what the daemon did with each trigger a source sent (a schedule, a GitHub
                                       comment): deduped, denied, recorded (observe mode: what would have run), started
                                       or continued a run  ·  capcomd triggers subscriptions [runId] [--source S]: the
                                       threads runs follow (settings: \`triggers.sources.<source>\` in ~/.capcomd/config.json)
  capcomd auth login claude|codex        Log in with your Claude/ChatGPT plan in a VM; saves a private auth profile
                                       (a working login already on the account is used as it is; --force makes a new one)
  capcomd auth login fx [vercel|grok]    Log fx in with your Vercel account (default) or Grok plan, the same way
  capcomd auth status [agent] [--quick]  Verify saved logins   |   capcomd auth logout claude|codex|fx [--force]
  capcomd secrets sync                   Store local ANTHROPIC/OPENAI keys as boxd host-bound secrets
  capcomd doctor                         Check agents + credentials inside a snapshot VM
  capcomd mcp                            Serve capcomd's primitives over MCP (stdio), for your agent
  capcomd hermes [status] | hermes add [--approvals elicit|human] [--hermes-entry-per-project] [--yes]
                                       capcomd in Hermes: whether it's set up, or add it now (what
                                       \`capcomd setup agent\` does for Hermes)
  capcomd setup [demo|accounts|project|agent|service]   Guided setup (interactive; --yes for defaults)
        [--yes] [--demo|--skip-demo] [--agents claude,codex] [--auth subscription|apikey] [--repo URL]
        [--mode pr|direct] [--target B] [--check CMD] [--budget USD] [--service|--no-service] [--no-plugin] [--no-store]
        [--org NAME]                   (the boxd org for the key setup creates with your boxd CLI login)
        [--sandbox docker|boxd]        (setup project: where this project's agents run, over your user config's)
        [--no-watchdog]                (setup service: leave the watchdog off; on, it notices an agent whose work
                                       hasn't changed for 15 min and stops it after 45 min)
        [--env-build|--no-env-build]   (setup project on Docker: build the env image with a warm checkout now, or don't ask)
        [--default-project]            (setup project/agent: make this checkout the default project of capcomd's MCP tools)
        [--no-hermes] [--approvals elicit|human] [--hermes-entry-per-project]
                                       (capcomd in Hermes, when it's installed: one entry for all your projects, this
                                       checkout added to them; who approves merges into protected branches: elicit,
                                       capcomd asks you in Hermes (recommended), or human, capcomd approve)
  capcomd setup check                    What's configured and working (changes nothing)
  capcomd service install|uninstall|status [--port N] [--dry-run] [--no-login]
                                       The engine as a background service (launchd / systemd user unit);
                                       install --no-login starts it now but not at the next login
  capcomd update [--to X.Y.Z] [--dry-run] [--no-restart]
                                       Update capcomd to the latest release (or X.Y.Z), however it was installed:
                                       the binary replaces itself; Bun and npm installs run bun add -g or
                                       npm install -g; Homebrew runs brew upgrade capcomd. Then restarts the
                                       engine service when the version changed (--no-restart: don't).
                                       --dry-run says what it would run (alias: upgrade)
  capcomd sandbox shell <runId> <agentId>   A shell in the machine an agent runs on (its sandbox: what you change
  capcomd sandbox shell --sandbox docker|boxd --machine <id>   can change its work), or in a machine capcomd left behind
  capcomd plugins list [--json]          The plugins the running daemon has (or would load, when none runs): each
                                       one's state, why it failed, its hooks, seams, commands and MCP tools
                                       (GET /v1/plugins)
  capcomd plugins validate [<dir>|<name>] [--conformance] [--strict] [--json]
                                       Check a plugin's manifest (a directory, or a built-in by name; all
                                       built-ins with neither); --conformance also loads it and runs its
                                       seam's conformance suite against the real backend; --strict also warns
                                       where it could take more attention than it needs (a notifier without
                                       a quiet option)
  capcomd plugins show <name> [--json]   One plugin: its state, config (and where each value came from), its source,
                                       the commands and MCP tools it adds
  capcomd plugins install <owner/repo>[#<name>][@<ref>] [--project]
                                       Install a plugin from a git repository (a URL or a local path works too)
                                       with a LOCK of its files; --project adds it to the project's plugins.use
                                       (no source: fetch the project's plugins.use)
  capcomd plugins update <name> [--project] [--dry-run]
                                       Fetch it again from its source and show what changed (files, hash)
  capcomd plugins remove <name> [--project]   Remove an installed plugin (its data stays)
  capcomd plugins trust [<name>] [--yes]
                                       A project's plugins run only once you trust their content: shows what
                                       would run and asks; a changed file needs trusting again
  capcomd plugins allow-version <name>@<version> --accept-risk
                                       Let that exact version run on a capcomd its engines range leaves out
  capcomd plugins enable|disable <name>   Turn a plugin on or off: recorded in your config (plugins.<name>.enabled)
                                       and applied to the running daemon now; a built-in stays on (the
                                       watchdog aside)
  capcomd ui                            Launch the web UI

Options:
  --json        Machine-readable output (schema "${SCHEMA}"); run streams NDJSON
  --detach      With run: start in the background and print {runId}
  -h, --help    Show this help
  --version     Print the version (also: capcomd version)

Exit codes: 0 ok, 1 run failed, 2 usage, 3 not found, 4 engine unreachable
`;

/** `capcomd <command> … --help`: the usage lines of that command (each with the lines indented under it), or null when
 *  the help names no such command (the whole help is shown then). */
export function commandHelp(command: string, help = HELP): string | null {
  const lines = help.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^ {2}capcomd (\S+)/.exec(lines[i]!);
    if (!m || m[1] !== command) continue;
    out.push(lines[i]!);
    while (i + 1 < lines.length && /^ {6,}\S/.test(lines[i + 1]!) && !/^ {2}capcomd /.test(lines[i + 1]!)) out.push(lines[++i]!);
  }
  return out.length ? `\nUsage:\n${out.join("\n")}\n\nRun \`capcomd --help\` for every command.\n` : null;
}
