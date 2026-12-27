import { mailKey } from '../mail.ts'
import { providerHttp, ProviderResponse, type Transport } from '../providers/provider-http.ts'
import { paymentKey, sealSecret } from './account.ts'
import { hosts, polar, polarLists } from './polar.ts'

// Each list the later work reads, with the right Polar asks for. Rights to write
// cannot be tried without changing something at Polar.
const reads = ['products', ...polarLists] as const
export const polarWriteRights = ['checkouts:write', 'refunds:write'] as const

// Takes over an organization token and the secret of its webhook. Only reading
// requests go to Polar. Nothing is created or changed there.
export async function importPolar(
  target: { migrate: string; epoch: string; connectionKey: Buffer },
  values: { key: string; hookSecret: string | null; mode: 'test' | 'live'; replace: boolean },
  send: Transport = providerHttp(undefined, 15000),
) {
  const { key, hookSecret, mode, replace } = values
  const account = {
    id: '',
    provider: 'polar',
    mode,
    product: null,
    seller: 'polar',
    secret: key,
  } as const
  const reference = await polar(send).identify(account)
  const missing: string[] = []
  for (const list of reads)
    try {
      await send({
        url: `${hosts[mode]}/v1/${list}/?limit=1`,
        headers: { authorization: 'Bearer ' + key },
      })
    } catch (error) {
      if (!(error instanceof ProviderResponse) || ![401, 403].includes(error.status)) throw error
      missing.push(list + ':read')
    }
  const bound = { provider: 'polar', mode, reference } as const
  const sealing = paymentKey(mailKey(target.connectionKey))
  const { importPaymentAccount } = await import('@crawlfoundry/database/operator')
  const result = await importPaymentAccount(
    target.migrate,
    target.epoch,
    {
      ...bound,
      sealed: sealSecret(sealing, bound, 'key', key),
      hint: key.slice(-4),
      hookSealed: hookSecret && sealSecret(sealing, bound, 'hook', hookSecret),
    },
    replace && missing.length === 0,
    async (product) => (await polar(send).probe({ ...account, reference, product })) === 'ok',
  )
  return { result, missing }
}
