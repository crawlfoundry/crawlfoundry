import { aiCampaigns } from '@crawlfoundry/contracts/ai-services'

// This function is shipped verbatim. It cannot depend on the app shell or store
// a visitor identifier, a raw URL, link text, coordinates or form values.
function bootstrap(campaigns: Readonly<Record<string, string>>) {
  const tag = document.currentScript
  if (!(tag instanceof HTMLScriptElement)) return
  const id = tag.dataset.websiteId,
    host = tag.dataset.cfHost,
    proof = tag.dataset.crawlFoundryVerification
  if (!id || !host || host !== location.hostname || !proof) return
  const client = window as Window & {
    umami?: { track: () => Promise<void> }
    crawlFoundryConsent?: boolean
    crawlFoundrySend?: (type: string, data: Record<string, unknown>) => unknown
  }
  if (client.crawlFoundrySend || client.umami) return
  const base = new URL(tag.src).origin + '/api/website-analytics'
  let allowed =
    client.crawlFoundryConsent === true ||
    (client.crawlFoundryConsent === undefined && tag.dataset.cfConsent === 'granted')
  let listeners: AbortController | undefined
  let script: HTMLScriptElement | undefined
  let pending: { event: string; target: string; count: number }[] = []
  let lastSent = ''
  let lastPage = '',
    depth = 0,
    sentDepth = 0,
    streak = 0,
    lastClick = 0,
    lastCell = ''
  const enabled = () =>
    allowed &&
    navigator.doNotTrack !== '1' &&
    !(navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl
  const activePage = () => enabled() && lastPage !== '' && lastPage === location.pathname
  // Stricter than the crawl's PagePath on purpose: visitors open personal addresses
  // (order numbers, magic links, UUIDs from mails) that a crawler never sees. Digit,
  // hex and UUID segments stay excluded here, so no personal id reaches analytics.
  function page(path: string) {
    if (path.length > 500 || !/^\/(?!\/)/.test(path) || /[\\?#]|%(?:2f|5c|25|3f|23)/i.test(path))
      return ''
    try {
      const decoded = decodeURIComponent(path)
      if (
        !/^\/[\p{L}\p{M}\p{N}._~/-]*$/u.test(decoded) ||
        /[a-zA-Z0-9]{40}|eyJ[\w-]+\.[\w-]+\.|[0-9]{12}|[a-f0-9]{20}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/i.test(
          decoded,
        )
      )
        return ''
      return /\/(?:admin|wp-admin|wp-login\.php|login|logout|password|reset|reset[-_]password|invite|token|key|verify|auth|oauth|confirm|recover|unsubscribe|session|account|private|api|access[-_]token)(?:\/|$)/i.test(
        decoded,
      )
        ? ''
        : path
    } catch {
      return ''
    }
  }
  function flush() {
    const events = pending
    pending = []
    if (!enabled() || !lastPage || !events.length) return
    sentDepth = depth
    const body = JSON.stringify({ id, host, proof, path: lastPage, events })
    fetch(base + '/behavior', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      keepalive: true,
      body,
    }).catch(() => undefined)
  }
  function record(event: string, target = '') {
    const row = pending.find((r) => r.event === event && r.target === target)
    if (row) row.count++
    else pending.push({ event, target, count: 1 })
    if (pending.length >= 8 || row?.count === 25) flush()
  }
  function scroll() {
    if (!activePage()) return
    const height = Math.max(1, document.documentElement.scrollHeight)
    const percent = Math.round(((scrollY + innerHeight) * 100) / height)
    for (const n of [25, 50, 75, 100]) {
      if (percent >= n && depth < n) {
        depth = n
        record(String(n))
      }
    }
  }
  function click(e: MouseEvent) {
    if (
      !activePage() ||
      !e.isTrusted ||
      !(e.target instanceof Element) ||
      e.target.closest('input,select,textarea,[contenteditable],form,[data-cf-ignore]')
    )
      return
    const x = Math.floor((e.clientX * 4) / Math.max(1, innerWidth))
    const y = Math.floor((e.pageY * 10) / Math.max(1, document.documentElement.scrollHeight))
    if (x < 0 || x > 3 || y < 0 || y > 9) return
    const cell = String(y * 4 + x)
    record('cell', cell)
    const link = e.target.closest('a[href]')
    if (link instanceof HTMLAnchorElement) {
      const url = new URL(link.href, location.href)
      if (url.origin === location.origin) {
        const target = page(url.pathname)
        if (target) record('click', target)
      } else if (/^https?:$/.test(url.protocol) && !url.username && !url.password)
        record('click', url.origin)
    } else if (
      !e.target.closest(
        'button,summary,[role="button"],[role="link"],[onclick],label,video,audio,details',
      )
    )
      record('dead', cell)
    const now = performance.now()
    streak = cell === lastCell && now - lastClick < 600 ? streak + 1 : 1
    if (streak === 3) record('rage', cell)
    lastClick = now
    lastCell = cell
  }
  client.crawlFoundrySend = (type, data) => {
    if (!enabled() || data.website !== id || data.name || !['event', 'performance'].includes(type))
      return null
    const path = page(
      typeof data.url === 'string' ? new URL(data.url, location.origin).pathname : location.pathname,
    )
    if (type === 'event') {
      flush()
      lastPage = path
      lastSent = path
      depth = 0
      sentDepth = 0
      streak = 0
    }
    if (!path) return null
    const payload: Record<string, unknown> = { website: id, hostname: host, url: path, proof }
    if (type === 'performance') {
      for (const name of ['lcp', 'fcp', 'inp', 'cls', 'ttfb'])
        if (typeof data[name] === 'number') payload[name] = data[name]
    } else {
      if (typeof data.language === 'string' && /^[a-z]{2,3}(-[a-z0-9]{2,8}){0,2}$/i.test(data.language))
        payload.language = data.language
      if (typeof data.referrer === 'string' && data.referrer) {
        try {
          const ref = new URL(data.referrer, location.origin)
          if (/^https?:$/.test(ref.protocol) && ref.hostname !== host) payload.referrer = ref.origin
        } catch {
          /* Invalid referrers carry no attribution. */
        }
      } else {
        // AI apps often open links without a referrer and only mark them with utm_source.
        // The value itself never leaves the page: a known service is sent as its own origin.
        const source = new URLSearchParams(location.search).get('utm_source')?.trim().toLowerCase() ?? ''
        if (Object.hasOwn(campaigns, source)) payload.referrer = campaigns[source]
      }
      requestAnimationFrame(scroll)
    }
    return payload
  }
  function grant() {
    if (!enabled() || listeners) return
    listeners = new AbortController()
    const { signal } = listeners
    window.addEventListener('scroll', scroll, { passive: true, signal })
    document.addEventListener('click', click, { capture: true, signal })
    window.addEventListener('pagehide', flush, { signal })
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) flush()
      },
      { signal },
    )
    const timer = window.setInterval(flush, 5000)
    signal.addEventListener('abort', () => clearInterval(timer), { once: true })
    if (script) {
      // Reuse the counted view only on the same approved path.
      if (lastSent === location.pathname) lastPage = lastSent
      else client.umami?.track().catch(() => undefined)
      return
    }
    script = document.createElement('script')
    script.src = base + '/umami.js'
    script.referrerPolicy = 'no-referrer'
    if (tag instanceof HTMLScriptElement && tag.nonce) script.nonce = tag.nonce
    Object.assign(script.dataset, {
      websiteId: id,
      hostUrl: base,
      beforeSend: 'crawlFoundrySend',
      performance: 'true',
      doNotTrack: 'true',
      excludeSearch: 'true',
      excludeHash: 'true',
      fetchCredentials: 'omit',
      domains: host,
      errors: 'false',
      distinctId: '',
    })
    document.head.appendChild(script)
  }
  window.addEventListener('crawl-foundry-consent', (event) => {
    allowed = event instanceof CustomEvent && event.detail === true
    if (allowed) {
      grant()
      return
    }
    listeners?.abort()
    listeners = undefined
    pending = []
    lastPage = ''
    // Discard pending thresholds and click sequences across the consent gap.
    depth = sentDepth
    streak = 0
    lastClick = 0
    lastCell = ''
  })
  grant()
}
export const trackingScript = '(' + bootstrap.toString() + ')(' + JSON.stringify(aiCampaigns) + ');'
