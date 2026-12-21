import { Icon } from './primitives.tsx'

// The path of an address without the host: "/rosen/schnitt?x=1". The root is "/".
export function urlPath(url: string) {
  try {
    const parsed = new URL(url)
    return decodeURI(parsed.pathname) + parsed.search
  } catch {
    return url
  }
}

// A ranking or competitor page: a small symbol and the path, the full address on
// hover. It opens in a new tab and never passes this page as the opener.
export function UrlLink({ url, host = false }: { url: string; host?: boolean }) {
  let shown = urlPath(url)
  if (host) {
    try {
      shown = new URL(url).hostname.replace(/^www\./, '') + (shown === '/' ? '' : shown)
    } catch {
      // The plain value stays.
    }
  }
  return (
    <a className="url-link" href={url} target="_blank" rel="noopener noreferrer" title={url}>
      <Icon name="external" />
      <bdi>{shown}</bdi>
    </a>
  )
}
