import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { cloudCard, cloudSupplier, rateScope } from '@crawlfoundry/core/cloud-metrics'
import { readSupplierSecret } from '@crawlfoundry/core/market-supplier-secret'
import { assertMarketMode } from '@crawlfoundry/database/runtime'

// This check runs only on the operator host. No provider, database or wallet
// connection is opened. Publish only the identifiers needed for evidence.
export async function cloudPreflight(directory: string, env: NodeJS.ProcessEnv) {
  try {
    if (
      env.CF_SERVICE_MODE !== 'cloud' ||
      env.CF_MARKET_MODE !== 'cloud' ||
      env.CF_PROVIDER_SET !== undefined ||
      Object.keys(env).some((name) => name.startsWith('CF_CONNECT_'))
    )
      throw new Error()
    for (const task of ['app', 'market']) assertMarketMode('cloud', env, task)
    const origin = z.string().parse(env.CF_ORIGIN)
    const epoch = z.uuid().parse(env.CF_EPOCH)
    const dir = await lstat(directory)
    if (!dir.isDirectory() || (process.platform !== 'win32' && (dir.mode & 0o077) !== 0))
      throw new Error()
    const files = ['cloud-card', 'cloud-supplier']
    if (!isDeepStrictEqual((await readdir(directory)).sort(), files)) throw new Error()
    for (const name of files) {
      const file = await lstat(join(directory, name))
      if (
        !file.isFile() ||
        file.nlink !== 1 ||
        (process.platform !== 'win32' && (file.mode & 0o077) !== 0)
      )
        throw new Error()
    }
    const card = await readSupplierSecret(join(directory, 'cloud-card'))
    const supplier = await readSupplierSecret(join(directory, 'cloud-supplier'))
    const rates = cloudCard(card, origin, epoch)
    cloudSupplier(supplier, origin, epoch)
    // Equal prices alone would miss a changed Connect fingerprint.
    if (!isDeepStrictEqual(card, z.object({ card: z.unknown() }).parse(supplier).card)) throw new Error()
    return {
      accountId: rates.accountId,
      priceVersion: rates.priceVersion,
      accountHash: rateScope(rates),
      validUntil: rates.validUntil,
    }
  } catch {
    throw new Error('Review the isolated Cloud profile, permissions and installation identity')
  }
}
