import { generateKeyPairSync, randomUUID, createHash } from 'node:crypto'

function key() {
  const pair = generateKeyPairSync('ed25519')
  return {
    privateKey: pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url'),
    pin: pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
  }
}
export function connectSettings(payer: string = randomUUID()) {
  const login = 'relay@example.org'
  const { privateKey, pin } = key()
  const common = {
    payer,
    agreement: {
      reference: randomUUID(),
      channel: 'connect-wallet-keyword-metrics',
      validUntil: Date.now() + 3600000,
    },
    priceVersion: 2,
    eurPerUsd: '1',
    riskLimitCents: 100,
  }
  return {
    relay: {
      ...common,
      id: randomUUID(),
      origin: 'https://relay.example.org',
      epoch: randomUUID(),
      side: 'cloud',
      privateKey,
      account: { login, password: randomUUID() },
      approvedLoginHash: createHash('sha256').update(login).digest('hex'),
      cloudLoginHash: createHash('sha256').update('hosted@example.org').digest('hex'),
    },
    client: {
      ...common,
      id: randomUUID(),
      origin: 'https://site.example.org',
      epoch: randomUUID(),
      side: 'local',
      privateKey: key().privateKey,
      relayOrigin: 'https://relay.example.org',
      relayKey: pin,
      organizationId: randomUUID(),
    },
  }
}
