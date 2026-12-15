import { retryOverloaded } from "../core/engine-retry";
import type { ChecksResult } from "../merge/verify";

/** An idle HTTP request can time out while the verifier still owns a running
 * command. Keep this one action on the engine's live connection until it
 * answers. Only an explicit, pre-execution overload refusal allows resubmission. */
export function connectedCheck<T>(actor: {
  connect(): { runCheck(input: T): Promise<ChecksResult>; dispose(): Promise<void> };
}, input: T): Promise<ChecksResult> {
  return retryOverloaded(async () => {
    const connection = actor.connect();
    try {
      return await connection.runCheck(input);
    } finally {
      await connection.dispose().catch(() => {});
    }
  });
}
