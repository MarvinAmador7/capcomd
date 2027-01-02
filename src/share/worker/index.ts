// The program that serves a shared page in the person's own Cloudflare: the same for every page, with no secret in it.
// Plain JavaScript kept as text (./*.txt), because it runs there and in a visitor's browser, never here.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import lists from "../../artifacts/lists.js" with { type: "text" };
import standin from "../../artifacts/standin.js" with { type: "text" };
import spell from "../../vault/spell.js" with { type: "text" };
import appEntry from "./app-entry.js.txt" with { type: "text" };
import appShim from "./app-shim.js.txt" with { type: "text" };
import keeper from "./keeper.js.txt" with { type: "text" };
import program_ from "./program.js.txt" with { type: "text" };
import visitor_ from "./visitor.js.txt" with { type: "text" };
import talks from "./talks.js.txt" with { type: "text" };

/** What runs in a visitor's browser: the conversations are drawn by the same script as in the app. */
const visitor = visitor_.replace("/* talks.js.txt */", () => talks);

/** The names of its settings. SECRET: what the Mac says to be let in. TEAM: the sign-in's domain, "atlas.cloudflareaccess.com". AUD: the sign-in application's tag. A page for anyone needs only SECRET. */
export const SETTINGS = { secret: "SECRET", team: "TEAM", aud: "AUD" } as const;
/** For an app that runs there. app: the way to its own program, appToken: to be let in, keys: what it may use. In its own program: keeper, the way back. */
export const APP = { app: "APP", appToken: "APP_TOKEN", keys: "KEYS", keeper: "KEEPER", entrypoint: "Keeper" } as const;
export interface Program {
	/** `type` is the content type each part is uploaded with. */
	modules: Array<{ name: string; type: "application/javascript+module" | "text/plain"; text: string }>;
	/** The name of the module that starts it. */
	main: string;
	compatibilityDate: string;
	/** Its storage: made with `new_sqlite_classes: [className]` under migrationTag. */
	durableObject: { binding: string; className: string; migrationTag: string };
}
export const program = (): Program => ({
	modules: [
		{ name: "program.js", type: "application/javascript+module", text: program_ },
		...([["keeper.js", keeper], ["artifacts/lists.js", lists], ["artifacts/standin.js", standin], ["vault/spell.js", spell]] as unknown as Array<[string, string]>).map(([name, text]) => ({ name, type: "application/javascript+module" as const, text })),
		{ name: "visitor.txt", type: "text/plain", text: visitor },
	],
	main: "program.js",
	compatibilityDate: "2026-12-01",
	durableObject: { binding: "PAGE", className: "Page", migrationTag: "v1" },
});

/** What is the same in every app's own program: a change of it is another edition too. */
export const APP_OWN = `${appEntry}\n${appShim}`;
/** An app's own program: what was built on this Mac (`out`: src/artifacts/base.ts), and the way in and out of it. */
export function appProgram(out: string): Pick<Program, "modules" | "main" | "compatibilityDate"> & { flags: string[] } {
	const dir = join(out, "server"), js = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".js")).sort();
	return {
		modules: [["capcomd-entry.js", appEntry], ["capcomd-shim.js", appShim], ...js.map((f) => [f, readFileSync(join(dir, f), "utf8")])].map(([name, text]) => ({ name: name!, type: "application/javascript+module" as const, text: text! })),
		main: "capcomd-entry.js", compatibilityDate: "2026-12-01", flags: ["nodejs_compat"],
	};
}
