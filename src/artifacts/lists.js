// What an app keeps, over any SQLite: on this Mac (store.ts) and in the keeper beside a shared one (src/share/worker).
// Plain JavaScript with nothing imported, because the same file runs in both places.

const FIELD = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/, LIST = /^[A-Za-z][A-Za-z0-9_-]{0,59}$/
const OWN = { id: 'id', at: 'at', by: 'by', editedAt: 'edited', editedBy: 'editor' }
const OPS = { gt: '>', gte: '>=', lt: '<', lte: '<=' }
export const MOST = { row: 100_000, page: 1000, add: 500, bytes: 50 * 1024 * 1024 }
const no = (why) => { throw new Error(why) }
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)

/** `sql(query, ...values)` gives rows, `size()` how many bytes it all takes, `together(fn)` does all of it or nothing. */
export function lists({ sql, size, together }) {
  sql('CREATE TABLE IF NOT EXISTS rows (n INTEGER PRIMARY KEY AUTOINCREMENT, list TEXT NOT NULL, id TEXT NOT NULL, at TEXT NOT NULL, by TEXT, edited TEXT, editor TEXT, v TEXT NOT NULL)')
  sql('CREATE TABLE IF NOT EXISTS kv (space TEXT, k TEXT, v TEXT, PRIMARY KEY (space, k))')
  sql('CREATE UNIQUE INDEX IF NOT EXISTS rows_id ON rows (list, id)')
  sql('CREATE TABLE IF NOT EXISTS acts (n INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, by TEXT NOT NULL, action TEXT NOT NULL, input TEXT NOT NULL, error TEXT)')

  const named = (l) => (typeof l === 'string' && LIST.test(l) ? l : no('a list is named with letters, numbers, - and _, like "calls"'))
  const column = (f) => (Object.hasOwn(OWN, f) ? OWN[f] : FIELD.test(f) ? `json_extract(v, '$.${f}')` : no(`"${String(f).slice(0, 40)}" can't be the name of a field: letters, numbers and _`))
  const plain = (v) => (typeof v === 'boolean' ? Number(v) : typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)) ? v : no('compare a field with text, a number, true, false or null'))
  const row = (r) => ({ ...JSON.parse(r.v), id: r.id, at: r.at, by: r.by, ...(r.edited ? { editedAt: r.edited, editedBy: r.editor } : {}) })
  const body = (v) => {
    if (!isObject(v)) no('a row is an object: { deal: "Orbit", done: true }')
    const own = {}
    for (const [k, x] of Object.entries(v)) { if (Object.hasOwn(OWN, k) || x === undefined) continue; if (!FIELD.test(k)) no(`"${k.slice(0, 40)}" can't be the name of a field: letters, numbers and _`); own[k] = x }
    return own
  }
  const written = (v) => { const t = JSON.stringify(v); return t.length > MOST.row ? no(`a row is at most ${MOST.row} characters`) : t }
  const room = () => { if (size() > MOST.bytes) no('it already keeps 50 MB') }

  function which(list, { where, search } = {}) {
    const q = ['list = ?'], w = [named(list)]
    for (const [f, is] of Object.entries(where ?? {})) {
      const c = column(f)
      for (const [op, v] of isObject(is) ? Object.entries(is) : [['is', is]]) {
        if (op === 'is' || op === 'not') {
          if (v === null || v === undefined) q.push(`${c} IS ${op === 'not' ? 'NOT ' : ''}NULL`)
          else { q.push(`${c} IS ${op === 'not' ? 'NOT ' : ''}?`); w.push(plain(v)) }
        } else if (op === 'in') {
          if (!Array.isArray(v) || v.length > 50) no('in takes a list of at most 50')
          q.push(v.length ? `${c} IN (${v.map(() => '?').join(',')})` : '0'); w.push(...v.map(plain))
        } else if (Object.hasOwn(OPS, op)) { q.push(`${c} ${OPS[op]} ?`); w.push(plain(v)) }
        else no(`${op}? A field can be compared with is, not, in, gt, gte, lt or lte`)
      }
    }
    if (search !== undefined && search !== null && String(search).trim()) {
      q.push("EXISTS (SELECT 1 FROM json_tree(rows.v) AS t WHERE t.atom IS NOT NULL AND instr(lower(t.atom), lower(?)) > 0)")
      w.push(String(search).trim().slice(0, 200))
    }
    if (w.length > 90) no('that is too much to compare at once')
    return { q: q.join(' AND '), w }
  }
  const one = (list, id) => sql('SELECT * FROM rows WHERE list = ? AND id = ?', named(list), String(id))[0]

  const does = {
    /** One row, or several: all of them or none. */
    add(by, list, v) {
      named(list); room()
      const many = Array.isArray(v), rows = (many ? v : [v]).map((x) => [x, body(x)])
      if (rows.length > MOST.add) no(`add at most ${MOST.add} rows at once`)
      const made = together(() => rows.map(([x, own]) => {
        const id = x.id === undefined ? crypto.randomUUID() : String(x.id)
        if (!id || id.length > 200) no('an id is 1 to 200 characters')
        if (one(list, id)) no(`${list} already has a row "${id}": change it with set`)
        sql('INSERT INTO rows (list, id, at, by, v) VALUES (?, ?, ?, ?, ?)', list, id, new Date().toISOString(), by, written(own))
        return row(one(list, id))
      }))
      return many ? made : made[0]
    },
    get(_, list, id) { const r = one(list, id); return r ? row(r) : null },
    /** Change some fields of a row, or make it. A field set to null goes away. */
    set(by, list, id, v) {
      const now = body(v)
      return together(() => {
        const r = one(list, id)
        if (!r) return does.add(by, list, { ...v, id })
        room()
        const all = { ...JSON.parse(r.v), ...now }
        for (const k of Object.keys(all)) if (all[k] === null) delete all[k]
        sql('UPDATE rows SET v = ?, edited = ?, editor = ? WHERE n = ?', written(all), new Date().toISOString(), by, r.n)
        return row(one(list, id))
      })
    },
    remove(_, list, id) { const r = one(list, id); if (r) sql('DELETE FROM rows WHERE n = ?', r.n); return !!r },
    all(_, list, o = {}) {
      const { q, w } = which(list, o), by = [o.sort ?? []].flat().map((s) => (String(s).startsWith('-') ? `${column(String(s).slice(1))} DESC` : column(String(s))))
      const limit = Math.min(Math.max(Math.trunc(Number(o.limit ?? 200)) || 0, 1), MOST.page), skip = Math.max(Math.trunc(Number(o.skip ?? 0)) || 0, 0)
      return sql(`SELECT * FROM rows WHERE ${q} ORDER BY ${[...by, 'n'].join(', ')} LIMIT ${limit} OFFSET ${skip}`, ...w).map(row)
    },
    count(_, list, o = {}) { const { q, w } = which(list, o); return Number(sql(`SELECT count(*) AS n FROM rows WHERE ${q}`, ...w)[0].n) },
  }
  return {
    /** What an app asks for, by name. */
    do(method, by, args) { return Object.hasOwn(does, method) ? does[method](by, ...args) : no(`a list has ${Object.keys(does).join(', ')}`) },
    names: () => sql('SELECT list, count(*) AS n FROM rows GROUP BY list ORDER BY list').map((r) => ({ list: r.list, rows: Number(r.n) })),
    total: () => Number(sql('SELECT count(*) AS n FROM rows')[0].n),
    /** `whole`: what it remembers by name too. */
    clear: (whole = false) => { together(() => { sql('DELETE FROM rows'); sql('DELETE FROM acts'); if (whole) sql("DELETE FROM kv WHERE space = 'data'") }) },
    /** All of it, a part at a time, to keep it somewhere else: go on with `next` until it is null. */
    dump(after) {
      let [t, from] = String(after || 'kv:').split(/:(.*)/s), left = 1_500_000
      const entries = [], order = ['kv', 'rows', 'acts']
      for (; t; t = order[order.indexOf(t) + 1], from = '') {
        if (!order.includes(t)) no('not a place to go on from')
        for (;;) {
          const r = (t === 'kv' ? sql("SELECT k, v FROM kv WHERE space = 'data' AND k > ? ORDER BY k LIMIT 1", from) : sql(`SELECT * FROM ${t} WHERE n > ? ORDER BY n LIMIT 1`, Number(from) || 0))[0]
          if (!r) break
          const size = JSON.stringify(r).length
          if (entries.length && size > left) return { entries, next: `${t}:${from}` }
          left -= size; entries.push([t, r]); from = String(t === 'kv' ? r.k : r.n)
        }
      }
      return { entries, next: null }
    },
    /** Exactly this, in place of all there was. */
    replace(entries) { together(() => { this.clear(true); this.load(entries) }) },
    load(entries) {
      together(() => {
        for (const [t, r] of entries) {
          if (t === 'kv') sql("INSERT OR REPLACE INTO kv VALUES ('data', ?, ?)", r.k, r.v)
          else if (t === 'rows') sql('INSERT OR REPLACE INTO rows (n, list, id, at, by, edited, editor, v) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', r.n, r.list, r.id, r.at, r.by, r.edited, r.editor, r.v)
          else if (t === 'acts') sql('INSERT OR REPLACE INTO acts (n, at, by, action, input, error) VALUES (?, ?, ?, ?, ?, ?)', r.n, r.at, r.by, r.action, r.input, r.error)
        }
      })
    },
    /** Who did what: written by what runs the app, never by the app. */
    did({ by, action, input, error }) {
      const t = JSON.stringify(input ?? null)
      sql('INSERT INTO acts (at, by, action, input, error) VALUES (?, ?, ?, ?, ?)', new Date().toISOString(), by, action, t.length > 4000 ? JSON.stringify(`${t.slice(0, 4000)}…`) : t, error ?? null)
      sql('DELETE FROM acts WHERE n <= (SELECT max(n) FROM acts) - 5000')
    },
    acts: (limit = 100) => sql('SELECT * FROM acts ORDER BY n DESC LIMIT ?', limit).map((a) => ({ at: a.at, by: a.by, action: a.action, input: JSON.parse(a.input), error: a.error })),
  }
}
