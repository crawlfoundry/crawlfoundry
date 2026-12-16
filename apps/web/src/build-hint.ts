// A stale tab of the same release can reject newly added fields as a proxy fault.
// A mismatched build header or a newer entry in the static start page turns that into a reload hint.
const pattern = /^\/assets\/(index-[\w-]+\.js)$/
const buildId = /^index-[\w-]+\.js$/

type ScriptHost = {
  querySelectorAll(selectors: string): Iterable<{ getAttribute(name: string): string | null }>
}

export function entryBuild(root: ScriptHost): string | undefined {
  const scripts = [...root.querySelectorAll('script[type="module"]')].map((s) => s.getAttribute('src'))
  const [src] = scripts
  const match = scripts.length === 1 && src ? pattern.exec(src) : null
  return match?.[1]
}

async function probe(loaded: string): Promise<boolean> {
  try {
    const response = await fetch('/index.html', {
      mode: 'same-origin',
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
    })
    if (!response.ok || !response.headers.get('Content-Type')?.startsWith('text/html')) return false
    const html = await response.text()
    if (html.length > 65536) return false
    // Inspect the entry without executing scripts or inserting nodes into the live page.
    const page = new DOMParser().parseFromString(html, 'text/html')
    if (!page.querySelector('meta[name="cf-release"]')?.getAttribute('content')) return false
    const current = entryBuild(page)
    return current !== undefined && current !== loaded
  } catch {
    return false
  }
}

let changed = false
let pending: Promise<boolean> | undefined

export function buildChanged(serverBuild?: string | null): Promise<boolean> {
  const loaded = typeof document === 'undefined' ? undefined : entryBuild(document)
  if (!loaded) return Promise.resolve(false)
  if (changed) return Promise.resolve(true)
  const remote = serverBuild?.trim()
  if (remote && buildId.test(remote) && remote !== loaded) {
    changed = true
    return Promise.resolve(true)
  }
  pending ??= probe(loaded)
    .then((result) => (changed ||= result))
    .finally(() => {
      pending = undefined
    })
  return pending
}
