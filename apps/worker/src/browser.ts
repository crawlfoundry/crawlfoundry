import { HttpsProfile, PublicHttpsProfile } from '@crawlfoundry/contracts/fetch'
import { previewPolicy } from './gateway/network.ts'
import { PublicHttpsNetwork, SiteCrawlNetwork } from './gateway/targets.ts'
import { bridge } from './fetch-client.ts'
import { serveBridge } from './gateway/bridge.ts'
import { gateway, httpsGateway, publicHttpsGateway, siteGateway } from './gateway/proxy.ts'

// Trust, debug and proxy settings that could redirect or expose public requests.
const unsafe = [
  'NODE_EXTRA_CA_CERTS',
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'NODE_DEBUG',
  'NODE_DEBUG_NATIVE',
  'NODE_OPTIONS',
  'NODE_USE_ENV_PROXY',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'ALL_PROXY',
].some((key) => process.env[key] !== undefined || process.env[key.toLowerCase()] !== undefined)

function source() {
  const { CF_HTTPS_PROFILE, CF_PREVIEW_ORIGIN, CF_PREVIEW_SLOT, CF_SITE_CRAWL } = process.env
  const { CF_PUBLIC_HTTPS_PROFILE, CF_PUBLIC_HTTPS_NETWORK } = process.env
  // Site crawls of every workspace website, origin per job (ADR 0008).
  if (CF_SITE_CRAWL !== undefined) {
    if (
      unsafe ||
      [CF_HTTPS_PROFILE, CF_PREVIEW_ORIGIN, CF_PREVIEW_SLOT, CF_PUBLIC_HTTPS_PROFILE].some(
        (value) => value !== undefined,
      ) ||
      CF_PUBLIC_HTTPS_NETWORK !== undefined
    )
      throw new Error('Site crawls require a dedicated browser environment')
    if (CF_SITE_CRAWL !== '1') throw new Error('Set CF_SITE_CRAWL=1 to enable site crawls')
    // The contact names the operator in the user agent. CF_CRAWL_DNS pins one resolver.
    const { CF_CRAWL_CONTACT, CF_CRAWL_DNS } = process.env
    return siteGateway(
      SiteCrawlNetwork.parse({
        contact: CF_CRAWL_CONTACT,
        ...(CF_CRAWL_DNS && { nameserver: CF_CRAWL_DNS }),
      }),
    )
  }
  if (CF_PUBLIC_HTTPS_PROFILE !== undefined || CF_PUBLIC_HTTPS_NETWORK !== undefined) {
    if (
      !CF_PUBLIC_HTTPS_PROFILE ||
      !CF_PUBLIC_HTTPS_NETWORK ||
      CF_HTTPS_PROFILE !== undefined ||
      CF_PREVIEW_ORIGIN !== undefined ||
      CF_PREVIEW_SLOT !== undefined ||
      unsafe
    )
      throw new Error('Public HTTPS requires a dedicated browser environment')
    return publicHttpsGateway(
      PublicHttpsProfile.parse(JSON.parse(CF_PUBLIC_HTTPS_PROFILE)),
      PublicHttpsNetwork.parse(JSON.parse(CF_PUBLIC_HTTPS_NETWORK)),
    )
  }
  if (CF_HTTPS_PROFILE !== undefined) {
    if (CF_PREVIEW_ORIGIN !== undefined || CF_PREVIEW_SLOT !== undefined)
      throw new Error('Choose a single isolation profile')
    return httpsGateway(HttpsProfile.parse(JSON.parse(CF_HTTPS_PROFILE)))
  }
  if (CF_PREVIEW_ORIGIN === undefined && CF_PREVIEW_SLOT === undefined) return
  const { origin, net, own } = previewPolicy('browser')
  return gateway({ origin, nameserver: net.dns, destinations: [net.site], own: [own] })
}

async function main() {
  const server = await serveBridge(bridge, source())
  const stop = () => {
    server.close()
    server.closeAllConnections()
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}
// The isolated fetch process answers its operator in one fixed sentence without a cause.
main().catch(() => {
  process.stderr.write('Fetch socket or isolation policy could not start\n')
  process.exit(1)
})
