import { keyFile, type PingIssue } from '@crawlfoundry/contracts/index-ping'
import { asJson, ProviderResponse, type Transport } from './provider-http.ts'

// The shared entry of the taking part search engines. One of them passes a report to the others.
// https://www.indexnow.org/documentation
const address = 'https://api.indexnow.org/indexnow'

// null: taken. That is no promise of a visit.
export async function reportAddresses(
  send: Transport,
  { host, key, paths }: { host: string; key: string; paths: string[] },
): Promise<PingIssue | null> {
  const { body } = asJson({
    host,
    key,
    keyLocation: keyFile(host, key),
    urlList: paths.map((path) => `https://${host}${path}`),
  })
  try {
    await send({ url: address, body, headers: { 'content-type': 'application/json; charset=utf-8' } })
    return null
  } catch (error) {
    // Without a status the connection itself failed, which includes the name service.
    const status = error instanceof ProviderResponse ? error.status : undefined
    if (status === 403 || status === 422) return 'refused'
    if (status === 429) return 'busy'
    return status !== undefined && status < 500 ? 'invalid' : 'unavailable'
  }
}

// The file with the key, read the way a search engine reads it.
export async function readKeyFile(
  send: Transport,
  host: string,
  key: string,
): Promise<'right' | 'missing' | 'different' | 'unreachable'> {
  try {
    const text = await send({ url: keyFile(host, key), headers: { accept: 'text/plain' } })
    return text.replace(/^\uFEFF/, '').trim() === key ? 'right' : 'different'
  } catch (error) {
    // A redirect counts as missing: the key has to stand under the reported host itself.
    return error instanceof ProviderResponse && error.status < 500 ? 'missing' : 'unreachable'
  }
}
