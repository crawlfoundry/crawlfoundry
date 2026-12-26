import { ProviderResponse, type ProviderRequest, type Transport } from '@crawlfoundry/core/providers'
import { ProviderError } from '@crawlfoundry/core'

// A website with its key file and the search engines behind IndexNow, in memory.
// https://www.indexnow.org/documentation
export function indexNowWorld() {
  // What stands under an address of the website. A number is the status of a refusal.
  const files = new Map<string, string | number>()
  const reports: { host: string; key: string; keyLocation: string; urlList: string[] }[] = []
  const calls: ProviderRequest[] = []
  let status = 200
  const answer = (request: ProviderRequest) => {
    calls.push(request)
    if (request.url === 'https://api.indexnow.org/indexnow') {
      if (status === 0) throw new ProviderError('unavailable')
      if (status >= 300) throw new ProviderResponse(status)
      reports.push(JSON.parse(request.body ?? '') as (typeof reports)[number])
      return ''
    }
    const found = files.get(request.url) ?? 404
    if (found === 0) throw new ProviderError('unavailable')
    if (typeof found === 'number') throw new ProviderResponse(found)
    return found
  }
  const send: Transport = (request) => Promise.resolve(request).then(answer)
  return {
    ...{ send, files, reports, calls },
    // 0: the connection breaks off.
    respond: (next: number) => {
      status = next
    },
  }
}
