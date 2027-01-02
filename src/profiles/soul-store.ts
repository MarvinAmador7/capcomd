// The approved words of agents' souls (./soul.ts), kept by their hash in <capcomd home>/souls, which no project can write.
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { capcomdHome } from "../utils/home";
import { writeAtomic } from "./load";

type Env = Record<string, string | undefined>;
const hex = (text: string) => createHash("sha256").update(text).digest("hex");

const soulFile = (hash: string, env: Env) => join(capcomdHome(env), "souls", `${hash.replace(/^sha256:/, "")}.md`);
/** Keep a text a person approved, by its hash. */
export function keepSoul(text: string, env: Env = process.env): void {
  const file = soulFile(hex(text), env);
  if (existsSync(file)) return;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeAtomic(file, text);
  chmodSync(file, 0o600);
}
/** The approved text of that hash, or null when it isn't kept (or isn't what its name says). */
export function keptSoul(hash: string, env: Env = process.env): string | null {
  try {
    const text = readFileSync(soulFile(hash, env), "utf8");
    return hex(text) === hash.replace(/^sha256:/, "") ? text : null;
  } catch { return null; }
}
