// The page says when it has come to rest, or the pointer leaves it: time for a picture, shown while something covers it.
(() => {
  if (window.top !== window) return
  let soon
  const say = () => window.webkit.messageHandlers.capcomd.postMessage('rest')
  const rest = () => { clearTimeout(soon); soon = setTimeout(say, 180) }
  for (const n of ['load', 'scroll', 'pointerup', 'keyup', 'resize']) window.addEventListener(n, rest, true)
  document.addEventListener('mouseleave', () => { clearTimeout(soon); say() })
  new MutationObserver(rest).observe(document, { childList: true, subtree: true, characterData: true, attributes: true })
})()
