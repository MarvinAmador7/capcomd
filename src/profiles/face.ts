// A profile's bot face as its file names it (`identity.avatar`): which parts may be chosen by hand, and their check.

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** The parts of a face a person picks (packages/bot-avatar's slots that show in a face). */
export const FACE_SLOTS = ["palette", "head", "ears", "screen", "eyes", "mouth", "blush", "antenna", "accessory"] as const;
const PART_ID = /^[a-z][a-z0-9-]{0,31}$/;
/** What is wrong with a face's parts, or null. A part this capcomd doesn't know is allowed: it is drawn from the seed. */
export function facePartsProblem(v: unknown): string | null {
  if (!isMap(v) || !Object.keys(v).length) return `must map parts to their names (${FACE_SLOTS.join(", ")})`;
  const odd = Object.keys(v).find((k) => !(FACE_SLOTS as readonly string[]).includes(k));
  if (odd !== undefined) return `has an unknown part "${odd.slice(0, 40)}" (known: ${FACE_SLOTS.join(", ")})`;
  const bad = Object.entries(v).find(([, id]) => typeof id !== "string" || !PART_ID.test(id));
  return bad ? `${bad[0]} must be a part's name (lowercase words with -)` : null;
}
