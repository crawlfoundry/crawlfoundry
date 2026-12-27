import { useEffect, useState } from 'react'
import { SourceDialog } from './admin-connect.tsx'
import { useSessionPage } from './context.ts'
import { useFlow } from './first-setup-stage.tsx'
import { AccessSetUp } from './instance-providers.tsx'
import { setupReturn } from './setup-return.ts'
import { setupWords, type ProviderSetupWord } from './setup-words.ts'

// data and answers: from where they come once Connect is there.
type Area = 'data' | 'answers'

// The windows of the accesses over a page of the setup. What they stored shows right after.
export function useWindows() {
  const { search, go } = useSessionPage()
  const { setup, page } = useFlow()
  const [area, setArea] = useState<Area>()
  const { from } = search
  // The address names the open access, so a reload and the way back from a sign-in end here again.
  const word = setupWords.providers.find((item) => item === search.setup)
  const open = (next?: ProviderSetupWord, sheet?: number, replace = true) =>
    go('/einrichtung', { s: page, from, setup: next, sheet }, replace)
  useEffect(() => {
    if (word !== 'github') return undefined
    setupReturn.set(word, from)
    return setupReturn.clear
  }, [word, from])
  const close = () => {
    setArea(undefined)
    if (word) open()
    setup.changed().catch(() => undefined)
  }
  const window = word ? (
    <AccessSetUp
      key={word}
      word={word}
      returned={search.github}
      sheet={search.sheet}
      turn={(sheet) => open(word, sheet)}
      close={close}
    />
  ) : (
    area && <SourceDialog connect={setup.connect} area={area} close={close} />
  )
  const show = (next: ProviderSetupWord | Area) =>
    next === 'data' || next === 'answers' ? setArea(next) : open(next, undefined, false)
  return { window, show }
}
