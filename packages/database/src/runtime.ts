import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

export function secretFile(name: 'app' | 'auth' | 'worker' | 'migrate' | 'signing' | 'valkey') {
  return readFile(join(process.env.CF_SECRET_DIR ?? '/run/secrets', name), 'utf8').then((value) =>
    z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .parse(value.trim()),
  )
}
export async function configuration(role: 'app' | 'auth' | 'worker' | 'migrate') {
  const host = z
    .string()
    .regex(/^[a-z0-9.-]{1,253}$/)
    .parse(process.env.CF_DB_HOST)
  const epoch = z.uuid().parse(process.env.CF_EPOCH)
  const password = await secretFile(role)
  return { url: 'postgresql://cf_' + role + ':' + password + '@' + host + ':5432/crawl', epoch }
}
