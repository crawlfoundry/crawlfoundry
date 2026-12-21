import { createHash } from 'node:crypto'
import { mkdir, readFile, copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { compactFile, compactLevel, planDigest } from '../packages/database/src/compact.ts'
import { verifyMigrations } from './release-package.ts'

const checkout = join(import.meta.dirname, '../packages/database/migrations')
const read = async (name: string) =>
  (await readFile(join(checkout, name), 'utf8')).replaceAll('\r\n', '\n')

// The release manifest, operator and actual Docker context share one list.
export async function databasePackage(schema: string[]) {
  const migrations = await Promise.all(
    schema.map(async (name) => ({
      name,
      digest: createHash('sha256')
        .update(await read(name))
        .digest('hex'),
    })),
  )
  const define = { CF_MIGRATION_DIGEST: JSON.stringify(planDigest(migrations)) }
  async function copy(dir: string) {
    const target = join(dir, 'migrations')
    await mkdir(target)
    for (const name of schema) await copyFile(join(checkout, name), join(target, name))
    if (schema.length >= compactLevel) {
      await mkdir(join(target, 'compact'))
      await copyFile(join(checkout, compactFile), join(target, compactFile))
    }
    verifyMigrations(migrations, schema, checkout, target)
  }
  return { migrations, define, copy }
}
