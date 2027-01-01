import { z } from 'zod'
import type { Printer } from '@crawlfoundry/contracts/render'
import { printExport, printReport } from '@crawlfoundry/core/worker'
import { printQueue, type Database } from '@crawlfoundry/database'
import { workJobs } from './job.ts'
import { localRenderer } from './render-client.ts'

const Delivery = z.strictObject({ v: z.literal(1), id: z.uuid(), report: z.literal(true).optional() })
const local = (): Printer | undefined =>
  process.env.CF_RENDER_ENABLED === '1' ? localRenderer() : undefined

// Turns a waiting page into a PDF (packages/core/src/exports.ts). Only the renderer prints.
export async function printWorker(db: Database, stop: AbortSignal, printer = local()) {
  await workJobs(db, printQueue, { batchSize: 1, pollingIntervalSeconds: 1 }, async (job) => {
    const { id, report } = Delivery.parse(job.data)
    if (id !== job.id) throw new Error('Unexpected print identity')
    const signal = AbortSignal.any([stop, AbortSignal.timeout(35_000)])
    const print = report ? printReport : printExport
    await print(db, id, async (page) =>
      printer ? printer.print(page, signal) : { ok: false, reason: 'unavailable' },
    )
  })
}
