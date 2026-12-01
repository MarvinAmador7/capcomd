// The one Apple-project detector (src/config/apple-project.ts): root markers, the ios/ and macos/ level, and what it
// never counts.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { isAppleProject } from "../../src/config/apple-project";

const made: string[] = [];
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

/** A checkout with these entries: a name ending in "/" is a folder, anything else an empty file. */
function checkout(...entries: string[]): string {
  const root = mkdtempSync(join(tmpdir(), "capcomd-apple-"));
  made.push(root);
  for (const e of entries) {
    if (e.endsWith("/")) mkdirSync(join(root, e), { recursive: true });
    else { mkdirSync(join(root, e, ".."), { recursive: true }); writeFileSync(join(root, e), ""); }
  }
  return root;
}

describe("isAppleProject", () => {
  test("each marker at the root counts", () => {
    for (const marker of ["App.xcodeproj/", "App.xcworkspace/", "Package.swift", "Project.swift", "project.yml", "Podfile"]) {
      expect([marker, isAppleProject(checkout(marker))]).toEqual([marker, true]);
    }
  });

  test("Package.swift alone is enough, on purpose", () => {
    expect(isAppleProject(checkout("Package.swift", "Sources/Lib/Lib.swift"))).toBe(true);
  });

  test("React Native, Expo, Flutter and Capacitor keep it in ios/ or macos/", () => {
    expect(isAppleProject(checkout("package.json", "ios/App.xcworkspace/"))).toBe(true);
    expect(isAppleProject(checkout("pubspec.yaml", "ios/Runner.xcodeproj/"))).toBe(true);
    expect(isAppleProject(checkout("package.json", "ios/Podfile"))).toBe(true);
    expect(isAppleProject(checkout("pubspec.yaml", "macos/Runner.xcodeproj/"))).toBe(true);
  });

  test("looks one level down and no further", () => {
    expect(isAppleProject(checkout("ios/app/App.xcodeproj/"))).toBe(false);
    expect(isAppleProject(checkout("packages/native/Package.swift"))).toBe(false);
    expect(isAppleProject(checkout("android/", "ios/README.md"))).toBe(false);
  });

  test("a project that isn't Apple's, however many files it has", () => {
    expect(isAppleProject(checkout("package.json", "src/index.ts", "Cargo.toml", "go.mod", "project.yaml"))).toBe(false);
    // Near misses: a file named like a folder marker, a different case, a stray suffix.
    expect(isAppleProject(checkout("App.xcodeproj.bak", "package.swift", "Podfile.lock.txt"))).toBe(false);
  });

  test("dependencies and build output are never entered", () => {
    expect(isAppleProject(checkout("node_modules/dep/Package.swift", "node_modules/dep/Dep.xcodeproj/"))).toBe(false);
    expect(isAppleProject(checkout("Pods/Pods.xcodeproj/", ".build/Package.swift"))).toBe(false);
    expect(isAppleProject(checkout("ios/Pods/Pods.xcodeproj/", "ios/node_modules/x/Podfile"))).toBe(false);
    expect(isAppleProject(checkout("ios/.build/Package.swift"))).toBe(false);
  });

  test("a file named ios isn't a folder; a folder that doesn't exist isn't a project", () => {
    expect(isAppleProject(checkout("ios"))).toBe(false);
    expect(isAppleProject(join(tmpdir(), "capcomd-apple-does-not-exist"))).toBe(false);
  });
});
