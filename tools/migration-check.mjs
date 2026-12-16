import { cp, mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises'
import { dirname, join, resolve, relative } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'

const db = resolve(import.meta.dirname, '../packages/database')
const kit = createRequire(join(db, 'package.json')).resolve('drizzle-kit')
const location = resolve(db, '../../.agent-work/staging/schema')
await mkdir(location, { recursive: true })
const parent = await realpath(location)
const temp = await mkdtemp(join(parent, 'check-'))
try {
  await cp(join(db, 'migrations'), temp, { recursive: true })
  const before = await readdir(temp)
  execFileSync(
    process.execPath,
    [
      join(dirname(kit), 'bin.cjs'),
      'generate',
      '--dialect=postgresql',
      '--schema=./src/schema.ts',
      '--out=' + relative(db, temp).replaceAll('\\', '/'),
      '--name=unexpected',
    ],
    { cwd: db, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'], timeout: 30000 },
  )
  const drift = (await readdir(temp)).filter((name) => !before.includes(name))
  if (drift.length) throw new Error('Uncommitted schema drift: ' + drift.join(', '))
  console.log('Drizzle schema matches the versioned snapshot')
} finally {
  if (
    (await realpath(temp)) !== temp ||
    dirname(temp) !== parent ||
    !temp.startsWith(join(parent, 'check-'))
  )
    throw new Error('Unexpected generation directory')
  await rm(temp, { recursive: true, maxRetries: 4 })
}
