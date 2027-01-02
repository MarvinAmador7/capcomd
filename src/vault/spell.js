// Takes a key out of what a service answered, however it is spelled. Plain JavaScript with nothing imported: the same file
// runs here (call.ts) and in the keeper beside a shared app (src/share/worker).
const bytesOf = (s) => new TextEncoder().encode(s)
const hexOf = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
export const base64 = (b) => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(s) }

/** Every way an answer could spell the key. */
export function spellings(key, name) {
  const b = bytesOf(key), all = new Set()
  for (const k of [key, encodeURIComponent(key), JSON.stringify(key).slice(1, -1), hexOf(b), hexOf(b).toUpperCase()]) all.add(k)
  // Inside a longer base64 text (Basic, a whole request echoed) it stands in one of three ways.
  for (let i = 0; i < 3; i++) {
    const padded = new Uint8Array(i + b.length)
    padded.set(b, i)
    const s = base64(padded).replace(/=+$/, ''), from = i ? i + 1 : 0, to = (i + b.length) % 3 ? s.length - 1 : s.length
    if (to - from >= 8) for (const t of [s, s.replace(/\+/g, '-').replace(/\//g, '_')]) all.add(t.slice(from, to))
  }
  const list = [...all].filter((s) => s.length >= 8).sort((a, c) => c.length - a.length)
  const said = `[${name} key]`, escaped = key.length <= 300 ? new RegExp([...key].map(written).join(''), 'g') : null
  return (t) => { const s = list.reduce((s, x) => s.replaceAll(x, said), t); return escaped ? s.replace(escaped, () => said) : s }
}
const HTML = { '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot', "'": 'apos' }
/** One character of the key, as itself or escaped for an address, JSON or a page: any mix of them is still the key. */
function written(c) {
  const code = c.codePointAt(0), hex = code.toString(16), any = (h) => h.replace(/[a-f]/g, (x) => `[${x}${x.toUpperCase()}]`)
  const ways = [`&#0*${code};`, `&#[xX]0*${any(hex)};`, code < 0x10000 ? `\\\\u${any(hex.padStart(4, '0'))}` : '', [...bytesOf(c)].map((b) => `%(?:25)*${any(b.toString(16).padStart(2, '0'))}`).join('')]
  if (HTML[c]) ways.push(`&${HTML[c]};`)
  if (c === '\n') ways.push('\\\\n', '\\r\\n')
  if (c === ' ') ways.push('\\+')
  const plain = c.replace(/[\\^$.*+?()[\]{}|\/-]/g, '\\$&')
  ways.push(/[A-Za-z0-9]/.test(c) ? plain : `\\\\?${plain}`)
  return `(?:${ways.filter(Boolean).join('|')})`
}
