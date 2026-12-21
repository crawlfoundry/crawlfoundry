import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pageHtmlBytes } from '@crawlfoundry/contracts/fetch'
import { call, docker } from './commands.ts'

export async function withControlledSite(
  source: string,
  settings: { id: string; mode: 'caddy' | 'nginx' },
  check: (mode: (name: string) => void) => Promise<void>,
) {
  const base = [
    'compose',
    '--project-name',
    settings.id,
    '--env-file',
    '.env',
    '-f',
    'compose.yaml',
    '-f',
    settings.mode + '.yaml',
    '-f',
    'preview.yaml',
  ]
  const up = ['up', '-d', '--wait', '--no-deps', 'preview-dns', 'preview-site']
  const fixtures = join(source, 'fixtures')
  mkdirSync(fixtures, { mode: 0o755 })
  const mode = (test: string) => writeFileSync(join(fixtures, 'mode'), test, { mode: 0o644 })
  writeFileSync(join(fixtures, 'origin.mjs'), readFileSync('tests/release/controlled-origin.mjs'), {
    mode: 0o644,
  })
  writeFileSync(
    join(source, 'controlled.yaml'),
    `services:
  preview-dns:
    command: [/lab/origin.mjs, dns]
    volumes: ['./fixtures:/lab:ro']
  preview-site:
    command: [/lab/origin.mjs, site, '${pageHtmlBytes + 1}']
    volumes: ['./fixtures:/lab:ro']
`,
  )
  mode('redirect')
  call('docker', [...base, '-f', 'controlled.yaml', ...up], { cwd: source })
  try {
    await check(mode)
    const logs = (name: string) => docker('logs', settings.id + '-preview-' + name + '-1')
    const dns = logs('dns')
    const site = logs('site')
    assert.match(dns, /CHANGED_DNS/)
    assert.match(dns, /MAPPED_DNS/)
    assert.doesNotMatch(dns, /PROTECTED_CONNECTION/)
    assert.match(site, /ALLOWED_REDIRECT/)
    assert.doesNotMatch(site, /BAD_REQUEST/)
  } finally {
    call('docker', [...base, ...up], { cwd: source })
  }
}
