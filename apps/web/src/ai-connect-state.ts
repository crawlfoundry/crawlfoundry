import type { z } from 'zod'
import {
  personal,
  type AiPayer,
  type PersonalAi,
  type PersonalWay,
} from '@crawlfoundry/contracts/ai-payer'
import type { StarterView } from '@crawlfoundry/contracts/computer'
import type { Label } from './messages.ts'

// What every state of an own AI says and what helps. One table for the chat, the texts and the
// account, so the same reason never reads differently.

export const ways = ['claude_computer', 'chatgpt_plan', 'gemini_key'] as const
export const names: Record<PersonalWay, string> = {
  claude_computer: 'Claude',
  chatgpt_plan: 'ChatGPT',
  gemini_key: 'Gemini',
}
export type Link = PersonalAi['ways'][number]
type Starter = z.infer<typeof StarterView>
export type Tone = '' | 'good' | 'warn'

export type Step =
  // The one-time command of the server.
  | { kind: 'code' }
  | { kind: 'command'; value: string }
  | { kind: 'chatgpt'; label: Label }
  // Where Google gives out keys, and the field for one.
  | { kind: 'google' }
  | { kind: 'key' }
  | { kind: 'text'; label: Label; tip?: Label }
export type Sight = {
  title: Label
  text: Label
  steps?: readonly Step[]
  reopen?: true
  facts?: readonly (readonly [Label, Label])[]
  note?: readonly ['info' | 'warn', Label]
  // Nothing tells us that it goes on, so the person can look again.
  check?: true
}

const say = (label: Label, tip?: Label): Step => ({ kind: 'text', label, ...(tip && { tip }) })
const paste = say('myPaste', 'myPasteTip')
const pair: readonly Step[] = [{ kind: 'code' }, paste, say('myOpen', 'myOpenTip')]
const key: readonly Step[] = [{ kind: 'google' }, { kind: 'key' }]
const sign = (label: Label): readonly Step[] => [
  { kind: 'chatgpt', label },
  say('myChatgptAgree'),
  say('myChatgptBack'),
]
const today: Sight = {
  title: 'myTodayTitle',
  text: 'myTodayText',
  facts: [
    ['myOnward', 'myTodayNext'],
    ['myQuestion', 'myQuestionStays'],
    ['myMeanwhile', 'myMeanwhileText'],
  ],
}
const used = (onward: Label): Sight => ({
  title: 'myUsedTitle',
  text: 'myUsedText',
  facts: [
    ['myOnward', onward],
    ['myQuestion', 'myQuestionStays'],
    ['myMeanwhile', 'myMeanwhileText'],
  ],
  check: true,
})
const denied: Sight = {
  title: 'myDeniedTitle',
  text: 'myDeniedText',
  facts: [
    ['myDeniedFor', 'myDeniedForText'],
    ['myDeniedWho', 'myDeniedWhoText'],
    ['myDeniedElse', 'myDeniedElseText'],
  ],
}
const setup: Sight = {
  title: 'mySetupTitle',
  text: 'mySetupText',
  facts: [
    ['mySetupWho', 'mySetupWhoText'],
    ['myMeanwhile', 'myMeanwhileText'],
  ],
}
const ownComputer: Sight = {
  title: 'myLocalTitle',
  text: 'myLocalText',
  facts: [
    ['myLocalHow', 'myLocalHowText'],
    ['myLocalWho', 'myLocalWhoText'],
    ['myLocalElse', 'myLocalElseText'],
  ],
}
const failing: Sight = {
  title: 'myError',
  text: 'myErrorText',
  reopen: true,
  note: ['info', 'mySignNote'],
}
const silent: Sight = {
  title: 'myChatgptDown',
  text: 'myDownText',
  facts: [
    ['myQuestion', 'myQuestionStays'],
    ['myMeanwhile', 'myMeanwhileText'],
  ],
  check: true,
}
// The first one of each is what stands there for a reason this page does not know yet.
const sights: Record<PersonalWay, { otherwise: Sight } & Record<string, Sight>> = {
  claude_computer: {
    otherwise: failing,
    setup,
    error: failing,
    unavailable: failing,
    disconnected: { title: 'myClaude', text: 'myClaudeText', steps: pair },
    phone: {
      title: 'myPhone',
      text: 'myPhoneText',
      steps: [say('myPhone1'), say('myPhone2'), say('myPhone3')],
      note: ['info', 'myPhoneWait'],
    },
    expired: { title: 'myExpired', text: 'myExpiredText', steps: pair },
    offline: {
      title: 'myOffTitle',
      text: 'myOffText',
      reopen: true,
      note: ['info', 'myOffNote'],
    },
    working: {
      title: 'myBusyTitle',
      text: 'myBusyText',
      facts: [
        ['myChat', 'myChatBusy'],
        ['myTexts', 'myTextsWait'],
      ],
    },
    signed_out: {
      title: 'mySignTitle',
      text: 'mySignText',
      steps: [{ kind: 'command', value: 'claude auth login' }, paste, say('mySignAgree')],
      note: ['info', 'mySwitched'],
    },
    outdated: {
      title: 'myOldTitle',
      text: 'myOldText',
      steps: [{ kind: 'command', value: 'claude update' }, paste],
      note: ['info', 'myOldNote'],
    },
    unsafe: {
      title: 'myUnsafe',
      text: 'myUnsafeText',
      reopen: true,
      note: ['info', 'mySignNote'],
    },
    limit: used('myOnwardClaude'),
    daily_limit: today,
    blocked: denied,
  },
  chatgpt_plan: {
    otherwise: silent,
    unavailable: silent,
    disconnected: {
      title: 'myChatgpt',
      text: 'myChatgptText',
      steps: sign('myChatgptGo'),
      note: ['info', 'myChatgptOnly'],
    },
    reconnect: {
      title: 'myChatgptSign',
      text: 'myChatgptSignText',
      steps: sign('myChatgptAgain'),
    },
    ineligible: {
      title: 'myChatgptPlan',
      text: 'myChatgptPlanText',
      facts: [
        ['myQuestion', 'myQuestionStays'],
        ['myMeanwhile', 'myMeanwhileText'],
      ],
      check: true,
    },
    quota: used('myOnwardChatgpt'),
    daily_limit: today,
    blocked: denied,
    setup,
    cloud: ownComputer,
    public_address: ownComputer,
    operator: ownComputer,
  },
  gemini_key: {
    otherwise: { title: 'myGeminiDown', text: 'myGeminiDownText', steps: key },
    unavailable: { title: 'myGeminiDown', text: 'myGeminiDownText', steps: key },
    disconnected: {
      title: 'myGemini',
      text: 'myGeminiText',
      steps: key,
      note: ['info', 'myGeminiNote'],
    },
    reconnect: { title: 'myGeminiBad', text: 'myGeminiBadText', steps: key },
    quota: {
      title: 'myGeminiUsed',
      text: 'myGeminiUsedText',
      steps: key,
      note: ['info', 'myGeminiUsedNote'],
    },
    daily_limit: today,
    blocked: denied,
    setup,
  },
}
const costs: Record<PersonalWay, readonly (readonly [Label, Label])[]> = {
  claude_computer: [
    ['myCosts', 'myCostsPlan'],
    ['myComputer', 'myComputerOn'],
    ['myImportant', 'myImportantText'],
  ],
  chatgpt_plan: [
    ['myCosts', 'myCostsPlan'],
    ['myComputer', 'myComputerFree'],
  ],
  gemini_key: [
    ['myCosts', 'myCostsGoogle'],
    ['myComputer', 'myComputerFree'],
  ],
}
export const leaving: Record<PersonalWay, Sight> = {
  claude_computer: {
    title: 'myCutTitle',
    text: 'myCutText',
    facts: [
      ['myHere', 'myCutClaude'],
      ['myAtClaude', 'myAtStays'],
      ['myAtComputer', 'myAtComputerText'],
    ],
  },
  chatgpt_plan: {
    title: 'myCutTitle',
    text: 'myCutText',
    facts: [
      ['myHere', 'myCutChatgpt'],
      ['myAtChatgpt', 'myAtChatgptText'],
      ['myAfter', 'myAfterText'],
    ],
  },
  gemini_key: {
    title: 'myCutTitle',
    text: 'myCutText',
    facts: [
      ['myHere', 'myCutGemini'],
      ['myAtGoogle', 'myAtGoogleText'],
      ['myAfter', 'myAfterText'],
    ],
  },
}

// "blocked" means two things: the computer could not start safely, or the website does not
// allow it. Only the starter knows the first.
export function caseOf({ way, reason }: Link, starter: Starter | undefined, phone: boolean) {
  if (reason === null) return 'ready'
  if (way !== 'claude_computer') return reason
  if (reason === 'blocked' && starter?.device?.state === 'blocked') return 'unsafe'
  if (reason === 'disconnected' || reason === 'expired') {
    if (starter?.reopenCommand === null) return 'setup'
    if (phone) return 'phone'
  }
  return reason
}
export function sightOf(
  link: Link,
  state: string,
  chosen: boolean,
  reopenCommand: string | null | undefined,
): Sight {
  const { way } = link
  if (state === 'ready')
    return { title: 'myOn', text: chosen ? 'myOnText' : 'myOnOther', facts: costs[way] }
  const table = sights[way]
  const sight = Object.hasOwn(table, state) ? table[state]! : table.otherwise
  if (!sight.reopen) return sight
  if (!reopenCommand) return setup
  return { ...sight, steps: [{ kind: 'command', value: reopenCommand }, paste] }
}

// Nobody but the operator can connect ChatGPT, and not in the Cloud. Others never see it.
export const offered = (view: PersonalAi, operator: boolean) =>
  ways.flatMap((way) => {
    const link = view.ways.find((item) => item.way === way)
    if (!link) return []
    const closed = link.reason === 'cloud' || link.reason === 'operator' || !operator
    return way === 'chatgpt_plan' && closed && !link.connected ? [] : [link]
  })

const short: Record<string, readonly [Label, Tone]> = {
  disconnected: ['myNow', ''],
  offline: ['myOff', 'warn'],
  working: ['myBusy', 'warn'],
  limit: ['myUsed', 'warn'],
  quota: ['myUsed', 'warn'],
  daily_limit: ['myToday', 'warn'],
  signed_out: ['myAgain', 'warn'],
  reconnect: ['myAgain', 'warn'],
  expired: ['myAnew', 'warn'],
  outdated: ['myOld', 'warn'],
  blocked: ['myDenied', 'warn'],
  setup: ['mySetUp', 'warn'],
  cloud: ['myNotHere', 'warn'],
  public_address: ['myNotHere', 'warn'],
  operator: ['myNotHere', 'warn'],
  ineligible: ['myNotHere', 'warn'],
}
const over: Record<AiPayer['way'], Label> = {
  claude_computer: 'myOverClaude',
  chatgpt_plan: 'myOverChatgpt',
  gemini_key: 'myOverGemini',
  wallet: 'myOverBalance',
  local: 'myOverLocal',
  own_key: 'myOverKey',
  connect: 'myOverConnect',
}
export const payerLabel = (way: AiPayer['way']) => over[way]
export type Payer = { who: Label; state: Label; tone: Tone; ready: boolean; own: PersonalWay | null }
// Who answers and whether that works now, in two short lines. `feature` may wait where the other
// cannot: a text stays in line for the own computer.
export function payerOf(view: PersonalAi, feature: 'chat' | 'text'): Payer {
  const { way, ready, reason } = view[feature]
  if (!personal(way)) {
    // Without an own AI the balance pays, and only after a price.
    const other = ready && way !== 'wallet'
    return {
      who: other ? over[way] : 'myNone',
      state: other ? 'myReady' : 'myNow',
      ...{ tone: other ? 'good' : '', ready, own: null },
    }
  }
  const base = { who: over[way], ready, own: way }
  if (ready) {
    const off = view.ways.some((link) => link.way === way && link.reason === 'offline')
    return { ...base, state: off ? 'myWaits' : 'myReady', tone: off ? 'warn' : 'good' }
  }
  if (way === 'gemini_key' && reason === 'reconnect') return { ...base, state: 'myBadKey', tone: 'warn' }
  const [state, tone] = short[reason ?? ''] ?? ['myTrouble', 'warn']
  return { ...base, state, tone }
}
export const connectedAny = (view: PersonalAi) => view.ways.some((link) => link.connected)
