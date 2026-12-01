// The one answer to "is this an Apple project?": a checkout that builds with Xcode or the Swift package manager, which a
// Linux guest (Docker, a VM) can't run, so its agents belong on This Mac (ADR-028, amended 2026-12-01). Used by
// `capcomd setup` (the iOS Simulator hint), the worktrees' env (CAPCOMD_WORKTREE_APPLE) and GET /v1/projects/known
// (`apple`, which the app uses to default to Local and to dim Isolated).
// A shallow look, never a walk: the checkout's own entries, then the entries of ios/ and macos/ (React Native, Expo,
// Flutter and Capacitor keep the native project one level down). node_modules, Pods and .build are never entered: a
// folder is only listed, so what they hold (a dependency's own .xcodeproj) can't make a project Apple.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** Entries that mark an Apple project, by exact name. Package.swift alone counts, on purpose: a Swift package builds
 *  for macOS and its tests need a Mac toolchain even when it has no .xcodeproj. */
const FILES = new Set(["Package.swift", "Project.swift", "project.yml", "Podfile"]);
/** Entries that mark one by extension: an Xcode project or workspace is a folder named so. */
const EXTENSIONS = /\.(xcodeproj|xcworkspace)$/;
/** Where the native project sits in cross-platform frameworks. */
const NATIVE_DIRS = ["ios", "macos"] as const;

const marks = (name: string): boolean => FILES.has(name) || EXTENSIONS.test(name);
const entries = (dir: string): string[] => { try { return readdirSync(dir); } catch { return []; } };
const isDir = (p: string): boolean => { try { return statSync(p).isDirectory(); } catch { return false; } };

/** Does the checkout at `root` look like an Apple project? False for a folder that doesn't exist or can't be read. */
export function isAppleProject(root: string): boolean {
  const top = entries(root);
  if (top.some(marks)) return true;
  return NATIVE_DIRS.some((d) => top.includes(d) && isDir(join(root, d)) && entries(join(root, d)).some(marks));
}
