// Profile avatar specification (capability profiles.avatar & profiles.avatar.v2): validates and normalizes
// `identity.avatar` in capcomd.profile/v2 manifests (both v1 `{ seed }` and v2 `{ version: 2, seed, collection, ... }`).
// Kept self-contained inside src/ so the published npm package and standalone binary need no workspace import.
import { z } from "zod";

export const AVATAR_COLLECTIONS = ["pixel", "sculpted", "geometric", "aura"] as const;
export type AvatarCollection = (typeof AVATAR_COLLECTIONS)[number];

export const AVATAR_FINISHES = ["flat", "matte", "ceramic", "metallic", "glass", "blueprint"] as const;
export type AvatarFinish = (typeof AVATAR_FINISHES)[number];

export const AVATAR_TEXTURES = ["none", "grain", "dither", "scanline", "brushed", "grid", "holo"] as const;
export type AvatarTexture = (typeof AVATAR_TEXTURES)[number];

export const AVATAR_INTENSITIES = ["low", "med", "high"] as const;
export type AvatarTextureIntensity = (typeof AVATAR_INTENSITIES)[number];

export const AVATAR_BACKDROPS = ["none", "squircle", "disc", "plinth"] as const;
export type AvatarBackdrop = (typeof AVATAR_BACKDROPS)[number];

export interface ProfileAvatarSurface {
  finish?: AvatarFinish;
  texture?: AvatarTexture;
  textureIntensity?: AvatarTextureIntensity;
  backdrop?: AvatarBackdrop;
}

export interface ProfileAvatar {
  version?: 1 | 2;
  seed: string;
  collection?: AvatarCollection;
  palette?: string;
  surface?: ProfileAvatarSurface;
  traits?: Record<string, string>;
}

const KEY_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/;
const VAL_RE = /^[a-zA-Z0-9_-]{1,32}$/;
const MAX_TRAITS = 24;

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isIn = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);

/** JSON Schema for `identity.avatar` in `capcomd.profile/v2` manifests (accepts both v1 `{ seed }` and v2 full specs). */
export const AVATAR_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["seed"],
  properties: {
    version: { enum: [1, 2] },
    seed: { type: "string", minLength: 1 },
    collection: { enum: [...AVATAR_COLLECTIONS] },
    palette: { type: "string", pattern: VAL_RE.source },
    surface: {
      type: "object",
      additionalProperties: false,
      properties: {
        finish: { enum: [...AVATAR_FINISHES] },
        texture: { enum: [...AVATAR_TEXTURES] },
        textureIntensity: { enum: [...AVATAR_INTENSITIES] },
        backdrop: { enum: [...AVATAR_BACKDROPS] },
      },
    },
    traits: {
      type: "object",
      maxProperties: MAX_TRAITS,
      additionalProperties: { type: "string", pattern: VAL_RE.source },
    },
  },
};

const ALLOWED_KEYS = new Set(["version", "seed", "collection", "palette", "surface", "traits"]);
const ALLOWED_SURFACE_KEYS = new Set(["finish", "texture", "textureIntensity", "backdrop"]);

/** Validate `identity.avatar` in a profile manifest. Returns null when valid, else an error message. */
export function checkAvatarBlock(raw: unknown): string | null {
  if (!isMap(raw)) return "must be { seed: <text> } (or a v2 avatar spec with collection, palette, surface, traits)";
  for (const k of Object.keys(raw)) {
    if (!ALLOWED_KEYS.has(k)) return `unknown key "${k}" (allowed: version, seed, collection, palette, surface, traits)`;
  }
  if (typeof raw.seed !== "string" || !raw.seed.trim()) return "seed must be a non-empty string";
  if (raw.version !== undefined && raw.version !== 1 && raw.version !== 2) return "version must be 1 or 2";
  if (raw.collection !== undefined && !isIn(AVATAR_COLLECTIONS, raw.collection)) {
    return `collection must be one of ${AVATAR_COLLECTIONS.join(", ")}`;
  }
  if (raw.palette !== undefined && (typeof raw.palette !== "string" || !VAL_RE.test(raw.palette))) {
    return "palette must be a palette id (letters, digits, - and _)";
  }
  if (raw.surface !== undefined) {
    if (!isMap(raw.surface)) return "surface must be a map of { finish?, texture?, textureIntensity?, backdrop? }";
    for (const k of Object.keys(raw.surface)) {
      if (!ALLOWED_SURFACE_KEYS.has(k)) return `surface.${k}: unknown key`;
    }
    if (raw.surface.finish !== undefined && !isIn(AVATAR_FINISHES, raw.surface.finish)) {
      return `surface.finish must be one of ${AVATAR_FINISHES.join(", ")}`;
    }
    if (raw.surface.texture !== undefined && !isIn(AVATAR_TEXTURES, raw.surface.texture)) {
      return `surface.texture must be one of ${AVATAR_TEXTURES.join(", ")}`;
    }
    if (raw.surface.textureIntensity !== undefined && !isIn(AVATAR_INTENSITIES, raw.surface.textureIntensity)) {
      return `surface.textureIntensity must be one of ${AVATAR_INTENSITIES.join(", ")}`;
    }
    if (raw.surface.backdrop !== undefined && !isIn(AVATAR_BACKDROPS, raw.surface.backdrop)) {
      return `surface.backdrop must be one of ${AVATAR_BACKDROPS.join(", ")}`;
    }
  }
  if (raw.traits !== undefined) {
    if (!isMap(raw.traits)) return "traits must be a map of slot → part id";
    const entries = Object.entries(raw.traits);
    if (entries.length > MAX_TRAITS) return `traits has too many entries (at most ${MAX_TRAITS})`;
    for (const [k, v] of entries) {
      if (!KEY_RE.test(k)) return `traits.${k}: invalid slot name`;
      if (typeof v !== "string" || !VAL_RE.test(v)) return `traits.${k}: invalid part id`;
    }
  }
  return null;
}

/** Normalize a manifest's `identity.avatar` block into a clean `ProfileAvatar` (or null when unset/invalid). */
export function normalizeProfileAvatar(raw: unknown): ProfileAvatar | null {
  if (checkAvatarBlock(raw) !== null) return null;
  const o = raw as Record<string, unknown>;
  const surface: ProfileAvatarSurface = {};
  if (isMap(o.surface)) {
    if (isIn(AVATAR_FINISHES, o.surface.finish)) surface.finish = o.surface.finish;
    if (isIn(AVATAR_TEXTURES, o.surface.texture)) surface.texture = o.surface.texture;
    if (isIn(AVATAR_INTENSITIES, o.surface.textureIntensity)) surface.textureIntensity = o.surface.textureIntensity;
    if (isIn(AVATAR_BACKDROPS, o.surface.backdrop)) surface.backdrop = o.surface.backdrop;
  }
  const traits: Record<string, string> = {};
  if (isMap(o.traits)) {
    for (const [k, v] of Object.entries(o.traits)) if (typeof v === "string") traits[k] = v;
  }
  const hasV2 = o.version === 2 || (o.collection !== undefined && o.collection !== "pixel") || o.palette !== undefined || Object.keys(surface).length > 0 || Object.keys(traits).length > 0;
  return {
    version: hasV2 ? 2 : 1,
    seed: o.seed as string,
    collection: isIn(AVATAR_COLLECTIONS, o.collection) ? o.collection : "pixel",
    ...(typeof o.palette === "string" ? { palette: o.palette } : {}),
    ...(Object.keys(surface).length ? { surface } : {}),
    ...(Object.keys(traits).length ? { traits } : {}),
  };
}

/** Wire Zod schema for harness.v1 (capability profiles.avatar.v2). Open for forward-compatible clients. */
export const ProfileAvatarSurfaceSchema = z.object({
  finish: z.enum(AVATAR_FINISHES).optional(),
  texture: z.enum(AVATAR_TEXTURES).optional(),
  textureIntensity: z.enum(AVATAR_INTENSITIES).optional(),
  backdrop: z.enum(AVATAR_BACKDROPS).optional(),
});

export const ProfileAvatarSchema = z.object({
  version: z.number().int().optional(),
  seed: z.string(),
  collection: z.enum(AVATAR_COLLECTIONS).optional(),
  palette: z.string().optional(),
  surface: ProfileAvatarSurfaceSchema.optional(),
  traits: z.record(z.string(), z.string()).optional(),
});
