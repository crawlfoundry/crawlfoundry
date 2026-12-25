import { useState, useSyncExternalStore } from 'react'
import { Button, Dialog } from '@crawlfoundry/ui'
import type { Shell } from './context.ts'

// Turning the second step on replaces the session, and the whole page loads again.
// The codes are shown only once, so they wait outside of it.
let codes: readonly string[] | undefined
const listeners = new Set<() => void>()
const tell = () => {
  for (const listener of listeners) listener()
}
export const spareCodes = {
  set(next: readonly string[]) {
    codes = next
    tell()
  },
  clear() {
    codes = undefined
    tell()
  },
  read: () => codes,
  subscribe: (listener: () => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
}

function save(list: readonly string[]) {
  const url = URL.createObjectURL(new Blob([list.join('\n') + '\n'], { type: 'text/plain' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'crawl-foundry-codes.txt'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function SpareCodes({ t }: Pick<Shell, 't'>) {
  const list = useSyncExternalStore(spareCodes.subscribe, spareCodes.read)
  const [asked, ask] = useState(false)
  if (!list) return null
  const done = () => {
    ask(false)
    spareCodes.clear()
  }
  return (
    // Closing by accident would lose them, so the first attempt asks.
    <Dialog title={t('sfCodesTitle')} closeLabel={t('close')} close={() => (asked ? done() : ask(true))}>
      <div className="stack">
        <p>{t('sfCodesText')}</p>
        <ul className="factor-codes">
          {list.map((code) => (
            <li key={code}>{code}</li>
          ))}
        </ul>
        {asked && <p role="alert">{t('sfCodesAsk')}</p>}
        <div className="actions end">
          <Button icon="download" onClick={() => save(list)}>
            {t('sfCodesSave')}
          </Button>
          <Button variant="primary" onClick={done}>
            {t('sfCodesDone')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
