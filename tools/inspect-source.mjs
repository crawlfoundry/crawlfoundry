import { execFileSync, spawnSync } from 'node:child_process'
import { basename, dirname, join, resolve } from 'node:path'
import { mkdir, mkdtemp, rm, realpath, lstat, readFile, writeFile } from 'node:fs/promises'

const root = resolve(import.meta.dirname, '..')
process.chdir(root)
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', windowsHide: true })
// The index still lists paths removed or renamed in the working tree. Only
// skip confirmed deletions. A file disappearing during the scan must fail it.
const deleted = new Set(git('ls-files', '--deleted', '-z').split('\0'))
const files = git('ls-files', '--cached', '--others', '--exclude-standard', '-z')
  .split('\0')
  .filter((name) => name && !deleted.has(name))
if (!files.length || !files.includes('pnpm-lock.yaml')) throw new Error('Missing source or lockfile')
const staging = join(root, '.agent-work', 'staging')
await mkdir(staging, { recursive: true })
const parent = await realpath(staging)
const target = await mkdtemp(join(parent, 'source-'))
const issues = []
try {
  for (const name of files) {
    const path = join(root, name)
    const stat = await lstat(path)
    if (
      !stat.isFile() ||
      stat.size > 5_000_000 ||
      /(^|\/)\.env(?:$|\.)|\.(pem|key|pfx|dump|backup)$|ui-preview\.html$/i.test(name)
    ) {
      issues.push(name + ' has an unexpected file type, name or size')
      continue
    }
    const data = await readFile(path)
    if (!data.includes(0)) {
      const text = data.toString('utf8').replaceAll('\r\n', '\n')
      if (/\b[A-Z]:[\\/]Users[\\/]|-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/.test(text))
        issues.push(name + ' may contain private material')
      if (!['LICENSE'].includes(basename(name)) && !name.startsWith('packages/database/migrations/')) {
        if (/[ \t]+$/m.test(text) || !text.endsWith('\n') || text.endsWith('\n\n'))
          issues.push(name + ' has invalid whitespace')
      }
    }
    const copy = join(target, name)
    await mkdir(dirname(copy), { recursive: true })
    await writeFile(copy, data, { flag: 'wx' })
  }
  const scan = spawnSync('gitleaks', ['dir', '--no-banner', '--redact', '--no-color', target], {
    stdio: 'inherit',
    windowsHide: true,
  })
  if (scan.error) issues.push('Install Gitleaks 8.30.1 on PATH')
  else if (scan.status !== 0) issues.push('Gitleaks scan failed')
  if (issues.length) {
    for (const issue of issues) console.error(issue)
    process.exitCode = 1
  } else console.log('Checked ' + files.length + ' source files including new files')
} finally {
  if (dirname(target) !== parent || (await realpath(target)) !== target)
    throw new Error('Unexpected temporary directory')
  await rm(target, { recursive: true, maxRetries: 5 })
}
