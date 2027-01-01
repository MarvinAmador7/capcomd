// An agent's face as a small picture, for the people a page is shared with.
import { deflateSync } from "node:zlib";

const PALETTE = "palette", DOTS = 2;
const chunk = (type: string, data: Uint8Array) => {
	const body = Buffer.concat([Buffer.from(type, "latin1"), data]), out = Buffer.alloc(body.length + 8);
	out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(Bun.hash.crc32(body), body.length + 4);
	return out;
};
/** The same face the app draws; null when this capcomd came without what draws it. */
export async function face(seed: string, parts: Record<string, string> | null, role: string | null = null): Promise<string | null> {
	try {
		const B = await import("../../packages/bot-avatar/src/index");
		let traits = B.botTraits(seed, role);
		for (const [slot, id] of Object.entries(parts ?? {}).sort(([a], [b]) => Number(b === PALETTE) - Number(a === PALETTE))) try { traits = B.withPart(traits, slot as never, id); } catch { /* a part it doesn't know: the seed's */ }
		const g = B.botGrid(traits, "small"), w = g.w * DOTS, h = g.h * DOTS, rows = Buffer.alloc((w * 4 + 1) * h);
		const rgba = g.palette.map((c) => Buffer.from(c.slice(1).padEnd(8, "f"), "hex"));
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgba[g.px[Math.floor(y / DOTS) * g.w + Math.floor(x / DOTS)]!]?.copy(rows, y * (w * 4 + 1) + 1 + x * 4);
		const head = Buffer.alloc(13);
		head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head.set([8, 6, 0, 0, 0], 8);
		return `data:image/png;base64,${Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", new Uint8Array())]).toString("base64")}`;
	} catch { return null; }
}
