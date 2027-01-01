import { useState } from 'react'
import { ToolButton } from '@crawlfoundry/ui'
import { placeCode } from './area-view.ts'
import { LocalWindow } from './area-window.tsx'
import { usePage } from './context.ts'
import { useSiteOptions } from './site-options.ts'

// Who may plan measurements of this website.
export function usePlansAreas() {
  const { site } = usePage()
  const options = useSiteOptions()
  return (
    site.canStart &&
    options.isSuccess &&
    options.data.workspaceId === site.workspaceId &&
    options.data.canManage
  )
}

// Who may start here usually plans too, so the button holds its place until the options tell.
export function usePlanRoom() {
  const { site } = usePage()
  const { isPending } = useSiteOptions()
  const plan = usePlansAreas()
  return plan || (site.canStart && isPending)
}

// Beside the business profiles the same button adds a business to measure on Google Maps.
export function MapsPlan() {
  const { t, go, path, search } = usePage()
  const [open, setOpen] = useState(false)
  const plan = usePlansAreas()
  if (!usePlanRoom()) return null
  return (
    <>
      <ToolButton
        icon="plus"
        label={t('lrMeasureMaps')}
        disabled={!plan}
        onClick={() => setOpen(true)}
      />
      {open && (
        <LocalWindow
          surface="maps"
          close={() => setOpen(false)}
          saved={({ id }) => go(path, { site: search.site, arSurface: 'maps', arPlace: placeCode(id) })}
        />
      )}
    </>
  )
}
