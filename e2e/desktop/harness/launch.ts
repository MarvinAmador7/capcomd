// The app's launch arguments, in ONE place. The desktop engine launches the app with a minimal environment (no CAPCOMD_*),
// so everything the test copy needs travels as UserDefaults overrides: `-name value`.
import { tokenLaunchArguments } from "./token.ts";
import type { State } from "./state.ts";

export type LaunchArguments = Record<string, string | number>;

/** What a test copy needs to reach the throwaway daemon and skip onboarding. */
export function launchArguments(s: Pick<State, "socket" | "tokenPath">, extra: LaunchArguments = {}): LaunchArguments {
  return {
    "capcomd.socketPath": s.socket,
    ...tokenLaunchArguments(s.tokenPath),
    "capcomd.onboarding.finished": "YES",
    ...extra,
  };
}

/** Two explicit system accents (the accent test compares them; the Mac's own accent may already be Blue). */
export const ACCENTS: Record<string, LaunchArguments> = {
  "accent-blue": { AppleAccentColor: 4, AppleHighlightColor: "0.698 0.843 1.000 Blue" },
  "accent-red": { AppleAccentColor: 0, AppleHighlightColor: "1.000000 0.733333 0.721569 Red" },
};
