import { receiptJson } from './providers/receipt-json.ts'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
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

export function supplierJson(raw: string) {
  const parsed = receiptJson(raw, (_, value) => value)
  if (!parsed) throw new Error('Ambiguous supplier configuration')
  return parsed
}

export async function readSupplierSecret(path: string): Promise<unknown> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > 24576 || (process.platform !== 'win32' && info.mode & 0o022))
      throw new Error('Unsafe supplier secret file')
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(await file.readFile())
    return supplierJson(raw)
  } finally {
    await file.close()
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
    if (env.CF_PROVIDER_SET !== id) throw new Error('Mismatched provider set')
    return supplierSecret(id, origin, epoch).parse(
      await readSupplierSecret(join(directory, 'market-supplier')),
    ).config
  } catch {
    throw new Error('Invalid or missing market supplier configuration')
  }
}
