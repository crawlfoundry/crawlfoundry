import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { atomicFile } from './files.ts'

// Keep the full set before replaying the first batch. In particular there
// may be no previous server to consult again after an interrupted recovery.
export function recoveryReceipts(home: string, epoch: string, additional: string[]) {
  const file = join(home, 'erasure-replay.json')
  const list = z.array(z.string().regex(/^[0-9a-f]{64}$/))
  const prior = existsSync(file)
    ? z
        .strictObject({ epoch: z.literal(epoch), receipts: list })
        .parse(JSON.parse(readFileSync(file, 'utf8'))).receipts
    : []
  const receipts = [...new Set([...prior, ...list.parse(additional)])]
  atomicFile(file, JSON.stringify({ epoch, receipts }))
  return receipts
}
