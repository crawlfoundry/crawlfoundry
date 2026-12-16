import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { MarketSupplier } from './providers/market-supplier.ts'
import { nativeConfig } from './providers/dataforseo-config.ts'

const directSupplier = nativeConfig.transform((config) => MarketSupplier.parse(config))
const mounted = MarketSupplier.refine((config) => !config.simulated)
export const productionSupplier = z.union([
  directSupplier,
  mounted.refine((config) => !config.dataforseo),
])

export function supplierSecret(id: string, origin: string, epoch: string) {
  return z.strictObject({
    id: z.literal(z.uuid().parse(id)),
    origin: z.literal(z.string().min(1).parse(origin)),
    epoch: z.literal(z.uuid().parse(epoch)),
    config: mounted,
  })
}

async function secret(path: string, local = false): Promise<unknown> {
  // O_NOFOLLOW is unavailable on Windows. Do not follow a link placed in
  // the developer profile or read a file swapped in between the checks.
  const source = local ? await lstat(path) : undefined
  if (source && !source.isFile()) throw new Error()
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (
      !info.isFile() ||
      (source && (info.dev !== source.dev || info.ino !== source.ino)) ||
      info.size > (local ? 16384 : 24576) ||
      (process.platform !== 'win32' && info.mode & (local ? 0o077 : 0o022))
    )
      throw new Error()
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.readFile()))
  } finally {
    await file.close()
  }
}

export async function readLocalSupplier(directory: string): Promise<MarketSupplier | undefined> {
  try {
    const config = directSupplier.parse(await secret(join(directory, 'dataforseo.json'), true))
    if (config.dailyBudgetCents > 500) throw new Error()
    return config
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    return Promise.reject(new Error('Invalid local market supplier configuration'))
  }
}

export async function mountedSupplier(
  env: NodeJS.ProcessEnv,
  origin: string,
  epoch: string,
  directory = '/run/secrets',
) {
  try {
    const id = z.uuid().parse(env.CF_MARKET_SUPPLIER)
    if (env.CF_PROVIDER_SET !== id) throw new Error()
    return supplierSecret(id, origin, epoch).parse(await secret(join(directory, 'market-supplier')))
      .config
  } catch {
    throw new Error('Invalid or missing market supplier configuration')
  }
}
