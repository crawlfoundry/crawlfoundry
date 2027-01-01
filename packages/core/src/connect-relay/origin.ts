import { randomUUID } from 'node:crypto'
import { BlockList, isIP } from 'node:net'
import type { z } from 'zod'
import {
  LinkTemplate,
  OriginProof,
  originPath,
  type OriginOffer,
} from '@crawlfoundry/contracts/connect-link'
import { outboundPolicy } from '@crawlfoundry/contracts/network'
import type { connectLinks, connectMail } from '@crawlfoundry/database'
import { providerHttp, type Transport } from '../providers/provider-http.ts'
import { contexts, verified } from './signature.ts'

const { AllowedOrigin } = outboundPolicy({ BlockList, isIP })

export function publicOrigin(origin: string) {
  return origin.startsWith('https://') && AllowedOrigin.safeParse(origin).success
}

export async function proveOrigin(
  caller: connectLinks.Caller,
  origin: string,
  publicKey: string,
  send: Transport = providerHttp(undefined, 4000, true, undefined, 1024),
) {
  if (!publicOrigin(origin)) return false
  const nonce = randomUUID()
  try {
    // One fresh DNS lookup per proof. The provider client pins the public IP and rejects redirects.
    const raw = await send({
      method: 'GET',
      url: new URL(originPath, origin).href,
      headers: { 'x-crawl-challenge': nonce },
    })
    const { signature } = OriginProof.parse(JSON.parse(raw))
    return verified(publicKey, contexts.origin, { ...caller, origin, nonce }, signature)
  } catch {
    return false
  }
}

export async function checkOrigin(
  data: ReturnType<typeof connectMail.relay>,
  store: connectLinks.RelayStore,
  caller: connectLinks.Caller,
  origin: string,
  send?: Transport,
): Promise<z.infer<typeof OriginOffer>> {
  const off = { verified: false, templates: [] }
  if ((await store.seen(caller, false)) !== 'active') return off
  const start = await data.probe(caller, origin)
  if (!start) return off
  const offer = { templates: LinkTemplate.options, verified: start.valid }
  if (!start.at) return offer
  const publicKey = await store.signer(caller)
  const verified = !!publicKey && (await proveOrigin(caller, origin, publicKey, send))
  return { ...offer, verified: await data.verify(caller, origin, start.at, verified) }
}
