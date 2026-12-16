import { hkdfSync } from 'node:crypto'

// Matches connectionKey + mailKey without importing the database runtime into the installer bundle.
export function derivedMailKey(signing: string, epoch: string) {
  const connection = Buffer.from(
    hkdfSync('sha256', signing, epoch, 'crawl-foundry/website-connections/v1', 32),
  )
  return Buffer.from(hkdfSync('sha256', connection, '', 'crawl-foundry/mail/v1', 32)).toString('hex')
}
