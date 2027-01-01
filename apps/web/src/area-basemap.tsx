import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { MapProfile } from '@crawlfoundry/contracts/documents'
import { Button } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { read } from './api-response.ts'
import { latitudeOf, viewport, type Extent } from './area-projection.ts'
import { SupplierAmount } from './order-money.tsx'
import './area-basemap.css'
export { positionOnMap } from './area-projection.ts'

type MapProps = { body: Extent; width: number; height: number }
const copy = {
  de: {
    offline: 'Straßenkarte deaktiviert',
    failed: 'Straßenkarte nicht verfügbar',
    retry: 'Erneut laden',
    show: 'Straßenkarte laden',
    price: 'Ein Kartenbild über das Betreiberkonto. Maximal',
    free: 'Keine Belastung deines Guthabens. Der Kartendienst erhält deine IP und den Kartenausschnitt.',
  },
  en: {
    offline: 'Street map disabled',
    failed: 'Street map unavailable',
    retry: 'Retry',
    show: 'Load street map',
    price: 'One map image billed to the operator. Maximum',
    free: 'No wallet charge. The map service receives your IP address and the map area.',
  },
}
function Streets({ body, width, height }: MapProps) {
  const { locale } = usePage()
  const ref = useRef<HTMLCanvasElement>(null)
  const { lat, lon } = body.center
  const radiusM = body.radiusM
  const top = body.inset?.top ?? 0
  const bottom = body.inset?.bottom ?? 0
  const [failed, setFailed] = useState(false)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const element = ref.current
    if (!element || width <= 0 || height <= 0) return
    const view = viewport({ center: { lat, lon }, radiusM, inset: { top, bottom } }, width, height)
    let stop = new AbortController()
    let timer: number
    function redraw() {
      stop.abort()
      stop = new AbortController()
      const signal = stop.signal
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        import('./area-streets.ts')
          .then(({ drawStreets }) => drawStreets(element!, view, signal))
          .then(() => {
            if (!signal.aborted) setFailed(false)
          })
          .catch(() => {
            if (!signal.aborted) setFailed(true)
          })
      }, 100)
    }
    const observer = new MutationObserver(redraw)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    redraw()
    return () => {
      clearTimeout(timer)
      stop.abort()
      observer.disconnect()
    }
  }, [lat, lon, radiusM, top, bottom, width, height, attempt])
  return (
    <>
      <canvas ref={ref} aria-hidden="true" hidden={failed} />
      {failed ? (
        <span className="ar-source" role="status">
          {copy[locale].failed}{' '}
          <Button variant="link" onClick={() => retry(attempt + 1)}>
            {copy[locale].retry}
          </Button>
        </span>
      ) : (
        <span className="ar-source">
          <a href="https://openfreemap.org/" target="_blank" rel="noreferrer">
            OpenFreeMap
          </a>{' '}
          <a href="https://openmaptiles.org/" target="_blank" rel="noreferrer">
            © OpenMapTiles
          </a>{' '}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
            © OpenStreetMap
          </a>
        </span>
      )}
    </>
  )
}

function CloudImage({
  body,
  width,
  height,
  profile,
}: MapProps & { profile: Extract<MapProfile, { provider: 'google' }> }) {
  const { locale } = usePage()
  const c = copy[locale]
  const [confirmed, confirm] = useState<string>()
  const [failed, fail] = useState(false)
  const view = viewport(body, width, height)
  const zoom = Math.max(
    0,
    Math.min(20, Math.floor(Math.log2((640 * view.pixels) / Math.max(width, height) / 256))),
  )
  const scale = (256 * 2 ** zoom) / view.pixels
  const dimensions = [width, height]
    .map((px) => Math.min(640, Math.max(1, Math.round(px * scale))))
    .join('x')
  const params = new URLSearchParams({
    center: (body.inset ? latitudeOf(view.center.y) : body.center.lat) + ',' + body.center.lon,
    zoom: String(zoom),
    size: dimensions,
    scale: '2',
    key: profile.browserKey,
  })
  const url = 'https://maps.googleapis.com/maps/api/staticmap?' + params.toString()
  // No background retry, provider switch or automatic paid request on resize.
  if (confirmed === url && !failed)
    return <img alt="" referrerPolicy="origin" src={url} onError={() => fail(true)} />
  return (
    <div className="ar-consent">
      {failed && <strong role="status">{c.failed}</strong>}
      <span>
        {c.price} <SupplierAmount value={profile.maximumUsd} maximum />. {c.free}
      </span>
      <Button
        onClick={() => {
          fail(false)
          confirm(url)
        }}
      >
        {c.show}
      </Button>
    </div>
  )
}

export function AreaBasemap(props: MapProps) {
  const { locale, site } = usePage()
  const status = useQuery({
    queryKey: ['map-profile', site.workspaceId],
    staleTime: Infinity,
    retry: false,
    queryFn: ({ signal }) => read(fetch('/api/v1/map-profile', { signal }), MapProfile),
  })
  const profile = status.data
  const { body, width, height } = props
  if (!width || !height) return null
  return (
    <div className="ar-background" key={[body.center.lat, body.center.lon, body.radiusM].join(':')}>
      {profile?.provider === 'openfreemap' ? (
        <Streets {...props} />
      ) : profile?.provider === 'google' ? (
        <CloudImage key={[width, height, profile.maximumUsd].join(':')} {...props} profile={profile} />
      ) : (
        !status.isPending && (
          <span className="ar-source">
            {status.isError ? copy[locale].failed : copy[locale].offline}
          </span>
        )
      )}
    </div>
  )
}
