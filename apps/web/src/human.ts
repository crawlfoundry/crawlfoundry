import { HumanTask } from '@crawlfoundry/contracts/signup'
import { read, RequestError } from './api.ts'

// The server accepts a solution for ten minutes.
const freshFor = 8 * 60_000

async function solve() {
  const challenge = await read(fetch('/api/v1/human', { cache: 'no-store' }), HumanTask)
  const worker = new Worker(new URL('./human-worker.ts', import.meta.url), { type: 'module' })
  try {
    const solution = await new Promise<unknown>((resolve, reject) => {
      worker.onmessage = (event: MessageEvent<unknown>) => resolve(event.data)
      worker.onerror = () => reject(new RequestError('unavailable'))
      worker.postMessage(challenge)
    })
    if (!solution) throw new RequestError('unavailable')
    return btoa(JSON.stringify({ challenge, solution }))
  } finally {
    worker.terminate()
  }
}

// Solved while the person types. One solution counts for one request.
let made: { at: number; proof: Promise<string> } | undefined
export const human = {
  prepare() {
    if (made && Date.now() - made.at < freshFor) return
    const next = { at: Date.now(), proof: solve() }
    made = next
    next.proof.catch(() => {
      if (made === next) made = undefined
    })
  },
  take() {
    human.prepare()
    const { proof } = made!
    made = undefined
    return proof
  },
}
