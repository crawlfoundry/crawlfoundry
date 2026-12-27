import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { connectionKey } from '@crawlfoundry/core'
import { importPolar, polarWriteRights } from '@crawlfoundry/core/payments'
import type { Transport } from '@crawlfoundry/core/providers'
import { developerTarget, ImportError, productionTarget, type Target } from './provider-import.ts'

// Takes POLAR_ACCESS_TOKEN and POLAR_WEBHOOK_SECRET from KEY=VALUE lines on stdin and
// stores them sealed, as Admin area → Payments does. It never switches an account on.
// The output names rights and results, never a value. See docs/public/payments.md.
const form = {
  POLAR_ACCESS_TOKEN: /^polar_oat_[A-Za-z0-9_-]{16,200}$/,
  POLAR_WEBHOOK_SECRET: /^[\x21-\x7e]{8,200}$/,
}
type Name = keyof typeof form
export function readPolar(text: string) {
  const found: Partial<Record<Name, string>> = {}
  for (const raw of text.split(/\r?\n/u)) {
    const match = /^(?:export\s+)?([A-Z_]+)\s*=\s*(.*)$/u.exec(raw.trim())
    const name = match?.[1] as Name | undefined
    if (!name || !Object.hasOwn(form, name)) continue
    const value = match![2]!.trim().replace(/^(['"])(.*)\1$/u, '$2')
    if (!value) continue
    if (!form[name].test(value)) throw new ImportError(name + ' has the wrong form.')
    found[name] = value
  }
  return found
}
export async function runPaymentImport(
  text: string,
  args: string[],
  target: () => Promise<Target>,
  send?: Transport,
) {
  const { values: options } = parseArgs({
    args,
    strict: true,
    options: {
      sandbox: { type: 'boolean', default: false },
      replace: { type: 'boolean', default: false },
      production: { type: 'boolean', default: false },
    },
  })
  const found = readPolar(text)
  if (!found.POLAR_ACCESS_TOKEN) throw new ImportError('POLAR_ACCESS_TOKEN is missing in the input.')
  const where = await target().catch(() => {
    throw new ImportError('Start the installation first, its secrets are not readable.')
  })
  const { result, missing } = await importPolar(
    { ...where, connectionKey: connectionKey(where.signing, where.epoch) },
    {
      key: found.POLAR_ACCESS_TOKEN,
      hookSecret: found.POLAR_WEBHOOK_SECRET ?? null,
      mode: options.sandbox ? 'test' : 'live',
      replace: options.replace,
    },
    send,
  ).catch(() => {
    throw new ImportError(
      'Not stored. Polar did not accept the token, or the database schema is older than this version.',
    )
  })
  const stored = {
    ok: 'stored, switched off',
    active: 'stored, still switched on',
    failed: 'not stored, check the selected product',
    exists: options.replace
      ? 'not replaced, the new token lacks rights'
      : 'already set, kept (use --replace)',
    other_account: 'not stored, another Polar organization is set up',
  }[result]
  return {
    lines: [
      'Polar: ' + stored,
      missing.length ? 'Missing rights: ' + missing.join(', ') : 'Rights to read: complete',
      'Cannot be tried without a change at Polar: ' + polarWriteRights.join(', '),
    ],
    failed: result === 'failed' || result === 'other_account' || missing.length > 0,
  }
}

async function main() {
  const args = process.argv.slice(2)
  let text = ''
  process.stdin.setEncoding('utf8')
  for await (const part of process.stdin) {
    text += String(part)
    if (text.length > 65536) throw new ImportError('The input is too long.')
  }
  const { lines, failed } = await runPaymentImport(
    text,
    args,
    args.includes('--production') ? productionTarget : developerTarget,
  )
  for (const line of lines) console.log(line)
  if (failed) process.exitCode = 1
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  // Only a fixed message is printed. An error object could carry a value.
  main().catch((error: unknown) => {
    console.error(error instanceof ImportError ? error.message : 'The import failed. Check the options.')
    process.exitCode = 1
  })
