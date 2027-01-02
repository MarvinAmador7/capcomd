// A request an app wrote, with a stand-in where a key goes: which keys it names, whether it may, and the keys put in.
// Plain JavaScript: the same file runs on this Mac (keys.ts) and in the keeper beside a shared app (src/share/worker).
import { base64, spellings } from '../vault/spell.js'

const STAND = /capcomd-key-([a-z0-9-]+)\./g
/** What an app writes where a key goes. It is worth nothing anywhere else. */
export const standIn = (key) => `capcomd-key-${key}.`
/** What a client library says by itself, and is ours to say. */
const QUIET = /^(host|content-length|connection|accept-encoding|transfer-encoding)$/i
const no = (message, code = 'refused', hint = '') => { throw Object.assign(new Error(message), { code, hint }) }
const utf8 = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0))
const unpacked = (v) => { const m = /^Basic ([A-Za-z0-9+/=]+)$/i.exec(v); if (!m) return null; try { return new TextDecoder().decode(utf8(atob(m[1]))) } catch { return null } }
const has = (t) => t.search(STAND) >= 0

/** `may(key, changes)` gives { name, sites, value } or throws why not. `held`: every key there is, taken out of the answer whatever the request named: a service can give back what an earlier one left there. */
export function filled(w, needs, may, held = []) {
  const method = String(w.method ?? 'GET').toUpperCase(), body = w.body === undefined || w.body === null ? undefined : String(w.body)
  const headers = Object.fromEntries(Object.entries(w.headers ?? {}).filter(([k]) => !QUIET.test(k)).map(([k, v]) => [k, String(v)]))
  let url
  try { url = new URL(String(w.url)) } catch { no("that isn't a full address") }
  const host = url.hostname.toLowerCase()
  const named = [...new Set([...Object.values(headers).flatMap((v) => [v, unpacked(v) ?? '']), ...url.searchParams.values()].flatMap((t) => [...t.matchAll(STAND)].map((m) => m[1])))]
  if ([body ?? '', url.pathname, url.hash, ...Object.keys(headers), ...url.searchParams.keys()].some(has)) no('a key goes in a header or in a value of the address, nowhere else')
  const changes = method !== 'GET' && method !== 'HEAD', keys = new Map()
  for (const key of named) { if (!needs.includes(key)) no(`${key} isn't in what it needs (artifact.json)`); keys.set(key, may(key, changes)) }
  if (!keys.size && !needs.includes('web')) no(`it may not go to ${host}: that is without a key`, 'refused', 'Add "web": true to needs, or write the key\'s stand-in where the key goes.')
  for (const k of keys.values()) {
    if (url.protocol !== 'https:' || url.port || url.username || url.password) no('a key is only sent over https, on the usual port and with no sign-in in the address')
    if (!k.sites.includes(host)) no(`the ${k.name} key may not go to ${host}`)
    if (!/^[\x21-\x7e]+$/.test(k.value)) no(`the ${k.name} key can't go in a request`, 'failed')
  }
  const fill = (t) => t.replace(STAND, (_, k) => keys.get(k).value), cleaners = [...keys.values(), ...held.filter((h) => ![...keys.values()].some((k) => k.value === h.value))].map((k) => spellings(k.value, k.name))
  return {
    method, url, headers, body, changes, keys: [...keys.keys()],
    place: (x) => {
      const to = new URL(x.url)
      for (const [k, v] of [...to.searchParams]) if (has(v)) to.searchParams.set(k, fill(v))
      return { url: to, headers: Object.fromEntries(Object.entries(x.headers).map(([k, v]) => { const open = unpacked(v); return [k, open !== null && has(open) ? `Basic ${base64(new TextEncoder().encode(fill(open)))}` : fill(v)] })) }
    },
    clean: (t) => cleaners.reduce((s, c) => c(s), t),
  }
}
