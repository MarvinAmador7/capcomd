import { expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { TITLE_SHIM } from "../../src/primitives/title-shim.gen";
import * as shared from "../../src/share/worker/shared.gen";

// The uploaded shim is a generated copy of title-rules.mjs (scripts/gen-title-shim.ts); it must not drift.
test("the generated naming shim is title-rules.mjs, verbatim", () => {
  expect(TITLE_SHIM).toBe(readFileSync(join(import.meta.dir, "../../src/primitives/title-rules.mjs"), "utf8"));
});

// Likewise what a shared page's program has of this Mac's code (scripts/gen-share-sources.ts).
test("a shared page's program has the same code as this Mac, verbatim", () => {
  for (const [name, file] of [["lists", "artifacts/lists.js"], ["standin", "artifacts/standin.js"], ["spell", "vault/spell.js"]] as const) expect(shared[name]).toBe(readFileSync(join(import.meta.dir, "../../src", file), "utf8"));
});
