import { randomUUID } from 'node:crypto'
import type { Client } from 'pg'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { claimWork, createTask, submitResult } from '@crawlfoundry/core/task-work'
import type { Database, Principal } from '@crawlfoundry/database'

const day = 86_400_000
export type LiveChange = {
  goal: string
  // Paths of garten.example.
  pages: string[]
  // Days since it went live.
  ago: number
  // Clicks in the 28 days before and in the days counted since.
  clicks?: { before: number; after: number; days: number }
}

// A task from its result to the live website, with the measurement as far as it got.
export async function goLive(
  { admin, db }: { admin: Pick<Client, 'query'>; db: Database },
  actor: Principal,
  site: WorkspaceId,
  { goal, pages, ago, clicks }: LiveChange,
) {
  const urls = pages.map((path) => 'https://garten.example' + path)
  const { packageId } = await createTask(db, actor, site, {
    from: 'free',
    task: { goal, rationale: 'Viele fragen danach.', pages: urls },
  })
  await claimWork(db, actor, site, packageId, { key: randomUUID(), minutes: 60 })
  await submitResult(db, actor, site, packageId, {
    ...{ kind: 'instruction', summary: 'Text ersetzt.', briefVersion: 1, key: randomUUID() },
    body: {
      steps: ['Text ersetzen.'],
      pages: urls.map((url) => ({ url, before: '', after: 'Neuer Text' })),
    },
  })
  const at = Date.now() - ago * day
  await admin.query(
    "UPDATE data.work_package SET decision='applied',decided_at=$2,decided_by='user' WHERE id=$1",
    [packageId, at],
  )
  if (clicks) {
    const values = (count: number) => ({
      ...{ clicks: count, impressions: count * 20, ctr: 0.05, position: 6 },
    })
    const done = clicks.days === 28
    await admin.query(
      `UPDATE data.impact_measurement SET before=$2,before_days=28,after=$3,after_days=$4,before_read_at=$5,read_at=$5,
         state=CASE WHEN $6 THEN 'done' ELSE 'measuring' END,measured_at=CASE WHEN $6 THEN $5::bigint END,
         next_at=CASE WHEN $6 THEN NULL ELSE $5::bigint+3600000 END
       WHERE package_id=$1`,
      [packageId, values(clicks.before), values(clicks.after), clicks.days, Date.now(), done],
    )
  }
  return { packageId, liveAt: at }
}
