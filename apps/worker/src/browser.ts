import { HttpsProfile, PublicHttpsProfile } from '@crawlfoundry/contracts/fetch'
import { previewPolicy } from './gateway/network.ts'
import { PublicHttpsNetwork } from './gateway/targets.ts'
import { bridge } from './fetch-client.ts'
import { serveBridge } from './gateway/bridge.ts'
import { gateway, httpsGateway, publicHttpsGateway } from './gateway/proxy.ts'

function source() {
  const { CF_HTTPS_PROFILE, CF_PREVIEW_ORIGIN, CF_PREVIEW_SLOT } = process.env
  const { CF_PUBLIC_HTTPS_PROFILE, CF_PUBLIC_HTTPS_NETWORK } = process.env
  if (CF_PUBLIC_HTTPS_PROFILE !== undefined || CF_PUBLIC_HTTPS_NETWORK !== undefined) {
    if (
      !CF_PUBLIC_HTTPS_PROFILE ||
      !CF_PUBLIC_HTTPS_NETWORK ||
      CF_HTTPS_PROFILE !== undefined ||
      CF_PREVIEW_ORIGIN !== undefined ||
      CF_PREVIEW_SLOT !== undefined ||
      [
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
main().catch(() => {
  console.error('Fetch socket or isolation policy could not start')
  process.exit(1)
})
