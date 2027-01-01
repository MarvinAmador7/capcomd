// The program that serves a shared page in the person's own Cloudflare: the same for every page, with no secret in it.
// Plain JavaScript kept as text (./*.txt), because it runs there and in a visitor's browser, never here.
import program_ from "./program.js.txt" with { type: "text" };
import visitor_ from "./visitor.js.txt" with { type: "text" };
import talks from "./talks.js.txt" with { type: "text" };

/** What runs in a visitor's browser: the conversations are drawn by the same script as in the app. */
const visitor = visitor_.replace("/* talks.js.txt */", () => talks);

/** The names of its settings. SECRET: what the Mac says to be let in. TEAM: the sign-in's domain, "atlas.cloudflareaccess.com". AUD: the sign-in application's tag. A page for anyone needs only SECRET. */
export const SETTINGS = { secret: "SECRET", team: "TEAM", aud: "AUD" } as const;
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
		{ name: "visitor.txt", type: "text/plain", text: visitor },
	],
	main: "program.js",
	compatibilityDate: "2026-12-01",
	durableObject: { binding: "PAGE", className: "Page", migrationTag: "v1" },
});
