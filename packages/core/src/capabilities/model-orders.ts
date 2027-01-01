import { profileSample } from '@crawlfoundry/contracts/agent/local-profiles'
import { AnswerOffer } from '@crawlfoundry/contracts/evaluations'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { businessDetails, company } from '@crawlfoundry/database'
import { Fault } from '../access.ts'
import { moduleQuery } from '../modules.ts'
import { Brief, Reply } from '../purchases/model-orders.ts'
import { previewed } from './purchases.ts'
import { capability } from './registry.ts'

const example = { reviewId: profileSample.review }
export const answer = capability({
  id: 'local.answer',
  right: 'read',
  title: { de: 'Antwortentwurf lesen', en: 'Read a reply draft' },
  text: {
    de: 'Zeigt dir den letzten Entwurf zur Rezension und ob gerade einer entsteht.',
    en: 'Read the latest review reply draft and whether one is in progress.',
  },
  input: Reply,
  output: AnswerOffer.pick({ text: true, open: true }),
  untrusted: ['text'],
  rest: { method: 'GET', path: '/local/reviews/{reviewId}/answer' },
  example,
  async run({ db, actor, site }, { reviewId }) {
    return {
      data: await moduleQuery(
        'keywords',
        db,
        actor,
        site.id,
        AnswerOffer.pick({ text: true, open: true }),
        async (tx, s) => {
          const review = await businessDetails.review(tx, s, reviewId)
          if (!review) throw new Fault('not_found')
          const { open } = await company.answerOrder(tx, s, reviewId, null)
          return { open, text: review.suggestion }
        },
      ),
    }
  },
})
export const reply = capability({
  id: 'local.answer_preview',
  right: 'buy',
  title: { de: 'Antwort auf eine Rezension vorbereiten', en: 'Preview a review reply' },
  text: {
    de: 'Zeigt den Höchstpreis. Mit Mandat kannst du den Entwurf bestellen. Er bleibt unveröffentlicht.',
    en: 'Preview the maximum. Confirmation requires a mandate and never publishes the reply.',
  },
  input: Reply,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/local/reviews/{reviewId}/answer/preview' },
  example,
  run: (call, input) => previewed(call, 'local.answer', input),
})
export const companyText = capability({
  id: 'knowledge.brief_preview',
  right: 'buy',
  title: { de: 'Firmentext vorbereiten', en: 'Preview a company draft' },
  text: {
    de: 'Zeigt den Höchstpreis. Mit Mandat kannst du den Entwurf bestellen. Du findest ihn im Wissen zur Website.',
    en: 'Preview the maximum. Confirm with a mandate to save an unreviewed note in website knowledge.',
  },
  input: Brief,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/knowledge/brief/preview' },
  example: { language: 'de', source: { kind: 'stored' } },
  run: (call, input) => previewed(call, 'knowledge.brief', input),
})
