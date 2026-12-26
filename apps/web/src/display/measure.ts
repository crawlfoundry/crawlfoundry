import type { Purchase, PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { h, type Child } from './dom.ts'
import { actionRow, button, card, notice, refused, skeleton, type CardOptions } from './parts.ts'
import { purchaseCard, purchaseWords } from './purchase.ts'
import type { Paint, Reply, View } from './spec.ts'
import type { Words } from './words.ts'

export const measureWords = {
  ...purchaseWords,
  measureAgain: ['Neu messen', 'Measure again'],
  measureShow: ['Neue Werte zeigen', 'Show the new figures'],
  measureClose: ['Schließen', 'Close'],
} as const satisfies Words

type Options = {
  // Whether there is something to measure and the connection may ask for its price.
  offered: boolean
  // Asks the tool that names a price and buys nothing. A text says why there is no price.
  price: () => Promise<Reply<PurchasePreview> | string>
  // The name of what is sold.
  named: (item: string) => string
  // Shows the figures again once new ones are there.
  show: () => unknown
}
// Measures again what a display shows. A press asks for the price only. The price covers the
// figures it is about, and they keep their room below it. So nothing on the page moves.
export function measurer(
  view: View<keyof typeof measureWords>,
  { offered, price, named, show }: Options,
) {
  const { t, draw } = view
  let open = false
  let paint: Paint | undefined
  let asked: symbol | undefined
  let ordered = false
  let done = false
  let tallest = 0

  async function ask() {
    open = true
    // An order on its way is shown again. Another price would only say that it is running.
    if (ordered) {
      draw()
      return
    }
    const turn = Symbol('price')
    asked = turn
    done = false
    paint = () => skeleton(t('loading'))
    draw()
    const reply = await price()
    if (asked !== turn) return
    if (typeof reply === 'string') paint = () => notice(reply)
    else if (reply.refusal) {
      const { refusal } = reply
      paint = () => refused(view, refusal)
    } else
      paint = purchaseCard(view, reply.answer, {
        named,
        renew: ask,
        became(state: Purchase['state']) {
          ordered = state === 'accepted' || state === 'waiting_approval'
        },
        done() {
          done = true
          draw()
        },
      })
    draw()
  }
  function close() {
    open = false
    asked = undefined
    tallest = 0
    draw()
    document.querySelector<HTMLElement>('[data-key=measure]')?.focus({ preventScroll: true })
  }
  function covered(figures: Child[]) {
    const offer = h(
      'section',
      { class: 'offer', 'aria-label': t('measureAgain') },
      paint?.(),
      done && button(t('measureShow'), show, { kind: 'primary', key: 'measure-show' }),
      button('×', close, { kind: 'link', key: 'measure-close', label: t('measureClose') }),
    )
    // A receipt is shorter than its price. The room stays until the offer is closed.
    requestAnimationFrame(() => {
      tallest = Math.max(tallest, offer.offsetHeight)
    })
    return h(
      'div',
      { class: 'stage', style: { 'min-height': `${tallest}px` } },
      h('div', { class: 'behind', inert: true }, figures),
      offer,
    )
  }
  // The card of the display. top stays beside the button, such as the choice of a period.
  return (options: CardOptions, top: Child, ...figures: Child[]) => {
    if (!offered) return card(view, options, top, figures)
    const row = h(
      'div',
      { class: 'top-row' },
      top,
      button(t('measureAgain'), open ? close : ask, { key: 'measure', pressed: open }),
    )
    if (!open) return card(view, options, row, figures)
    const { actions, ...rest } = options
    return card(view, rest, row, covered([figures, actionRow(actions)]))
  }
}
