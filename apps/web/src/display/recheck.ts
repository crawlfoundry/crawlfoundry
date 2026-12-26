import { h, type Child } from './dom.ts'
import { button, notice, refused } from './parts.ts'
import type { Input, View } from './spec.ts'
import type { Words } from './words.ts'

export const recheckWords = {
  recheckRuns: [
    'Die Prüfung läuft. Daraus wird ein eigenes, kleines Audit.',
    'The check is running. It becomes a small audit of its own.',
  ],
  recheckLook: ['Stand abrufen', 'Get the state'],
  recheckAt: [
    '{checked, number} von {limit, number} Seiten geprüft.',
    '{checked, number} of {limit, number} pages checked.',
  ],
  recheckDone: ['Die Prüfung ist fertig.', 'The check is finished.'],
  recheckShow: ['Ergebnis zeigen', 'Show the result'],
  recheckEnded: ['Die Prüfung wurde nicht fertig.', 'The check did not finish.'],
  recheckBusy: [
    'Es läuft schon ein Audit. Danach geht es weiter.',
    'An audit is already running. Continue after it.',
  ],
  recheckPrice: [
    'Diese Prüfung kostet hier etwas, gestartet ist nichts. Frag im Gespräch nach dem Preis.',
    'This check costs something here, and nothing has started. Ask for the price in the chat.',
  ],
} as const satisfies Words
// The tools behind the button. A display that offers it names both in calls.
export const recheckTools = ['audit_start', 'audit_overview'] as const
type Progress = {
  state: string
  auditId: string | null
  pageLimit: number | null
  checked: number | null
}

// Checks pages again with the own crawler, which costs nothing. show gets the finished audit.
export function rechecker<K extends string>(
  view: View<K | keyof typeof recheckWords>,
  show: (auditId: string) => unknown,
) {
  const { t, can, call, draw } = view
  const [start, look] = recheckTools
  let state: Child
  let busy = false
  async function ask(work: () => Promise<Child>) {
    if (busy) return
    busy = true
    draw()
    state = await work()
    busy = false
    draw()
  }
  const running = (runId: string, text: string): Child => [
    notice(text),
    can(look) && button(t('recheckLook'), () => ask(() => progress(runId)), { key: 'recheck-look' }),
  ]
  async function progress(runId: string): Promise<Child> {
    const reply = await call<Progress>(look, { view: 'progress', runId })
    if (reply.refusal) return refused(view, reply.refusal)
    const { auditId, state: at, checked, pageLimit } = reply.answer.data
    if (auditId && at === 'completed')
      return [
        notice(t('recheckDone'), 'good'),
        button(t('recheckShow'), () => show(auditId), { kind: 'primary', key: 'recheck-show' }),
      ]
    if (['cancelled', 'blocked', 'unresolved', 'failed'].includes(at))
      return notice(t('recheckEnded'), 'bad')
    return running(
      runId,
      pageLimit ? t('recheckAt', { checked: checked ?? 0, limit: pageLimit }) : t('recheckRuns'),
    )
  }
  return {
    offer: (label: string, pages: Input): Child =>
      can(start) &&
      !state &&
      button(
        label,
        () =>
          ask(async () => {
            const reply = await call<{ runId: string }>(start, { action: 'recheck', ...pages })
            if (reply.answer) return running(reply.answer.data.runId, t('recheckRuns'))
            const { refusal } = reply
            if (refusal.code !== 'conflict') return refused(view, refusal)
            return notice(t(refusal.reason === 'needs_purchase' ? 'recheckPrice' : 'recheckBusy'))
          }),
        { key: 'recheck', disabled: busy },
      ),
    // What became of it, for a place of its own.
    state: (): Child => state && h('div', { class: 'panel' }, state),
  }
}
