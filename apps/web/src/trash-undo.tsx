import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { trashArea } from '@crawlfoundry/contracts/trash'
import { Button } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { announce } from './closure-api.ts'
import { useSessionPage, type Route, type Search } from './context.ts'
import type { Label, Translate } from './messages.ts'
import { Toast } from './toast.tsx'
import { trashApi, type Binning, type BinHome, type Returned } from './trash-api.ts'
import { binKind } from './trash-kinds.ts'

// Why something stayed in the trash, always with the next step.
export function whyLabel(error: NonNullable<Returned['error']>, kind: string): Label {
  // One schedule for each tool of a website.
  if (error === 'conflict' && kind === 'automation.schedule') return 'tbScheduleThere'
  switch (error) {
    case 'duplicate':
      return binKind(kind).named ? 'tbNameTaken' : 'tbSameThere'
    case 'limit_reached':
      return 'tbFull'
    case 'forbidden':
      return 'tbForbidden'
    case 'not_found':
      return 'tbMissing'
    case 'conflict':
      return 'tbConflict'
  }
}
export const backText = (t: Translate, { kind, name, count }: Omit<Binning, 'parts'>) =>
  name ? t(binKind(kind).paused ? 'tbIsPaused' : 'tbIsBack', { name }) : t('tbAreBack', { count })

// The page of a trash, opened on one area.
export function binPage({ kind, id }: Pick<BinHome, 'kind' | 'id'>, area?: string) {
  const filter = area && { filter: area }
  const page: [Route, Search] =
    kind === 'site'
      ? ['/papierkorb', { site: id, ...filter }]
      : ['/org/papierkorb', { org: id, ...filter }]
  return page
}

// The message right after deleting, the same in every area (useBinned). What "Undo" brought goes
// into the message itself, because pages load again around it.
export function BinnedToast({ bin }: { bin: Binning }) {
  const { t, data, feed, go, href } = useSessionPage()
  const queries = useQueryClient()
  const [busy, setBusy] = useState(false)
  const { parts, kind, name, count, failed } = bin
  async function undo() {
    setBusy(true)
    try {
      const answers = await Promise.all(
        parts.map(({ home, back }) => trashApi(data.identity.session, home).bring(back)),
      )
      const stuck = answers.flatMap(({ items }) => items).filter(({ error }) => error)
      const error = stuck[0]?.error
      announce(
        error
          ? { bin: { ...bin, failed: { why: whyLabel(error, kind), stuck: stuck.length } } }
          : { text: backText(t, bin) },
      )
      // Whatever shows the thing or counts it reads anew.
      queries.invalidateQueries().catch(feed.fail)
      feed.refresh()
    } catch (error) {
      if (error instanceof RequestError && error.code === 'unauthorized') feed.fail(error)
      else announce({ bin: { ...bin, failed: { why: errorLabel(error) } } })
    } finally {
      setBusy(false)
    }
  }
  const [first] = parts
  const place = first && binPage(first.home, trashArea(kind))
  const stuck = failed?.stuck
  const lies = name ? t('tbLies', { name }) : t('tbLie', { count })
  const stays = stuck && (name ? t('tbNotBack', { name }) : t('tbNoneBack', { count: stuck }))
  return (
    <Toast text={failed ? [stays, t(failed.why)].filter(Boolean).join(' ') : lies}>
      {!failed ? (
        <Button
          variant="link"
          disabled={busy}
          onClick={() => {
            undo().catch(feed.fail)
          }}
        >
          {t('tbUndo')}
        </Button>
      ) : (
        place && (
          <Button
            variant="link"
            href={href(...place)}
            onClick={() => {
              announce()
              go(...place)
            }}
          >
            {t('tbOpenBin')}
          </Button>
        )
      )}
    </Toast>
  )
}
