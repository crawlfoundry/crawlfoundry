import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@crawlfoundry/ui'
import type { Position } from '@crawlfoundry/contracts/keywords'
import type { CampaignMatrix, RankCampaign, RankHistory } from '@crawlfoundry/contracts/rank-campaigns'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { exportRows } from './delimited.ts'
import { LoadProblem } from './evidence.tsx'
import { campaignRows, validMatrix } from './ranking-export-data.ts'

const size = 12

// Exports every run of the selected period, not only the visible page of the matrix.
export function ExportCampaign({ campaign, history }: { campaign: RankCampaign; history: RankHistory }) {
  const { client, feed, generation, site, t } = usePage()
  const [failure, setFailure] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const request = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => request.current?.abort(), [])
  async function collect(signal: AbortSignal) {
    const runs = [...history.runs].reverse()
    const points = new Map<string, (Position | null)[]>()
    let items: CampaignMatrix['items'] = []
    for (let offset = 0; offset < runs.length; offset += size) {
      const ids = runs.slice(offset, offset + size).map((run) => run.order.id)
      const data = await client.campaignMatrix(campaign.id, ids, signal)
      signal.throwIfAborted()
      if (
        feed.getSnapshot().generation !== generation ||
        !validMatrix(campaign, history.phrases, ids, site.workspaceId, data)
      )
        throw new RequestError('forbidden')
      items = data.items
      for (const { row, points: page } of data.items)
        points.set(row.id, [...(points.get(row.id) ?? []), ...page])
    }
    const rows = campaignRows(campaign, runs, points, items, (n) => t('rxNotFound', { n }))
    exportRows('rankings-' + campaign.title.replace(/[^\p{L}\p{N}]+/gu, '-').toLowerCase(), rows)
  }
  function start() {
    if (request.current || !history.runs.length) return
    const controller = new AbortController()
    request.current = controller
    setFailure(undefined)
    setBusy(true)
    collect(controller.signal)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setFailure(error)
      })
      .finally(() => {
        if (request.current !== controller) return
        request.current = null
        setBusy(false)
      })
  }
  return (
    <>
      <Button variant="link" icon="download" disabled={busy} onClick={start}>
        {t('rxExport')}
      </Button>
      {failure !== undefined && <LoadProblem error={failure} />}
    </>
  )
}
