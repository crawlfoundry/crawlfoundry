import { once } from 'node:events'
import { z } from 'zod'
import { policy } from '@crawlfoundry/core'
import { openDatabase } from '@crawlfoundry/database'
import { runConnectWorker } from '@crawlfoundry/worker/run'
import { configuredConnect } from '../packages/core/src/connect-live.ts'

// Only the disposable cluster's worker connection and a synthetic local
// profile cross IPC. No supplier credential or network transport is available.
const nonce = z.uuid().parse(process.argv[2])
const identity = { nonce, pid: process.pid }
const disconnected = () => process.exit(1)
process.once('disconnect', disconnected)
const receive = async () =>
  (await once(process, 'message', { signal: AbortSignal.timeout(30000) }))[0] as unknown
process.send?.(identity)
const input = z
  .strictObject({
    nonce: z.literal(nonce),
    url: z
      .string()
      .regex(/^postgresql:\/\/cf_worker:[a-f0-9]{64}@127\.0\.0\.1:\d+\/cf_live_[0-9a-f]{24}$/),
    client: z.looseObject({
      id: z.uuid(),
      epoch: z.uuid(),
      origin: z.literal('https://site.example.org'),
      side: z.literal('local'),
    }),
  })
  .parse(await receive())
const { client } = input
const delivered = Promise.withResolvers<void>()
const peer = configuredConnect(client, client.id, client.origin, client.epoch, async (request) => {
  process.send?.({ ...identity, request })
  const reply = z.string().parse(await receive())
  delivered.resolve()
  return reply
})
if (peer.side !== 'local') throw new Error('Expected local worker')
const db = await openDatabase({
  url: input.url,
  role: 'worker',
  epoch: client.epoch,
  policy,
  serviceMode: 'connect-local',
})
// Both starts run the production entry point with identical inputs. The
// parent withholds the first reply. Normal shutdown drains the status poll.
const stop = await runConnectWorker(db, peer)
await delivered.promise
await stop()
process.off('disconnect', disconnected)
process.disconnect?.()
