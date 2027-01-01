import { InvitationReceipt } from '@crawlfoundry/contracts/mail'
import { readHandoverCode } from '@crawlfoundry/contracts/site-transfer'
import { handoverMark as mark } from './paths.ts'

// /#handover=<code> opens the takeover of a website. The code leaves the address before the
// router, a log or a bookmark can keep it. A page reload requires the original link.
let code: string | undefined
let signed: { code: string; receipt: string } | undefined
let version = 0
const listeners = new Set<() => void>()
function read() {
  if (!location.hash.startsWith(mark)) return
  code = typedCode(location.hash) ?? ''
  history.replaceState(null, '', location.pathname + location.search)
  version++
  for (const listener of listeners) listener()
}
read()
window.addEventListener('popstate', read)
window.addEventListener('hashchange', read)
export const handoverLink = {
  // Empty when the link carried no valid code, undefined when no link was opened.
  take: () => {
    const taken = code
    code = undefined
    return taken
  },
  receipt: (value: string) => (signed?.code === value ? signed.receipt : undefined),
  getVersion: () => version,
  subscribe: (listener: () => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
}

// What somebody typed or pasted: the code itself or the whole link.
export function typedCode(input: string) {
  const at = input.indexOf(mark)
  if (at < 0) return readHandoverCode(input)
  const fragment = input.slice(at + mark.length)
  const receipt = InvitationReceipt.safeParse(fragment.slice(20)).data
  if (fragment[19] !== '.' || !receipt) return readHandoverCode(fragment)
  const value = readHandoverCode(fragment.slice(0, 19))
  if (value) signed = { code: value, receipt }
  return value
}
