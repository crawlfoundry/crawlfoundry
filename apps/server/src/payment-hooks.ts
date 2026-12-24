import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { Fault } from '@crawlfoundry/core'
import type { PaymentService } from '@crawlfoundry/core/payments'
import { problem } from './transport.ts'

// A provider sends without browser origin or session. The signature over the
// unchanged body is the only proof, so this runs before the browser checks.
export function paymentHooks(payments: Pick<PaymentService, 'receive'>) {
  return new Hono().post(
    '/:address',
    bodyLimit({ maxSize: 262144, onError: (c) => problem(c, new Fault('too_large')) }),
    async (c) => {
      const address = z.uuid().safeParse(c.req.param('address'))
      if (!address.success) throw new Fault('not_found')
      await payments.receive(address.data, c.req.raw.headers, await c.req.text())
      return c.body(null, 204)
    },
  )
}
