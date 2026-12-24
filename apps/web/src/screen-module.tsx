import { lazy, useState } from 'react'
import { Button, Notice } from '@crawlfoundry/ui'
import type { Shell } from './context.ts'
import { reloadPage } from './draft.ts'

function MissingModule({ t }: Pick<Shell, 't'>) {
  return (
    <Notice title={t('moduleMissing')} action={<Button onClick={reloadPage}>{t('reload')}</Button>} />
  )
}
// All deferred screens share the same recovery path after an update. A screen whose
// code has not arrived suspends, and the fallback then replaces the whole page, head
// included, for at least React's 300 ms reveal throttle. So the code of a screen is
// fetched as soon as its address is known (loadScreen), and a screen whose code is
// already here renders at once.
export function screenModule<P extends object = object>(
  load: () => Promise<React.ComponentType<P & Pick<Shell, 't'>>>,
) {
  type Screen = React.ComponentType<P & Pick<Shell, 't'>>
  let ready: Screen | undefined
  let loading: Promise<Screen> | undefined
  const start = () =>
    (loading ??= load()
      .catch((): Screen => MissingModule)
      .then((screen) => (ready = screen)))
  const Deferred = lazy(() => start().then((screen) => ({ default: screen })))
  function ScreenModule(props: P & Pick<Shell, 't'>) {
    // Chosen once per mount: code arriving later never remounts a shown screen.
    const [Ready] = useState(() => ready)
    return Ready ? <Ready {...props} /> : <Deferred {...props} />
  }
  // Nothing to wait for once the code is here.
  return Object.assign(ScreenModule, { fetch: () => (ready ? undefined : start()) })
}
