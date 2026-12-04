// The app's launch arguments, in ONE place. The desktop engine launches the app with a minimal environment (no CAPCOMD_*),
// so everything the test copy needs travels as UserDefaults overrides: `-name value`.
import { tokenLaunchArguments } from "./token.ts";
import type { State } from "./state.ts";

export type LaunchArguments = Record<string, string | number>;

/**
 * What a test copy needs to reach the throwaway daemon and skip onboarding, and to stay out of the way: `-capcomd.backdrop YES`
 * makes the app run behind everything (it never activates itself and keeps every window at the desktop's level, so the person
 * at the Mac is never interrupted by the window that tests drive; BackdropMode in the app). The accent targets are launched
 * without it: an inactive or covered window paints grey, so those need the window in front (`--headed`).
 */
export function launchArguments(s: Pick<State, "socket" | "tokenPath"> & { deskControl?: string }, extra: LaunchArguments = {}): LaunchArguments {
  const accent = Object.keys(extra).some((k) => k.startsWith("Apple") && k.includes("Accent"));
  return {
    "capcomd.socketPath": s.socket,
    ...tokenLaunchArguments(s.tokenPath),
    "capcomd.onboarding.finished": "YES",
    // The debug control folder (DeskDebug, debug builds only): a test writes `cmd` lines there (`folder <path>`: a folder picked,
    // as the Open panel would, which logical input cannot reach) and reads `state.txt`. Files only; no input on the screen.
    ...(s.deskControl ? { "capcomd.deskControl": s.deskControl } : {}),
    ...(accent ? {} : { "capcomd.backdrop": "YES" }),
    ...extra,
  };
}

/** Two explicit system accents (the accent test compares them; the Mac's own accent may already be Blue). */
export const ACCENTS: Record<string, LaunchArguments> = {
  "accent-blue": { AppleAccentColor: 4, AppleHighlightColor: "0.698 0.843 1.000 Blue" },
  "accent-red": { AppleAccentColor: 0, AppleHighlightColor: "1.000000 0.733333 0.721569 Red" },
};
