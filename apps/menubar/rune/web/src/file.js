async function (scripts) {
  const text = (u) => fetch(u).then((r) => (r.ok ? r.text() : ''))
  const data = (u) => fetch(u).then((r) => r.blob()).then((b) => new Promise((done) => { const f = new FileReader(); f.onload = () => done(f.result); f.readAsDataURL(b) }))
  const page = document.documentElement.cloneNode(true)
  const css = [...document.styleSheets].map((s) => { try { return [...s.cssRules].map((r) => r.cssText).join('\n') } catch { return '' } }).join('\n')
  for (const e of page.querySelectorAll('style, link')) e.remove()
  for (const e of page.querySelectorAll('script')) {
    if (!scripts) { e.remove(); continue }
    const from = e.getAttribute('src')
    if (from) { e.removeAttribute('src'); e.textContent = (await text(from).catch(() => '')).replaceAll('</script', '<\\/script') }
  }
  for (const e of page.querySelectorAll('img[src]')) e.setAttribute('src', await data(e.getAttribute('src')).catch(() => ''))
  for (const e of page.querySelectorAll('[data-capcomd], meta[http-equiv]')) e.remove()
  if (!scripts) for (const e of page.querySelectorAll('*')) for (const { name, value } of [...e.attributes]) if (/^on/i.test(name) || /^\s*(javascript|data):/i.test(value) && e.localName !== 'img') e.removeAttribute(name)
  if (page.querySelector('body')) page.querySelector('body').style.opacity = ''
  const style = document.createElement('style')
  style.textContent = css
  page.querySelector('head').append(style)
  window.webkit.messageHandlers.capcomd.postMessage('file\u001f' + (scripts ? '1' : '') + '\u001f' + page.outerHTML)
}
