import { Hono } from 'hono'
import { z } from 'zod'
import { Fault } from '@crawlfoundry/core'
import type { PolarSimulator } from '@crawlfoundry/core/payments'

// The page of the simulated provider in the disposable demo. It takes no payment
// details and moves no money.
export const paymentDemoPath = '/api/payments/demo/'
export function paymentDemo(simulator: PolarSimulator) {
  const checkout = (raw: string) => {
    const id = z.uuid().safeParse(raw)
    const row = id.success ? simulator.checkout(id.data) : undefined
    if (!row) throw new Fault('not_found')
    return row
  }
  const euro = new Intl.NumberFormat('de', { style: 'currency', currency: 'EUR' })
  return new Hono()
    .get('/:id', (c) => {
      const row = checkout(c.req.param('id'))
      const net = Number(row.net)
      return c.html(
        '<!doctype html><html lang="de"><meta charset="utf-8"><title>Test</title><main>' +
          '<h1>Nachgestellte Bezahlseite</h1><p>Hier wird nichts bezahlt. / Nothing is paid here.</p>' +
          `<p>${euro.format(net / 100)} + 19 % = ${euro.format(Math.round(net * 1.19) / 100)}</p>` +
          `<p><a href="${row.id}/pay">Bezahlung nachstellen</a></p>` +
          `<p><a href="${row.id}/back">Zurück ohne Zahlung</a></p></main></html>`,
      )
    })
    .get('/:id/pay', (c) => {
      const row = checkout(c.req.param('id'))
      simulator.pay(row.id)
      return c.redirect(String(row.success_url), 303)
    })
    .get('/:id/back', (c) => c.redirect(String(checkout(c.req.param('id')).return_url), 303))
}
