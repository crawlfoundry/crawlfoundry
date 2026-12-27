import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { PaymentAccountResult } from '@crawlfoundry/contracts/payments'
import { polarSimulator } from '@crawlfoundry/core/payments'
import { paymentDemoPath } from '../apps/server/src/payment-demo.ts'
import type { Local, local } from './local.ts'

// Polar in memory for the disposable demo and the browser tests. The sample owner also
// operates the installation, sets the provider up as in Admin area → Payments and can buy.
export function samplePolar() {
  const sim = polarSimulator()
  let origin = ''
  const payments: NonNullable<NonNullable<Parameters<typeof local>[0]>['payments']> = {
    providers: sim.providers((id) => origin + paymentDemoPath + id),
    page: sim,
  }
  async function enable(site: Local) {
    origin = site.origin
    const db = new Client({ connectionString: site.urls.migrate })
    await db.connect()
    try {
      await db.query(
        'UPDATE app.installation SET operator_id=(SELECT id FROM auth."user" WHERE email=$1)',
        ['owner@demo.example'],
      )
    } finally {
      await db.end()
    }
    const root = origin + '/api/v1/'
    const send = async (path: string, headers: Record<string, string>, body?: object) => {
      const response = await fetch(root + path, {
        headers: { origin, 'content-type': 'application/json', ...headers },
        ...(body && { method: 'POST', body: JSON.stringify(body) }),
      })
      if (!response.ok) throw new Error('The sample payment provider could not be set up')
      return response
    }
    const signedIn = await send('demo', {}, { profile: 'owner' })
    const cookie = signedIn.headers
      .getSetCookie()
      .map((entry) => entry.split(';')[0])
      .join('; ')
    const { identity } = Dashboard.parse(await (await send('dashboard', { cookie })).json())
    const headers = { cookie, 'X-Crawl-Session': identity.session }
    const id = randomUUID()
    const saved = PaymentAccountResult.parse(
      await (
        await send('operator/payments/account', headers, {
          id,
          provider: 'polar',
          mode: 'test',
          version: 0,
          key: sim.key,
          product: sim.product,
        })
      ).json(),
    )
    if (saved.result !== 'ok') throw new Error('The sample payment provider could not be saved')
    const { result } = PaymentAccountResult.parse(
      await (
        await send('operator/payments/command', headers, {
          action: 'enable',
          id,
          version: saved.board.accounts[0]!.version,
        })
      ).json(),
    )
    if (result !== 'ok') throw new Error('The sample payment provider could not be set up')
  }
  return { payments, enable, sim }
}
