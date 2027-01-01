import type { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { button, card, notice } from './parts.ts'
import type { Answer, Paint, View } from './spec.ts'
import type { Words } from './words.ts'

// Why there is no price for reading the website, and what helps.
export const analysisWords = {
  waTitle: ['Noch nicht möglich', 'Not possible yet'],
  waAudit: ['Website prüfen', 'Audit the website'],
  waSetup: [
    'Es fehlt der Zugang zu einem KI-Modell. Der Betreiber dieser Installation kann ihn einrichten.',
    'There is no access to an AI model. The operator of this installation can set it up.',
  ],
  waNoAudit: [
    'Die Website wurde noch nicht geprüft. Erst danach steht fest, welche Seiten es gibt.',
    'The website has not been audited yet. Only then is it clear which pages there are.',
  ],
  waNoPages: [
    'Die letzte Prüfung hat hier keine Seite gefunden, die etwas über das Unternehmen sagt. Prüf die Website noch einmal oder nimm andere Seiten.',
    'The last audit found no page here that says anything about the company. Audit the website again or choose other pages.',
  ],
  waUnreachable: [
    'Die Seiten lassen sich gerade nicht abrufen. Die Website muss über https erreichbar sein.',
    'The pages cannot be read right now. The website has to be reachable by https.',
  ],
  waDay: [
    'Die Analyse kann mehr kosten, als heute noch erlaubt ist. Wähle weniger Seiten oder versuch es später.',
    'The analysis could exceed the remaining daily limit. Select fewer pages or try again later.',
  ],
  waLimit: [
    'Eine Ausgabengrenze ist erreicht. Wer diese Website verwaltet, kann sie ändern.',
    'A spending limit is reached. Whoever manages this website can change it.',
  ],
  waAccount: [
    'Der KI-Anbieter nimmt gerade keinen Auftrag an. Versuch es später noch einmal.',
    'The AI provider takes no order right now. Try again later.',
  ],
  waClosed: [
    'Über Connect gibt es keine Auswertung. Dafür braucht diese Installation einen eigenen Zugang zu einem KI-Modell.',
    'There is no analysis through Connect. This installation needs its own access to an AI model for it.',
  ],
  waRunning: [
    'Eine Auswertung läuft schon. Ihr Ergebnis erscheint im Bereich Wissen.',
    'An analysis is already running. Its result appears in the knowledge area.',
  ],
} as const satisfies Words
type Word = keyof typeof analysisWords
const reasons: Partial<Record<NonNullable<PurchasePreview['analysis']>['status'], Word>> = {
  setup: 'waSetup',
  no_audit: 'waNoAudit',
  no_pages: 'waNoPages',
  unreachable: 'waUnreachable',
  ai_day: 'waDay',
  limit: 'waLimit',
  account: 'waAccount',
  closed: 'waClosed',
  running: 'waRunning',
}
// Undefined while there is a price to show.
export function analysisCard(
  view: View<Word>,
  { data, site }: Answer<PurchasePreview>,
): Paint | undefined {
  const reason = data.state === 'nothing_to_buy' && data.analysis && reasons[data.analysis.status]
  if (!reason) return
  const { t, open } = view
  const { link } = data
  const next =
    open &&
    link &&
    button(
      t('waAudit'),
      () => {
        open(link)
      },
      { kind: 'primary' },
    )
  return () =>
    card(
      view,
      { title: t('waTitle'), about: site?.domain, actions: next ? [next] : [] },
      notice(t(reason), 'warn'),
    )
}
