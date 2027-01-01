import { useEffect } from 'react'
import { currentAddress } from './paths.ts'

// ChatGPT sends the person back to /?chatgpt=<result>. This runs before the router: the address
// becomes the one the person left from, and the tab they left hears the result. A tab that was
// only opened for the sign-in closes itself.
const key = 'cf.ai.back'
const channel = 'cf.ai'
type Back = { address: string; extra: boolean }
function takeBack(): Back {
  const home = { address: '/', extra: false }
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) ?? 'null') as Partial<Back> | null
    sessionStorage.removeItem(key)
    const address = String(stored?.address)
    // Only an address of this app, never another host.
    if (!/^\/(?![/\\])/.test(address)) return home
    return { address, extra: stored?.extra === true }
  } catch {
    return home
  }
}
let result: string | undefined
function read() {
  if (location.pathname !== '/') return
  const found = new URLSearchParams(location.search).get('chatgpt')
  if (found === null) return
  const { address, extra } = takeBack()
  history.replaceState(null, '', address)
  result = /^[a-z_]{1,40}$/.test(found) ? found : 'unavailable'
  if (!extra) return
  const tell = new BroadcastChannel(channel)
  tell.postMessage(result)
  tell.close()
  window.close()
}
read()

// The result this page was opened with, once.
export function takeReturn() {
  const taken = result
  result = undefined
  return taken
}
export const returned = () => result !== undefined
// Without AI the result has no place, now or when AI is shown again.
export function useReturnWithout(ai: boolean) {
  useEffect(() => {
    if (!ai) takeReturn()
  }, [ai])
}

export function onReturn(hear: (result: string) => void) {
  const tell = new BroadcastChannel(channel)
  tell.onmessage = ({ data }: MessageEvent<unknown>) => hear(String(data))
  return () => tell.close()
}

function remember(extra: boolean) {
  try {
    sessionStorage.setItem(key, JSON.stringify({ address: currentAddress(), extra } satisfies Back))
  } catch {
    // Without storage the way back ends on the first page.
  }
}
// A tab of its own keeps the question and every text on this page. It has to open with the click,
// before the server names the address. Where that is not allowed, this page leaves and comes back.
export function leaveFor(url: Promise<string>) {
  remember(true)
  const tab = window.open('', '_blank')
  sessionStorage.removeItem(key)
  return url.then(
    (address) => {
      if (tab && !tab.closed) {
        tab.opener = null
        tab.location.replace(address)
        return
      }
      remember(false)
      location.assign(address)
    },
    (error: unknown) => {
      tab?.close()
      throw error
    },
  )
}
