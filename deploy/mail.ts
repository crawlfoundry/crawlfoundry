import { hkdfSync } from 'node:crypto'

// Matches connectionKey + mailKey without importing the database runtime into the installer bundle.
const connection = (signing: string, epoch: string) =>
  Buffer.from(hkdfSync('sha256', signing, epoch, 'crawl-foundry/website-connections/v1', 32))
export function derivedMailKey(signing: string, epoch: string) {
  return Buffer.from(
    hkdfSync('sha256', connection(signing, epoch), '', 'crawl-foundry/mail/v1', 32),
  ).toString('hex')
}
// Matches connectionKey + providerKey. Opens the installation provider
// settings, which the market worker needs for the DataForSEO account.
export function derivedProviderKey(signing: string, epoch: string) {
  return Buffer.from(
    hkdfSync('sha256', connection(signing, epoch), '', 'crawl-foundry/providers/v1', 32),
  ).toString('hex')
}
// Always use the isolated context. Never inherit the CLI environment's key mode.
export function derivedAgentKey(signing: string, epoch: string) {
  return Buffer.from(
    hkdfSync('sha256', connection(signing, epoch), '', 'crawl-foundry/agent-openrouter/v1', 32),
  ).toString('hex')
}
