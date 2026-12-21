import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { ServiceMode } from '@crawlfoundry/contracts/provider-settings'

// Check the selected task before opening any provider secret. Generic workers
// share the database binding without receiving a supplier or relay credential.
export function assertMarketMode(mode: ServiceMode, env: NodeJS.ProcessEnv, task: string) {
  const connect = mode === 'connect-local' || mode === 'connect-cloud'
  const disabled = env.CF_CONNECT_DISABLED === '1'
  const needsProfile = connect && !disabled && (task === 'app' || task === 'market')
  if (
    (env.CF_CONNECT_DISABLED && !(disabled && connect && task === 'app')) ||
    (env.CF_CONNECT_PROFILE !== undefined) !== needsProfile ||
    (mode !== 'selfhost' && (env.CF_MARKET_SUPPLIER !== undefined || task === 'redeliver')) ||
    (connect && env.CF_MARKET_MODE !== undefined) ||
    (mode === 'connect-cloud' && task === 'market') ||
    (mode === 'cloud' &&
      (env.CF_MARKET_LIBRARY !== undefined ||
        ((task === 'market' || env.CF_MARKET_MODE !== undefined) && env.CF_MARKET_MODE !== 'cloud'))) ||
    (mode === 'selfhost' && env.CF_MARKET_MODE === 'cloud')
  )
    throw new Error('Market configuration does not match installation')
}

export function secretFile(
  name: 'app' | 'auth' | 'agent' | 'worker' | 'migrate' | 'signing' | 'valkey',
) {
  return readFile(join(process.env.CF_SECRET_DIR ?? '/run/secrets', name), 'utf8').then((value) =>
    z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .parse(value.trim()),
  )
}
export async function configuration(role: 'app' | 'auth' | 'agent' | 'worker' | 'migrate') {
  const host = z
    .string()
    .regex(/^[a-z0-9.-]{1,253}$/)
    .parse(process.env.CF_DB_HOST)
  const epoch = z.uuid().parse(process.env.CF_EPOCH)
  const password = await secretFile(role)
  const serviceMode = ServiceMode.parse(process.env.CF_SERVICE_MODE ?? 'selfhost')
  return {
    url: 'postgresql://cf_' + role + ':' + password + '@' + host + ':5432/crawl',
    epoch,
    serviceMode,
  }
}
