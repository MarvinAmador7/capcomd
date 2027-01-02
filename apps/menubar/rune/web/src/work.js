// What a person does to a page, on the page: press a part, say what should change, and see who is on it. Drawn in a closed
// shadow over the page. It runs in a world of its own (lib.rs): the page's scripts share the document with it but none
// of its values or functions, and have no way to send what it sends. What they can still do is press, type and
// cover things: so only a person's presses count, and Send only where it can be seen. What somebody wrote on a shared page is
// drawn here too, as text: the page can't read it, and it goes to an agent only by a press that could be seen.
(() => {
  'use strict'
  if (window.top !== window) return
  const S = '\u001f'
  const doc = document, send = (s) => window.webkit.messageHandlers.capcomd.postMessage(s)
  const make = (tag) => doc.createElement(tag), typed = () => box.value
  const say = (kind, id, text, where, of) => send('do' + S + kind + S + (id || '') + S + (text || '') + S + (where || '') + S + (of || ''))
  const listen = (t, n, f, c) => t.addEventListener(n, f, c)

  // Where it was scrolled to when the version before was on show.
  const kept = /[#&]capcomd-y=(\d+)/.exec(location.hash)
  if (kept) {
    history.replaceState(history.state, '', location.pathname + location.search)
    const back = () => window.scrollTo(0, +kept[1])
    listen(doc, 'DOMContentLoaded', back)
    listen(window, 'load', back)
  }
  let late
  listen(window, 'scroll', () => { clearTimeout(late); late = setTimeout(() => say('at', '', '' + Math.round(window.scrollY)), 80) }, true)

  const host = make('div')
  host.setAttribute('data-capcomd', '')
  const OVER = ['all:initial', 'display:block', 'position:fixed', 'inset:0', 'width:100%', 'height:100%', 'overflow:visible', 'z-index:2147483647', 'pointer-events:none'].map((s) => s + ' !important').join(';')
  host.style.cssText = OVER
  const ASIS = host.style.cssText
  // Above everything the page draws, and out of reach of what it does to its own root.
  if ('popover' in host) host.popover = 'manual'
  const root = host.attachShadow({ mode: 'closed' }), css = make('style')
  const EASE = 'cubic-bezier(.2,.8,.2,1)'
  css.textContent = `
    * { box-sizing: border-box }
    button, input { all: unset; box-sizing: border-box }
    .ring { position: fixed; border-radius: 12px; box-shadow: 0 0 0 2px rgba(80,124,255,.75); overflow: hidden; transition: box-shadow .2s }
    .ring.ask { box-shadow: 0 0 0 2px #e8a13c }
    .ring.over { background: rgba(80,124,255,.09); transition: left .12s ${EASE}, top .12s ${EASE}, width .12s ${EASE}, height .12s ${EASE}, opacity .12s }
    .ring.said { box-shadow: 0 0 0 2px rgba(80,124,255,0) }
    .ring i { position: absolute; top: 0; bottom: 0; width: 38%; left: -40%; background: linear-gradient(90deg, transparent, rgba(96,140,255,.17), transparent); animation: sweep 2.1s ease-in-out infinite }
    .tag, .say { position: fixed; pointer-events: auto; font: 500 13px/18px -apple-system, system-ui, sans-serif; color: #f2f2f5; background: #2b2b2d; box-shadow: 0 0 0 .5px rgba(255,255,255,.2), 0 8px 22px rgba(20,28,50,.24); -webkit-user-select: none; cursor: default }
    .tag { z-index: 1; height: 38px; border-radius: 13px; padding: 0 7px 0 8px; display: flex; align-items: center; gap: 8px; white-space: nowrap; max-width: calc(100vw - 16px); animation: tag .24s ${EASE} }
    .tag.bye { opacity: 0; transform: translateY(-4px); transition: opacity .35s, transform .35s }
    .tag canvas { width: 21px; height: 21px; image-rendering: pixelated; flex: none }
    .tag.live canvas { animation: bob 1.5s ease-in-out infinite }
    .tag span { overflow: hidden; text-overflow: ellipsis; padding-right: 5px }
    .tag.live span { color: transparent; background: linear-gradient(100deg, #b9b9c2 35%, #fff 50%, #b9b9c2 65%) 0 0/240% 100%; -webkit-background-clip: text; background-clip: text; animation: shim 1.7s linear infinite }
    .tag button { flex: none; height: 26px; border-radius: 8px; padding: 0 10px; background: rgba(255,255,255,.12) }
    .tag button:hover { background: rgba(255,255,255,.2) }
    .tag button:focus-visible, .say button:focus-visible { box-shadow: 0 0 0 2px #7d9bff }
    .tag button.x { width: 24px; padding: 0; background: none; color: #a6a6ae; text-align: center; font-size: 17px; line-height: 24px }
    .tag button.x:hover { background: rgba(255,255,255,.12); color: #fff }
    .say { z-index: 2; width: min(430px, calc(100vw - 24px)); height: 48px; border-radius: 16px; background: #2e2e30; box-shadow: 0 0 0 .5px rgba(255,255,255,.2), 0 14px 36px rgba(20,28,50,.3); padding: 0 8px 0 16px; display: flex; align-items: center; gap: 10px; animation: tag .2s ${EASE}; transition: left .26s ${EASE}, top .26s ${EASE} }
    .say input { flex: 1; min-width: 0; font: 450 14px/20px -apple-system, system-ui, sans-serif; color: #f2f2f5; caret-color: #8fb0ff; cursor: text; -webkit-user-select: text }
    .say input::placeholder { color: #a6a6ae }
    .say button { width: 32px; height: 32px; border-radius: 11px; background: #f2f2f5; color: #1d1d1f; text-align: center; font: 600 17px/32px -apple-system, system-ui; transition: opacity .15s }
    .say button:disabled { opacity: .35 }
    @keyframes sweep { to { left: 105% } }
    @keyframes tag { from { transform: translateY(6px) scale(.96); opacity: 0 } }
    @keyframes bob { 50% { transform: translateY(-2px) } }
    @keyframes shim { from { background-position: 120% 0 } to { background-position: -120% 0 } }
    @media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important } }`
  root.appendChild(css)
  const put = (tag, cls, into, label) => { const e = make(tag); if (cls) e.className = cls; if (label) e.setAttribute('aria-label', label); (into || root).appendChild(e); return e }

  // The box. It rests at the foot of the page for the page as a whole, and moves to a part that is pressed.
  const form = make('div'); form.className = 'say'
  const box = put('input', '', form, 'What should change'), go = put('button', '', form, 'Send')
  go.textContent = '↑'
  const mark = make('div'); mark.className = 'ring over'
  // Beside the thread the box is the thread's own: a press says which part, and it keeps its outline while it is written about.
  let beside = false, picked = null, pointing = false, about = null, after = '', shown = new Map(), running = false, over = null, cursor = '', quiet = 0

  const textOf = (el) => (el.innerText || el.getAttribute('aria-label') || el.getAttribute('alt') || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 300)
  // The smallest part with something to call it by, not the letter under the pointer nor the whole page.
  const partAt = (x, y) => partOf(doc.elementFromPoint(x, y))
  const partOf = (el) => {
    while (el && el !== doc.body && (!textOf(el) || getComputedStyle(el).display === 'inline')) el = el.parentElement
    return el && el !== doc.documentElement && el !== doc.body && el !== host ? el : null
  }
  const whereOf = (el) => {
    const path = []
    for (; el && el !== doc.documentElement; el = el.parentElement) {
      const same = el.parentElement ? [...el.parentElement.children].filter((x) => x.tagName === el.tagName) : []
      if (el.id && doc.querySelectorAll('#' + CSS.escape(el.id)).length === 1) { path.unshift('#' + CSS.escape(el.id)); break }
      path.unshift(el.localName + (same.length > 1 ? `:nth-of-type(${same.indexOf(el) + 1})` : ''))
    }
    return path.join(' > ')
  }
  const find = (part) => { try { return part && doc.querySelector(part.where) } catch { return null } }

  const lay = (e, r, grow) => { const s = e.style; s.left = r.left - grow + 'px'; s.top = r.top - grow + 'px'; s.width = r.width + 2 * grow + 'px'; s.height = r.height + 2 * grow + 'px' }
  const place = () => {
    const taken = []
    let loose = 0
    for (const { c, tag, ring } of shown.values()) {
      const el = find(c.part), r = el && el.getBoundingClientRect(), w = tag.offsetWidth, h = tag.offsetHeight
      ring.style.display = r && r.width ? '' : 'none'
      let x, y
      if (r && r.width) {
        lay(ring, r, 6)
        // At the end of a wide part; from the start of one narrower than what is said.
        x = Math.min(Math.max(8, r.width > w ? r.right + 2 - w : r.left - 8), innerWidth - w - 8); y = r.top - 32
        // The part is out of sight: so is what is said about it, except a question.
        if (c.state === 'asking') y = Math.min(Math.max(8, y), innerHeight - h - 8)
        else if (y < 8 && r.bottom > 60) y = 8
      } else { x = innerWidth - w - 12; y = 12 + 44 * loose++ }
      for (let t; (t = taken.find((t) => x < t.x + t.w + 6 && t.x < x + w + 6 && y < t.y + t.h + 4 && t.y < y + h + 4));) y = t.y + t.h + 4
      taken.push({ x, y, w, h })
      tag.style.left = x + 'px'; tag.style.top = y + 'px'
    }
    if (form.parentNode) {
      const el = find(about), r = el && el.getBoundingClientRect(), w = form.offsetWidth
      const x = r ? Math.min(Math.max(12, r.left - 6), innerWidth - w - 12) : (innerWidth - w) / 2
      const y = r ? (r.bottom + 72 < innerHeight ? Math.max(12, r.bottom + 14) : Math.max(12, Math.min(r.top - 62, innerHeight - 60))) : innerHeight - 68
      form.style.left = x + 'px'; form.style.top = y + 'px'
      if (r) lay(mark, r, 6)
      else if (over && over.isConnected) lay(mark, over.getBoundingClientRect(), 6)
      mark.style.opacity = r || over ? 1 : 0
    }
    if (marking()) {
      const el = over?.isConnected ? over : find(picked), r = el && el.getBoundingClientRect()
      if (r && r.width) lay(mark, r, 6)
      mark.style.opacity = r && r.width ? 1 : 0
    }
    const r = talking.lay()
    if (r) { lay(held, r, 6); if (!held.isConnected) root.insertBefore(held, css.nextSibling) } else held.remove()
  }
  const marking = () => !form.parentNode && ((beside && pointing) || !!picked)
  const outline = () => { if (marking()) { if (!mark.isConnected) root.appendChild(mark); run() } else if (!form.parentNode) mark.remove() }
  const run = () => {
    if (running) return
    running = true
    const step = () => {
      if (!shown.size && !form.parentNode && !talking.any && !marking()) { running = false; host.remove(); return }
      if (!host.isConnected) doc.documentElement.appendChild(host)
      if (host.style.cssText !== ASIS) host.style.cssText = OVER
      if (host.popover && !host.matches(':popover-open')) host.showPopover()
      place()
      requestAnimationFrame(step)
    }
    step()
  }
  const open = (part, of, text) => {
    talking.shut()
    about = part; after = of || ''
    if (!form.parentNode) { root.appendChild(mark); root.appendChild(form) }
    if (text !== undefined) box.value = text
    box.placeholder = part ? (of ? 'What’s off?' : 'What should change?') : 'Press a part, or say what should change'
    go.disabled = !typed().trim()
    run()
    box.focus({ preventScroll: true })
  }
  const close = () => { form.remove(); mark.remove(); about = null; after = ''; box.value = ''; over = null }
  const draft = () => { clearTimeout(quiet); say('draft', after, typed(), about && about.where, about && about.words) }
  // Send is as it was drawn, with nothing of the page's over it: the person pressed Send, and saw what it sends.
  // A page can draw over everything from inside a part of its own too (an open shadow root).
  const over_ = (at) => [...at.querySelectorAll(':popover-open, :modal')].some((x) => x !== host) || [...at.querySelectorAll('*')].some((x) => x !== host && x.shadowRoot && over_(x.shadowRoot))
  const bare = () => host.style.cssText === ASIS && !over_(doc)
  const plain = () => {
    const r = go.getBoundingClientRect(), a = form.getBoundingClientRect()
    return bare() && Math.abs(r.width - 32) < 1 && Math.abs(r.height - 32) < 1 && Math.abs(a.width - form.offsetWidth) < 1
  }
  const ask = (e) => {
    const want = typed().trim()
    if (!e.isTrusted || !want || (e.type === 'click' && !plain())) return
    clearTimeout(quiet)
    say('ask', after, want, about && about.where, about && about.words)
    if (pointing) open(null, '', ''); else close()
  }
  const changed = () => { go.disabled = !typed().trim(); clearTimeout(quiet); quiet = setTimeout(draft, 200) }
  listen(go, 'click', ask)
  const keyed = (e) => {
    if (e.isComposing) return
    if (e.key === 'Enter' && root.activeElement === box) { e.preventDefault(); ask(e) }
    if (e.key === 'Escape') {
      e.preventDefault()
      const idle = !about && !typed()
      if (pointing && !idle) open(null, '', ''); else close()
      draft()
      if (pointing && idle) say('left')
    }
  }

  const ours = (e) => e.target === host
  const stop = (e) => { e.preventDefault(); e.stopImmediatePropagation() }
  listen(window, 'pointermove', (e) => { if (pointing) over = ours(e) || about ? null : partAt(e.clientX, e.clientY) }, true)
  listen(window, 'click', (e) => {
    if (!pointing || ours(e)) return
    stop(e)
    // VoiceOver presses without a place.
    const el = e.isTrusted && (e.clientX || e.clientY ? partAt(e.clientX, e.clientY) : partOf(e.target))
    if (el && beside && !form.parentNode) { over = null; say('part', '', '', whereOf(el), textOf(el)) }
    else if (el) { open({ where: whereOf(el), words: textOf(el) }, ''); if (typed()) draft() }
  }, true)
  for (const n of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'dblclick', 'submit']) listen(window, n, (e) => { if (pointing && !ours(e)) stop(e) }, true)
  // What is typed here is not for the page: this hears it before anything of the page's does, and ends it.
  for (const n of ['keydown', 'keyup', 'keypress', 'beforeinput', 'input', 'compositionstart', 'compositionupdate', 'compositionend', 'paste', 'copy', 'cut']) listen(window, n, (e) => {
    if (!ours(e) || !(form.parentNode || talking.any)) return
    e.stopImmediatePropagation()
    const here = form.parentNode && root.activeElement && form.contains(root.activeElement)
    if (n === 'keydown' && e.isTrusted && !e.isComposing && e.keyCode !== 229) { if (here || !talking.keyed(e)) { if (form.parentNode) keyed(e) } }
    if (n === 'input') { if (here) changed(); else talking.typed() }
  }, true)
  listen(window, 'keydown', (e) => { if (pointing && !ours(e) && e.key === 'Escape') { stop(e); say('left') } }, true)

  const draw = (canvas, face) => {
    canvas.width = canvas.height = 14
    const g = canvas.getContext('2d')
    for (let i = 0; i < 196; i++) { const c = face.substr(i * 8, 8); if (c.substr(6) !== '00') { g.fillStyle = '#' + c; g.fillRect(i % 14, (i / 14) | 0, 1, 1) } }
  }
  const press = (into, name, cls, text, f) => { const b = put('button', cls, into, name); b.textContent = text; listen(b, 'click', (e) => { if (e.isTrusted) f() }); return b }
  // ---- What people wrote on the page, and what came of it: drawn as they see it (talks.js.txt).
  const held = make('div'); held.className = 'ring'; held.style.boxShadow = '0 0 0 2px rgba(138,91,181,.75)'
  let told = null, calls = null, lists = null, later = 0
  const KINDS = { ask: 'hand', stop: 'halt', pick: 'pick', use: 'use', close: 'close', open: 'reopen', yes: 'wish', no: 'wish', all: 'wish', always: 'wish' }
  const talking = conversations({
    root, find, dark: true, ask: true, sure: bare, mount: run, follow: () => run(),
    bot: (dots) => { const c = make('canvas'); draw(c, dots); return c },
    opened: (id) => { if (id && !pointing) close(); say('talk', id) },
    typed: (t, part, text) => { clearTimeout(later); if (t) later = setTimeout(() => { told = t.id + S + text; say('replying', t.id, text) }, 200) },
    say: (t, part, text) => { clearTimeout(later); told = null; say('reply', t.id, text) },
    move: (how, t, a) => { clearTimeout(later); told = null; say(KINDS[how], t.id, t.wish ? how + ' ' + t.wish.ids.join(' ') : a) },
    held: () => pointing || !!form.parentNode,
    was: (t) => say('was', t.id),
  })
  listen(window, 'pointerdown', (e) => { if (!ours(e)) { talking.hide(); talking.shut() } }, true)
  const label = (c, was) => {
    if (was) { was.tag.remove(); was.ring.remove() }
    const live = c.state === 'working' || c.state === 'waiting' || c.state === 'handed'
    const ring = put('div', 'ring' + (c.state === 'asking' ? ' ask' : live ? '' : ' said')), tag = put('div', 'tag' + (live ? ' live' : ''))
    tag.setAttribute('role', 'group'); tag.setAttribute('aria-label', c.says)
    if (was) tag.style.animation = 'none'
    if (live) put('i', '', ring)
    draw(put('canvas', '', tag), c.face)
    put('span', '', tag).textContent = c.says
    if (c.state === 'asking') for (const a of c.answers) press(tag, a, '', a, () => say('answer', c.id, a))
    if (c.state === 'done') press(tag, 'Not quite?', '', 'Not quite?', () => { drop(c.id); if (beside && c.part) say('part', '', '', c.part.where, c.part.words); else open(c.part, c.id, '') })
    if (c.state === 'failed') press(tag, 'Try again', '', 'Try again', () => say('again', c.id))
    if (c.state !== 'done') press(tag, live && c.state !== 'handed' ? 'Stop' : 'Put away', 'x', '×', () => { drop(c.id); say('stop', c.id) })
    shown.set(c.id, { c, tag, ring })
  }
  const drop = (id) => { const x = shown.get(id); if (x) { x.tag.remove(); x.ring.remove(); shown.delete(id) } }
  const set = (o) => {
    beside = !!o.beside; picked = o.picked || null
    for (const [id, x] of shown) if (!o.labels.some((c) => c.id === id)) {
      if (x.c.state !== 'done') { drop(id); continue }
      // Somebody about to press it keeps it.
      if (x.tag.matches(':hover') || x.tag.matches('.bye')) continue
      x.tag.classList.add('bye')
      setTimeout(() => drop(id), 350)
    }
    for (const c of o.labels) { const x = shown.get(c.id); if (!x || x.c.state !== c.state || x.c.says !== c.says) label(c, x); else x.c = c }
    if (o.pointing !== pointing) {
      pointing = o.pointing
      if (pointing) { cursor = doc.documentElement.style.cursor; doc.documentElement.style.cursor = 'crosshair' } else { doc.documentElement.style.cursor = cursor; if (!o.draft) close() }
      if (!pointing) over = null
      if (pointing && !beside && !o.draft && !form.parentNode) open(null, '', '')
    }
    outline()
    if (o.draft && !o.draft.talk && !form.parentNode) open(o.draft.part, o.draft.after, o.draft.text)
    talking.set(o.talks || [])
    // One is opened from elsewhere in the app, and stays open when a new version takes the page's place.
    if (o.call && o.call.n !== calls) { calls = o.call.n; if (o.call.id) talking.open(o.call.id, undefined, false) }
    if (lists !== null && o.list !== lists) talking.toggle()
    lists = o.list
    // What was being written, or didn't go.
    const d = o.draft
    if (d && d.talk && told !== d.talk + S + d.text && !talking.busy) { told = d.talk + S + d.text; talking.open(d.talk, d.text, true) }
    if (shown.size) run()
  }
  globalThis.capcomd = set
})()
