import { analysisCard, analysisWords } from '../display/analysis.ts'
import { isPlan, planCard, planExtra, planReceipt, planWords } from '../display/plan.ts'
import { plainName } from '../display/names.ts'
import { notice } from '../display/parts.ts'
import { isPreview, isPurchase, purchaseCard, purchaseWords } from '../display/purchase.ts'
import { display, type Answer, type Paint } from '../display/spec.ts'
import { itemLabel, itemLabels, kindLabel, kindLabels } from '../sold-names.ts'

// Whether this display can show an answer. Every tool that names a price has to fit.
export const understands = (data: object) => isPlan(data) || isPreview(data) || isPurchase(data)

// What a purchase costs, what is already there and what became of it.
export default display({
  shows: ['previews', 'purchases_confirm', 'approvals_request'],
  calls: ['purchases_confirm'],
  words: { ...purchaseWords, ...planWords, ...analysisWords },
  catalog: [...itemLabels, ...kindLabels],
  show(first, view) {
    const { t } = view
    const options = {
      named(item: string) {
        const label = itemLabel(item)
        return label ? t(label) : plainName(item)
      },
      sold(kind: string) {
        const label = kindLabel(kind)
        return label && t(label)
      },
      receipt: (purchase: Parameters<typeof planReceipt>[1]) => planReceipt(view, purchase),
      // Naming a price is free, so the display may ask the same tool again.
      ...(view.can(view.tool) && { renew }),
    }
    function paintOf(answer: Answer): Paint {
      const { data } = answer
      if (isPlan(data)) {
        const { purchase } = data
        if (!purchase || purchase.state === 'nothing_to_buy')
          return () => planCard(view, { ...answer, data })
        return purchaseCard(
          view,
          { ...answer, data: purchase },
          { ...options, extra: planExtra(view, data) },
        )
      }
      if (isPreview(data) || isPurchase(data))
        return (
          (isPreview(data) && analysisCard(view, { ...answer, data })) ||
          purchaseCard(view, { ...answer, data }, options)
        )
      return () => notice(t('noAnswer'))
    }
    let paint = paintOf(first)
    async function renew() {
      const reply = await view.call<Answer['data']>(view.tool, view.input)
      if (!reply.answer) return
      paint = paintOf(reply.answer)
      view.draw()
    }
    return () => paint()
  },
})
