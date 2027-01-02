#!/bin/bash
# Fake `claude` for adapter tests. Behaviour is selected by markers in the -p prompt:
#   [leak] print the API key everywhere   [sleep] hang   [nochange] edit nothing   [fail] error result
#   [slow] keep working for ~5s, one event every 0.25s (liveness)
#   [slower] the same for ~10s (liveness: longer than its stuck window on a slow runner)
#   [quota] or [quota:N] edit, then stop at a plan usage limit resetting in N seconds (default 3600), as
#           claude 2.1.303 does; a resumed run (its prompt says it was stopped earlier) works normally
#   [steady] edit, then keep working for ~3s (checkpoints, supervisor heartbeats)
#   [editing:N] edit, then change a file every 0.25 s for N s (its files changing between checkpoints, plugin API §16.4)
#   [command:N] edit, then run one Bash command that takes N s with nothing said meanwhile (a foreground command)
#   [command-lost] edit, then start a Bash call whose result never comes: its turn ends without it
#   [command-ended] edit, then run a 1 s Bash command, then keep talking for ~3 s in the same turn (no command runs)
#   [quiet:N] edit, then say nothing, change nothing and run nothing for N s (stalled, to the watchdog)
#   [spend] edit, then keep working for ~10s, each message reporting 100k output tokens (live spend)
#   [spin] or [spin:N] edit, then make the same Read call N times (default 30, 0.15s apart), then finish normally (stuck: spinning)
#           [spin-checkpoint:K]: after the Kth call, wait (up to 30 s) until the supervisor has made a checkpoint (its
#           outbox says so), as the spinning notice at K repeats asks for one, so a stop that comes K calls later can't
#           kill it first however slow the machine
#   [failing] or [failing:N] edit, then N times (default 30) run the same failing command and try another edit, the
#           error differing only in numbers, then finish normally (stuck: failing)
#   [listen] edit, then work for ~8s ([listen:N]: ~N s), writing each message it reads on stdin to messages.txt (send mid-run)
#   [listen-once:N] the same, but done listening once it has heard one message (at most ~N s)
#   [steps] read two files (thinking in between) before the edit and run the tests after it, all inside a second (agent.step)
#   [chat] its final message reads like chat, not like a commit subject
#   [review-check] (a reviewer) run sh check.sh in the checkout; the final message is a verdict saying whether it passed
#   [title:WORDS] name its tab: a Bash call `capcomd title "WORDS"`, run (the shim's answer and exit code in ../title-out.txt)
#   [title-chained:WORDS] a Bash call `capcomd title WORDS && rm -rf /`, never run (not a rename)
#   [job:N] start a background job of N seconds with `capcomd job start` (0: one that answers in the foreground)
#   [hold:N] the first run works N seconds (default 30) before editing (a daemon restart mid-run); a run started again
#           in the same work dir finishes at once. Each run logs start, stopped (on SIGTERM) and finished to ../hold.log
#   [linger] after its result (its turn ended), keep running ~6s before it exits, as a CLI still open for a next turn
#   [commit] commit its edit locally (git commit), as an agent that commits its own work does
#   [peek:REF] fetch REF (a ref outside refs/heads, e.g. a helper's checkpoint) and check it out detached, to read it
#   [session-folder] (with --session-id) also write a subagent's file in the session's <id>/ folder, as long sessions have
#   [session-secret] (with --session-id) its session file holds its API key in a tool result, and a "token" field
#   [ask] (ADR-026 §4) a Bash call `capcomd ask "…" --recommend "100 req/min" --option "500 req/min" --why … --holds …`
#           (its answer in ../ask-out.txt), then its turn ends at once, changing nothing; a resumed or continued run (the
#           answer is its prompt) works normally
#   [ask-parent] (a lead) spawn a child "[ask] …" and `capcomd await <child> --wake`; then each message on stdin that
#           names a question (qst-…) is answered: `capcomd answer <qst> --recommended` (../answer-out.txt), or with
#           [pass-up] `capcomd answer <qst> --up`; after an answer it waits on the child again (`await --wake`)
#   [propose] or [propose:NAME] (capability profiles.propose) a Bash call `capcomd profile propose load-checker (or NAME) --extends worker --set …
#           --persona-file …` (its answer in ../propose-out.txt), then its turn ends at once; a message (or a continued
#           prompt) that says "Spawn it now" makes it spawn that profile (`capcomd spawn --profile load-checker`, its answer
#           in ../spawn-out.txt) and finish; any other message is written to ../messages.txt and it finishes
#   [wake-every:N] a Bash call `capcomd wake --every Ns --times 2` (a recurring check-in), then its turn ends
# With --input-format stream-json (the supervisor feeds it), the prompt is the first stdin message, and after its
# result it answers further messages until stdin closes, as claude does.
# Sessions (ADR-026 §2), as claude 2.1.303 keeps them: --session-id ID writes $HOME/.claude/projects/<slug of $PWD>/ID.jsonl
# (a line per message); --resume ID appends to that file in this directory's project folder, after writing how many
# lines it found and its first user message to ../resumed.txt, or fails (exit 1, "No conversation found …") without it.
# A ../lose-session file (once) makes a --resume lose its session first, as a CLI too far apart from the saved one would.
prompt=""; stream=0; args=("$@"); sid=""; resume=""
while [ $# -gt 0 ]; do case "$1" in
  -p) case "${2:-}" in -*|"") shift;; *) prompt="$2"; shift 2;; esac;;
  --input-format) [ "${2:-}" = stream-json ] && stream=1; shift 2;;
  --session-id) sid="$2"; shift 2;;
  --resume) resume="$2"; sid="$2"; shift 2;;
  *) shift;; esac; done
text_of() { node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).message.content))}catch{}})'; }
sfile=""
if [ -n "$sid" ]; then
  sdir="$HOME/.claude/projects/$(printf '%s' "$PWD" | sed 's/[^a-zA-Z0-9]/-/g')"; sfile="$sdir/$sid.jsonl"
  if [ -n "$resume" ]; then
    [ -f ../lose-session ] && rm -f ../lose-session "$sfile"
    if [ ! -f "$sfile" ]; then echo "No conversation found with session ID: $resume" >&2; exit 1; fi
    { echo "lines=$(wc -l < "$sfile" | tr -d ' ')"; head -1 "$sfile"; } > ../resumed.txt
  else mkdir -p "$sdir"; : > "$sfile"; fi
fi
if [ "$stream" = 1 ]; then IFS= read -r first; prompt=$(printf '%s' "$first" | text_of); fi
if [ -n "$sfile" ]; then
  printf '{"type":"user","sessionId":"%s","cwd":"%s","message":{"role":"user","content":%s}}\n' "$sid" "$PWD" "$(printf '%s' "$prompt" | node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>process.stdout.write(JSON.stringify(s)))')" >> "$sfile"
  case "$prompt" in *"[session-secret]"*)
    printf '{"type":"user","sessionId":"%s","toolUseResult":{"stdout":"the key is %s"},"auth":{"token":"plain-token-value"}}\n' "$sid" "$ANTHROPIC_API_KEY" >> "$sfile";;
  esac
  case "$prompt" in *"[session-folder]"*)
    mkdir -p "$sdir/$sid/subagents" && printf '{"type":"assistant","message":{"content":"a subagent"}}\n' > "$sdir/$sid/subagents/agent-a1.jsonl";;
  esac
fi
printf '%s' "$prompt" > ../prompt-seen.txt
{ printf '%s\n' "${args[@]}"; [ -n "$ANTHROPIC_API_KEY" ] && echo "KEY_PRESENT"; } > ../argv.txt
printf '%s' "$ANTHROPIC_API_KEY" > ../keyseen.txt
# The variables agent.preparing's plugins set (tests/subagents/profile-skills.test.ts): PLUGIN_*.
env | grep '^PLUGIN_' | sort > ../plugin-env.txt
echo "oauth=${CLAUDE_CODE_OAUTH_TOKEN:+set} apikey=${ANTHROPIC_API_KEY:+set}" > ../authseen.txt
emit() { printf '%s\n' "$1"; }
emit "{\"type\":\"system\",\"subtype\":\"init\",\"session_id\":\"${sid:-s1}\",\"tools\":[\"Read\",\"Edit\"],\"model\":\"fake\"}"
case "$prompt" in *"[leak]"*)
  emit "{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"my key is $ANTHROPIC_API_KEY\"}]}}"
  echo "stderr leak $ANTHROPIC_API_KEY" >&2;;
esac
case "$prompt" in *"[sleep]"*) sleep 120;; esac
case "$prompt" in *"[title:"*)
  t=$(printf '%s' "$prompt" | sed -n 's/.*\[title:\([^]]*\)\].*/\1/p')
  emit "{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"tool_use\",\"id\":\"n1\",\"name\":\"Bash\",\"input\":{\"command\":\"capcomd title \\\"$t\\\"\"}}]}}"
  { capcomd title "$t"; echo "exit $?"; } > ../title-out.txt 2>&1
  emit "{\"type\":\"user\",\"message\":{\"content\":[{\"type\":\"tool_result\",\"tool_use_id\":\"n1\",\"content\":\"$(head -1 ../title-out.txt | tr -d '"\\')\"}]}}";;
esac
# [job:N]: a Bash call `capcomd job start` of a command that takes N seconds (0: one that ends at once), its answer in
# job-start.txt; then the turn ends and a result message (on stdin) is written to messages.txt, as any message is
case "$prompt" in *"[job:"*)
  n=$(printf '%s' "$prompt" | sed -n 's/.*\[job:\([0-9]*\)\].*/\1/p')
  emit '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"j1","name":"Bash","input":{"command":"capcomd job start -- build"}}]}}'
  if [ "${n:-0}" = 0 ]; then capcomd job start --label quick -- 'echo quick-ok' > job-start.txt 2>&1
  else capcomd job start --label build --foreground-ms 500 -- "sleep $n; echo built-ok" > job-start.txt 2>&1; fi
  emit '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"j1","content":"started"}]}}';;
esac
# [wake-in:N] / [wake-check] / [wake-await] (ADR-026 §3, waits between turns): a Bash call that arms a wake and returns at once (its
# answer and the time it took in wake-start.txt): a check-in N seconds from now, the end of a `capcomd check` of the
# run's target, or the end of a child it spawns (`capcomd await <child> --wake`).
# Then the turn ends; the wake-up message (on stdin) is written to messages.txt, as any message is
case "$prompt" in *"[wake-in:"*|*"[wake-check]"*|*"[wake-await]"*)
  emit '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"w1","name":"Bash","input":{"command":"capcomd wake"}}]}}'
  # Only the requested wake operation is timed. Spawning the child is separate setup.
  time_wake() {
    t0=$(node -e 'process.stdout.write(String(Date.now()))')
    capcomd "$@" > wake-start.txt 2>&1
    t1=$(node -e 'process.stdout.write(String(Date.now()))')
    echo "took-ms $((t1 - t0))" >> wake-start.txt
  }
  case "$prompt" in *"[wake-in:"*)
    n=$(printf '%s' "$prompt" | sed -n 's/.*\[wake-in:\([0-9]*\)\].*/\1/p')
    time_wake wake --in-ms "$((n * 1000))" --note "look at the build again";;
  *"[wake-await]"*)
    kid=$(capcomd spawn --profile lead --task "[steady] child work" --key kid | node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>process.stdout.write(JSON.parse(s).agentId||""))')
    time_wake await "$kid" --wake --note "verify and merge it";;
  *) time_wake check --wake --note "merge it if green";; esac
  emit '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"w1","content":"armed"}]}}';;
esac
# [ask]: ask and stop (ADR-026 §4): its turn ends right after the ask, with nothing changed
case "$prompt" in *"[ask]"*)
  emit '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"q1","name":"Bash","input":{"command":"capcomd ask"}}]}}'
  printf 'free tier\nlimit: 100\nburst: 20\n' > ../limits.txt
  capcomd ask "Ship the limiter at 100 or 500 req/min?" --recommend "100 req/min :: Matches the docs" --option "500 req/min" --file ../limits.txt:2 --why "The docs set the free tier at 100." --holds "write tests" > ../ask-out.txt 2>&1
  emit '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"q1","content":"asked"}]}}'
  emit '{"type":"result","subtype":"success","is_error":false,"num_turns":1,"total_cost_usd":0.01,"result":"Asked the planner which limit to ship."}'
  # The answer reached it while its CLI was still open (warm): it does the work in this same turn.
  if [ "$stream" = 1 ]; then while IFS= read -r line; do printf '%s\n' "$line" | text_of >> ../messages.txt; printf '\n' >> ../messages.txt
    mkdir -p src && printf 'export const sum = (a: number, b: number) => a + b;\n' > src/sum.ts
    emit '{"type":"result","subtype":"success","is_error":false,"num_turns":1,"total_cost_usd":0,"result":"fixed sum"}'; done; fi
  exit 0;;
esac
# [propose]: propose a profile and stop; its continuation spawns it when the user created it
spawn_proposed() {
  emit '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"p2","name":"Bash","input":{"command":"capcomd spawn --profile load-checker"}}]}}'
  pname=$(printf '%s' "$1" | sed -n 's/.*capcomd spawn --profile \([a-z0-9._-]*\).*/\1/p')
  capcomd spawn --profile "${pname:-load-checker}" --task "[steady] run the load tests" --key lc > ../spawn-out.txt 2>&1
  emit '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"p2","content":"spawned"}]}}'
  emit '{"type":"result","subtype":"success","is_error":false,"num_turns":1,"total_cost_usd":0,"result":"spawned load-checker"}'
}
case "$prompt" in *"Spawn it now"*) printf '%s\n' "$prompt" >> ../messages.txt; spawn_proposed "$prompt"; exit 0;; esac
case "$prompt" in *"[propose]"*|*"[propose:"*)
  pname=$(printf '%s' "$prompt" | sed -n 's/.*\[propose:\([a-z0-9._-]*\)\].*/\1/p'); pname=${pname:-load-checker}
  emit '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"p1","name":"Bash","input":{"command":"capcomd profile propose"}}]}}'
  printf 'You are load-checker. You run the k6 scripts against staging and read the report.\n' > ../soul.md
  capcomd profile propose "$pname" --extends worker --set limits.maxTurns=20 --set 'tools.allowed=["Read","Bash(k6 run:*)"]' --set harness.model=claude-opus-5-5 \
    --persona-file ../soul.md --why "None of the profiles runs k6 against staging." --holds "run load tests" > ../propose-out.txt 2>&1
  emit '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"p1","content":"proposed"}]}}'
  emit '{"type":"result","subtype":"success","is_error":false,"num_turns":1,"total_cost_usd":0.01,"result":"Proposed a profile to the user."}'
  if [ "$stream" = 1 ]; then while IFS= read -r line; do m=$(printf '%s' "$line" | text_of); printf '%s\n' "$m" >> ../messages.txt
    case "$m" in *"Spawn it now"*) spawn_proposed "$m";; *) emit '{"type":"result","subtype":"success","is_error":false,"num_turns":1,"total_cost_usd":0,"result":"went on without it"}';; esac; done; fi
  exit 0;;
esac
case "$prompt" in *"[ask-parent]"*)
  emit '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"q2","name":"Bash","input":{"command":"capcomd spawn"}}]}}'
  kid=$(capcomd spawn --profile lead --task "[ask] the request limiter" --key kid | node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>process.stdout.write(JSON.parse(s).agentId||""))')
  capcomd await "$kid" --wake --note "answer its question" > wake-start.txt 2>&1
  emit '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"q2","content":"armed"}]}}';;
esac
case "$prompt" in *"[wake-every:"*)
  n=$(printf '%s' "$prompt" | sed -n 's/.*\[wake-every:\([0-9]*\)\].*/\1/p')
  emit '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"w2","name":"Bash","input":{"command":"capcomd wake --every"}}]}}'
  capcomd wake --every "${n}s" --times 2 --note "look at CI" > ../every-start.txt 2>&1
  emit '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"w2","content":"booked"}]}}';;
esac
# [wake-mid]: a wake that fires while its turn is still running (a check-in 1 s from now; the turn goes on for 3 s), so its
# message is on stdin before the turn's result; the turn answering that message then arms a second wake (`capcomd check
# --wake`, answered in ../wake2.txt): the CLI must still be reading stdin when it fires (see the loop at the end)
case "$prompt" in *"[wake-mid]"*)
  emit '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"wm","name":"Bash","input":{"command":"capcomd wake --in-ms 1000"}}]}}'
  capcomd wake --in-ms 1000 --note "first" > ../wake1.txt 2>&1
  sleep 3
  emit '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"wm","content":"armed"}]}}';;
esac
# [title-chained:WORDS]: a Bash call that names the tab and does something else too (never run): not a rename
case "$prompt" in *"[title-chained:"*)
  t=$(printf '%s' "$prompt" | sed -n 's/.*\[title-chained:\([^]]*\)\].*/\1/p')
  emit "{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"tool_use\",\"id\":\"n2\",\"name\":\"Bash\",\"input\":{\"command\":\"capcomd title $t && rm -rf /\"}}]}}"
  emit '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"n2","content":"refused"}]}}';;
esac
case "$prompt" in *"[hold:"*)
  n=$(printf '%s' "$prompt" | sed -n 's/.*\[hold:\([0-9]*\)\].*/\1/p')
  again=0; [ -f ../hold.log ] && again=1
  echo start >> ../hold.log
  trap 'echo stopped >> ../hold.log; exit 143' TERM
  [ "$again" = 1 ] || sleep "${n:-30}";;
esac
case "$prompt" in *"[slower]"*)
  for i in $(seq 1 40); do sleep 0.25; emit "{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"step $i\"}]}}"; done;;
*"[slow]"*)
  for i in $(seq 1 20); do sleep 0.25; emit "{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"step $i\"}]}}"; done;;
esac
if [[ "$prompt" == *"[fail]"* ]]; then
  emit '{"type":"result","subtype":"error_during_execution","is_error":true,"num_turns":1,"total_cost_usd":0.01}'
  exit 1
fi
case "$prompt" in *"[steps]"*)
  emit '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"r1","name":"Read","input":{"file_path":"src/sum.ts"}}]}}'
  emit '{"type":"assistant","message":{"content":[{"type":"text","text":"Now the test."}]}}'
  emit '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"r2","name":"Read","input":{"file_path":"src/sum.test.ts"}}]}}';;
esac
emit '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Edit","input":{"file_path":"src/sum.ts"}}]}}'
if [[ "$prompt" != *"[nochange]"* ]]; then
  mkdir -p src && printf 'export const sum = (a: number, b: number) => a + b;\n' > src/sum.ts
fi
case "$prompt" in *"[steps]"*)
  emit '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"b1","name":"Bash","input":{"command":"bun test"}}]}}'
  emit '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"b1","content":"1 pass"}]}}';;
esac
case "$prompt" in *"[spin"*)
  n=$(printf '%s' "$prompt" | sed -n 's/.*\[spin:\([0-9]*\)\].*/\1/p')
  k=$(printf '%s' "$prompt" | sed -n 's/.*\[spin-checkpoint:\([0-9]*\)\].*/\1/p')
  for i in $(seq 1 "${n:-30}"); do sleep 0.15
    emit "{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"tool_use\",\"id\":\"s$i\",\"name\":\"Read\",\"input\":{\"file_path\":\"src/sum.ts\"}}]}}"
    emit "{\"type\":\"user\",\"message\":{\"content\":[{\"type\":\"tool_result\",\"tool_use_id\":\"s$i\",\"content\":\"export const sum = 1\"}]}}"
    if [ "$i" = "${k:-}" ]; then
      for _ in $(seq 1 300); do grep -q '"type":"checkpoint"' ../outbox.jsonl 2>/dev/null && break; sleep 0.1; done
    fi
  done;;
esac
case "$prompt" in *"[failing"*)
  n=$(printf '%s' "$prompt" | sed -n 's/.*\[failing:\([0-9]*\)\].*/\1/p')
  for i in $(seq 1 "${n:-30}"); do sleep 0.15
    emit "{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"tool_use\",\"id\":\"f$i\",\"name\":\"Bash\",\"input\":{\"command\":\"bun test\"}}]}}"
    emit "{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"tool_use\",\"id\":\"e$i\",\"name\":\"Edit\",\"input\":{\"file_path\":\"src/sum.ts\",\"attempt\":$i}}]}}"
    emit "{\"type\":\"user\",\"message\":{\"content\":[{\"type\":\"tool_result\",\"tool_use_id\":\"f$i\",\"is_error\":true,\"content\":\"sum.test.ts:$i expected 3, received $((i * 7)) (${i}ms)\"}]}}"
  done;;
esac
case "$prompt" in *"[spend]"*)
  for i in $(seq 1 40); do sleep 0.25
    emit "{\"type\":\"assistant\",\"message\":{\"id\":\"msg_$i\",\"model\":\"claude-opus-5-5\",\"usage\":{\"input_tokens\":10,\"output_tokens\":100000},\"content\":[{\"type\":\"text\",\"text\":\"step $i\"}]}}"
  done;;
esac
case "$prompt" in *"stopped earlier by your provider's usage limit"*) ;; *"[quota"*)
  secs=$(printf '%s' "$prompt" | sed -n 's/.*\[quota:\([0-9]*\)\].*/\1/p')
  reset=$(( $(date +%s) + ${secs:-3600} ))
  info="{\"status\":\"rejected\",\"resetsAt\":$reset,\"rateLimitType\":\"five_hour\"}"
  emit "{\"type\":\"rate_limit_event\",\"rate_limit_info\":$info,\"session_id\":\"s1\"}"
  emit "{\"type\":\"assistant\",\"message\":{\"model\":\"<synthetic>\",\"content\":[{\"type\":\"text\",\"text\":\"You've hit your session limit · resets 3pm (UTC)\"}]},\"error\":\"rate_limit\",\"is_api_error_message\":true,\"api_error_status\":429,\"api_error\":\"usage_limit_reached\",\"api_error_params\":{\"rate_limit_info\":$info}}"
  emit '{"type":"result","subtype":"success","is_error":true,"num_turns":2,"total_cost_usd":0,"result":"You'"'"'ve hit your session limit · resets 3pm (UTC)","api_error_status":429,"api_error":"usage_limit_reached"}'
  exit 1;;
esac
case "$prompt" in *"[steady]"*)
  for i in $(seq 1 12); do sleep 0.25; emit "{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"step $i\"}]}}"; done;;
esac
case "$prompt" in *"[editing:"*)
  n=$(printf '%s' "$prompt" | sed -n 's/.*\[editing:\([0-9]*\)\].*/\1/p')
  for i in $(seq 1 $(( n * 4 ))); do sleep 0.25; echo "line $i" >> src/notes.txt
    emit "{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"tool_use\",\"id\":\"w$i\",\"name\":\"Write\",\"input\":{\"file_path\":\"src/notes.txt\",\"line\":$i}}]}}"; done;;
esac
case "$prompt" in *"[command:"*)
  n=$(printf '%s' "$prompt" | sed -n 's/.*\[command:\([0-9]*\)\].*/\1/p')
  emit '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"c1","name":"Bash","input":{"command":"npm test"}}]}}'
  sleep "$n"
  emit '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"c1","content":"all passed"}]}}';;
esac
case "$prompt" in *"[quiet:"*) sleep "$(printf '%s' "$prompt" | sed -n 's/.*\[quiet:\([0-9]*\)\].*/\1/p')";; esac
case "$prompt" in *"[command-ended]"*)
  emit '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"c3","name":"Bash","input":{"command":"npm test"}}]}}'
  sleep 1
  emit '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"c3","content":"all passed"}]}}'
  for i in $(seq 1 12); do sleep 0.25; emit "{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"thinking $i\"}]}}"; done;;
esac
case "$prompt" in *"[command-lost]"*)
  emit '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"c2","name":"Bash","input":{"command":"npm test"}}]}}';;
esac
case "$prompt" in *"[listen]"*|*"[listen:"*|*"[listen-once:"*)
  # (A prompt rebuilt from its thread holds the task's and the message's: the last one counts.)
  n=$(printf '%s' "$prompt" | sed -n 's/.*\[listen\(-once\)\{0,1\}:\([0-9]*\)\].*/\2/p' | tail -1)
  once=0; case "$prompt" in *"[listen-once:"*) once=1;; esac
  for i in $(seq 1 "${n:-8}"); do
    # Wait up to 1 s for a message's first byte, then read the rest of its line without a timeout: a timeout in the
    # middle of a line throws away what it read, and a long line can arrive in pieces (or just take a while to read).
    if [ "$stream" = 1 ] && IFS= read -r -t 1 -n 1 c; then
      [ -z "$c" ] && continue
      IFS= read -r line; line="$c$line"
      printf '%s\n' "$line" | text_of >> messages.txt; printf '\n' >> messages.txt
      emit '{"type":"assistant","message":{"content":[{"type":"text","text":"heard a message"}]}}'
      [ "$once" = 1 ] && break
    else [ "$stream" = 1 ] || sleep 1; emit '{"type":"assistant","message":{"content":[{"type":"text","text":"working"}]}}'; fi
  done;;
esac
# [thread]: a markdown message and a timed tool call, for the thread items (harness.v1 GET …/thread)
case "$prompt" in *"[thread]"*)
  emit '{"type":"assistant","message":{"id":"msg_plan","content":[{"type":"thinking","thinking":"Plan the backfill first."}]}}'
  emit '{"type":"assistant","message":{"id":"msg_plan","content":[{"type":"text","text":"## Plan\n\n- Normalize emails\n- Fan out on `ids/v1`\n\n```sql\nSELECT 1;\n```\n\n| shard | rows |\n|--|--:|\n| 1 | 10 |\n\nSee [the schema](ids/v1/schema.json)."}]}}'
  emit '{"type":"assistant","message":{"id":"msg_glob","content":[{"type":"tool_use","id":"g1","name":"Glob","input":{"pattern":"**/*.ts"}}]}}'
  sleep 0.5
  emit '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"g1","content":"src/sum.ts"}]},"tool_use_result":{"filenames":["src/sum.ts"],"durationMs":412,"numFiles":1}}';;
esac
# [wip]: edit, then hang (a limit with work to keep); a resumed run (paused, then `capcomd resume`) finishes normally
case "$prompt" in *"stopped earlier by"*) ;; *"[wip]"*) sleep 120;; esac
emit '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]}}'
result="fixed sum"
[[ "$prompt" == *"[leak]"* ]] && result="done with $ANTHROPIC_API_KEY"
[[ "$prompt" == *"[chat]"* ]] && result="All three fixes are in, and the tests pass."
# [review-check]: a reviewer that runs the project's tests (sh check.sh) in its checkout and gives that as its verdict
if [[ "$prompt" == *"[review-check]"* ]]; then
  if sh ./check.sh >/dev/null 2>&1; then result='{\"passed\":true,\"reasons\":[\"check.sh passes\"]}'; else result='{\"passed\":false,\"reasons\":[\"check.sh fails\"]}'; fi
fi
# [consolidate:ID]: a consolidator (ADR-025 §5.2) whose final message is one memory change consolidating candidate ID
case "$prompt" in *"[consolidate:"*)
  cid=$(printf '%s' "$prompt" | sed -n 's/.*\[consolidate:\([^]]*\)\].*/\1/p')
  result="I read the candidates and the memory.\\n\\n\`\`\`json\\n{\\\"context\\\": [{\\\"title\\\": \\\"Sum helper\\\", \\\"text\\\": \\\"src/sum.ts adds numbers; the test in src/sum.test.ts covers negatives.\\\", \\\"from\\\": [\\\"$cid\\\"]}]}\\n\`\`\`";;
esac
case "$prompt" in *"[peek:"*)
  ref=$(printf '%s' "$prompt" | sed -n 's/.*\[peek:\([^]]*\)\].*/\1/p')
  git fetch -q origin "$ref" >/dev/null 2>&1 && git checkout -q --detach FETCH_HEAD >/dev/null 2>&1;;
esac
case "$prompt" in *"[commit]"*) git add -A >/dev/null 2>&1 && git -c user.name=fake -c user.email=fake@x commit -qm "fake commit" >/dev/null 2>&1;; esac
[ -n "$sfile" ] && printf '{"type":"assistant","sessionId":"%s","message":{"role":"assistant","content":"%s"}}\n' "$sid" "$result" >> "$sfile"
# A turn-end enforcement test needs a receipt from the still-running CLI, even if startup took a while.
case "$prompt" in *"[observe-stop]"*) trap 'echo stopped > ../turn-stop; exit 143' TERM;; esac
emit "{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":false,\"num_turns\":3,\"total_cost_usd\":0.123,\"result\":\"$result\"}"
case "$prompt" in *"[hold:"*) echo finished >> ../hold.log;; esac
case "$prompt" in *"[linger]"*) sleep 6;; esac
case "$prompt" in *"[observe-stop]"*) trap - TERM; echo completed > ../turn-stop;; esac
# Fed on stdin: answer what comes after the result, until the input ends.
if [ "$stream" = 1 ]; then
  while IFS= read -r line; do
    printf '%s\n' "$line" | text_of >> messages.txt; printf '\n' >> messages.txt
    # [ask-parent]: a message naming a child's question is answered (or passed up)
    case "$prompt" in *"[ask-parent]"*)
      qid=$(printf '%s' "$line" | grep -o 'qst-[A-Za-z0-9_-]*' | head -1)
      if [ -n "$qid" ]; then case "$prompt" in *"[pass-up]"*) capcomd answer "$qid" --up >> ../answer-out.txt 2>&1;;
        *) capcomd answer "$qid" --recommended --note "the docs win" >> ../answer-out.txt 2>&1; capcomd await "$kid" --wake --note "verify it" > ../rewait.txt 2>&1;; esac; fi;;
    esac
    [ -n "$sfile" ] && printf '%s\n' "$line" >> "$sfile"
    # [wake-mid]: the turn that answers the first wake-up arms the second wake
    # (it works a while first, as a turn does: long enough for a supervisor that closed the input at the first result to have done so)
    case "$prompt" in *"[wake-mid]"*) [ -f ../wake2.txt ] || { sleep 2.5; capcomd check --wake --note "second" > ../wake2.txt 2>&1; };; esac
    emit '{"type":"result","subtype":"success","is_error":false,"num_turns":1,"total_cost_usd":0,"result":"answered"}'
  done
fi
