import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { compactDecrypt, exportSPKI, generateKeyPair } from 'jose'
import { z } from 'zod'
import { CreditPrice, RankingAccess } from '@crawlfoundry/contracts/supplier-contract'
import { checkedCloudTerms } from '@crawlfoundry/core/cloud-metrics'
import { relayConfig } from '@crawlfoundry/core/connect-relay'
import { localFile } from './files.ts'
import { readPrivateJson } from './providers.ts'

const scope = z.strictObject({
  channel: z.enum(['cloud', 'connect', 'shared']),
  supplier: z.enum(['dataforseo', 'seranking']),
  directory: z.string().min(1),
})
const pair = z.strictObject({
  login: z
    .string()
    .min(1)
    .max(320)
    .regex(/^[!-9;-~]+$/),
  password: z
    .string()
    .min(1)
    .max(1024)
    .regex(/^[!-~]+$/),
})

function privateDirectory(dir: string) {
  const info = lstatSync(dir)
  if (
    !info.isDirectory() ||
    realpathSync(dir) !== dir ||
    process.platform === 'win32' ||
    info.uid !== process.getuid?.() ||
    info.mode & 0o077
  )
    throw Error()
  return info
}

// The shared account is entered once. Keep both services' existing configuration and
// independent grants. A pairing-only relay must never become a purchasing relay here.
export function prepareProfiles(raw: unknown) {
  try {
    const dir = resolve(scope.pick({ directory: true }).parse(raw).directory)
    privateDirectory(dir)
    const read = (file: string) => readPrivateJson(join(dir, file), 24576, 0o077)
    const account = pair.parse(read('dataforseo'))
    const card = read('cloud-card')
    const { origin, epoch } = z
      .object({ origin: z.string(), epoch: z.string(), sharedLogin: z.literal(true) })
      .parse(card)
    const supplier = { card, account }
    checkedCloudTerms(card, supplier, origin, epoch)
    const original = z.record(z.string(), z.unknown()).parse(read('connect-relay'))
    const relay = { ...original, dataforseo: account }
    const next = relayConfig(relay)
    if (next.cloud !== origin || next.rateUntil <= Date.now()) throw Error()
    // A new sales profile can use an explicit empty slot. Never rebind an existing account.
    if (
      original.dataforseo !== null &&
      relayConfig(original).accounts.dataforseo !== next.accounts.dataforseo
    )
      throw Error()
    const output = join(dir, 'profiles.next')
    mkdirSync(output, { mode: 0o700 })
    const save = (name: string, value: unknown) =>
      localFile(join(output, name), JSON.stringify(value) + '\n')
    save('cloud-card', card)
    save('cloud-supplier', supplier)
    save('connect-relay', relay)
  } catch {
    throw new Error(
      'No activation. Check the shared account, both profiles, rates and output directory.',
    )
  }
}

// Only this interactive process holds the recipient key. No filesystem path, tariff,
// permissions, or signing material can be selected by the browser.
export async function receiveAccess(raw: unknown, ask: (code: string) => Promise<string>) {
  try {
    const { channel, supplier, directory } = scope.parse(raw)
    const dir = resolve(directory)
    if (channel === 'shared' && supplier !== 'dataforseo') throw Error()
    const before = privateDirectory(dir)
    const { publicKey, privateKey } = await generateKeyPair('ECDH-ES', { crv: 'P-256' })
    const recipient = (await exportSPKI(publicKey)).split('\n').slice(1, -1).join('')
    const code = [channel, supplier, recipient].join('.')
    const expiry = Date.now() + 600000
    const input = await ask(code)
    if (Date.now() >= expiry || input.length > 8192) throw Error()
    const { plaintext } = await compactDecrypt(input, privateKey, {
      keyManagementAlgorithms: ['ECDH-ES'],
      contentEncryptionAlgorithms: ['A256GCM'],
    })
    const message = z
      .strictObject({ code: z.literal(code), account: z.unknown() })
      .parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext)))
    const account = (supplier === 'dataforseo' ? pair : RankingAccess).parse(message.account)
    const after = privateDirectory(dir)
    if (before.dev !== after.dev || before.ino !== after.ino) throw Error()
    const read = (file: string) => readPrivateJson(join(dir, file), 24576, 0o077)
    let name: string
    let profile: unknown
    if (channel === 'shared') {
      // Intake is independent of tariffs, grants and whether either service is enabled.
      name = 'dataforseo'
      profile = account
    } else if (channel === 'connect') {
      name = 'connect-relay'
      const original = z.record(z.string(), z.unknown()).parse(read(name))
      const previous = relayConfig(original)
      profile = { ...original, [supplier]: account }
      const next = relayConfig(profile)
      if (previous.accounts[supplier] !== next.accounts[supplier]) throw Error()
    } else if (supplier === 'dataforseo') {
      name = 'cloud-supplier'
      const card = read('cloud-card')
      const { origin, epoch } = z.object({ origin: z.string(), epoch: z.string() }).parse(card)
      profile = { card, account }
      checkedCloudTerms(card, profile, origin, epoch)
    } else {
      name = 'cloud-seranking'
      const terms = CreditPrice.extend({ account: RankingAccess.shape.account }).parse(
        read('cloud-ranking-terms'),
      )
      if (!('account' in account) || terms.account !== account.account) throw Error()
      profile = { ...terms, ...account }
    }
    localFile(join(dir, name + '.next'), JSON.stringify(profile) + '\n')
    return name + '.next'
  } catch {
    throw new Error(
      'No activation. Check the directory, account, terms, transfer code and existing .next files.',
    )
  }
}

export async function supplierAccess(options: unknown) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Use a private operator terminal')
  const prompt = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const file = await receiveAccess(options, async (code) => {
      console.log('Paste this one-time recipient code in operator settings within ten minutes:')
      console.log(code)
      return prompt.question('Encrypted response only: ', { signal: AbortSignal.timeout(600000) })
    })
    console.log(file + ' prepared. Check and activate separately. No purchase or service change.')
  } finally {
    prompt.close()
  }
}
