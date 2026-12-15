import { expect, test } from "bun:test";
import { connectedCheck } from "../../src/verification/check-connection";

const answer = { passed: true, output: "finished", code: 0, timedOut: false };

test("direct checks use one live connection until the answer, even when HTTP is unusable", async () => {
  const events: string[] = [];
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const actor = {
    runCheck() { throw new Error("idle HTTP request"); },
    connect() {
      events.push("open");
      return {
        async runCheck(command: string) { events.push(command); await pending; return answer; },
        async dispose() { events.push("close"); },
      };
    },
  };
  const result = connectedCheck(actor, "suite");
  expect(events).toEqual(["open", "suite"]);
  finish();
  expect(await result).toEqual(answer);
  expect(events).toEqual(["open", "suite", "close"]);
});

test("a lost answer is never retried and closing cannot replace the original error", async () => {
  let attempts = 0, closed = 0;
  const error = new Error("connection lost after dispatch");
  const actor = { connect: () => ({
    async runCheck() { attempts++; throw error; },
    async dispose() { closed++; throw new Error("already disconnected"); },
  }) };
  expect(await connectedCheck(actor, {}).catch(e => e)).toBe(error);
  expect([attempts, closed]).toEqual([1, 1]);
});

test("a refused action may retry on a fresh connection after closing the first", async () => {
  const events: string[] = [];
  let n = 0;
  const actor = { connect() {
    const id = ++n;
    return {
      async runCheck() {
        events.push("ask" + id);
        if (id === 1) throw Object.assign(new Error("busy"), { code: "overloaded", metadata: { retry_after_ms: 1 } });
        return answer;
      },
      async dispose() { events.push("close" + id); },
    };
  } };
  expect(await connectedCheck(actor, {})).toEqual(answer);
  expect(events).toEqual(["ask1", "close1", "ask2", "close2"]);
});
