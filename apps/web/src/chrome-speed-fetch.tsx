import { useState } from 'react'
import type { SpeedBatch, SpeedFetched } from '@crawlfoundry/contracts/chrome-speed'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { ToastLine, type Toast } from './keyword-discovery-buy.tsx'
import type { Translate } from './messages.ts'

// What came of several addresses at once, in one line.
function fetchedText(t: Translate, { items }: SpeedFetched) {
  const count = (outcome: SpeedFetched['items'][number]['outcome']) =>
    items.filter((item) => item.outcome === outcome).length
  const [waiting, full] = [count('waiting'), count('full')]
  return [
    t('csFetched', { count: count('read') }),
    ...(waiting ? [t('csWaiting', { count: waiting })] : []),
    ...(full ? [t('csFull')] : []),
  ].join(' ')
}
// Fetches addresses and says what came of them. The request is free.
export function useSpeedFetch() {
  const { client, t } = usePage()
  const [toast, setToast] = useState<Toast>()
  const command = useCommand()
  const fetch = (batch: SpeedBatch, done?: () => void) =>
    command.run(
      () => client.fetchChromeSpeed(batch),
      (found) => {
        setToast({ text: fetchedText(t, found) })
        done?.()
      },
    )
  return {
    fetch,
    pending: command.pending,
    problem: command.problem,
    say: (text: string) => setToast({ text }),
    toast: toast && <ToastLine toast={toast} close={() => setToast(undefined)} />,
  }
}
