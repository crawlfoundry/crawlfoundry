// The operator can stop a receiver even when physical backup is interrupted
// before its first signed index record, or the external volume goes offline.
import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { Installation } from './config.ts'
import { recordFile, syncParent } from './files.ts'

const path = (home: string) => join(home, 'wal-capture.json')
type Owner = Pick<Installation, 'id' | 'epoch' | 'home'>
const session = z.strictObject({
  source: z.string().regex(/^cf[a-f0-9]{16}$/),
  epoch: z.uuid(),
  vault: z.string().min(1),
  token: z.uuid(),
  image: z.string().regex(/^sha256:[0-9a-f]{64}$/),
})

export function capturing(home: string) {
  return !!lstatSync(path(home), { throwIfNoEntry: false })
}
export const stopFirst = 'Stop WAL capture with wal-stop and start a fresh series after the change.'
export function requireWalIdle(home: string) {
  if (capturing(home)) throw new Error(stopFirst)
}

export function beginCapture(i: Owner, vault: string, image: string) {
  const grant = session.parse({ source: i.id, epoch: i.epoch, vault, image, token: randomUUID() })
  recordFile(path(i.home), JSON.stringify(grant))
  return grant.token
}

export function endCapture(
  i: Owner,
  vault: string | undefined,
  stop: (token: string, image: string, root: string) => void,
) {
  const file = path(i.home)
  const info = lstatSync(file, { throwIfNoEntry: false })
  if (!info) return false
  let active: z.infer<typeof session>
  try {
    if (!info.isFile() || info.size > 8192) throw new Error()
    active = session.parse(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    throw new Error(
      'Invalid wal-capture.json. Check the original WAL receiver and recover its ownership record before continuing.',
    )
  }
  if (active.source !== i.id || active.epoch !== i.epoch || (vault && active.vault !== vault))
    throw new Error('Check the WAL capture owner and directory')
  // An unavailable daemon or unexpected receiver must keep updates blocked.
  stop(active.token, active.image, active.vault)
  unlinkSync(file)
  syncParent(file)
  return true
}
