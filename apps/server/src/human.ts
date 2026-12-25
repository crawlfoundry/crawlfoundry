import { createHash, hkdfSync } from 'node:crypto'
import { createChallenge, randomInt, verifySolution } from 'altcha-lib'
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2'
import { Fault, type signupService } from '@crawlfoundry/core'

// A small puzzle the browser solves in the background. Nothing leaves the
// installation. One solution counts once, for ten minutes.
export function humanCheck(key: Buffer, signup: ReturnType<typeof signupService>) {
  const secret = (name: string) =>
    Buffer.from(hkdfSync('sha256', key, '', 'crawl-foundry/human/' + name, 32)).toString('hex')
  const secrets = { hmacSignatureSecret: secret('v1'), hmacKeySignatureSecret: secret('key/v1') }
  return {
    challenge: () =>
      createChallenge({
        algorithm: 'PBKDF2/SHA-256',
        cost: 5000,
        counter: randomInt(1000, 3000),
        deriveKey,
        expiresAt: new Date(Date.now() + 600000),
        ...secrets,
      }),
    async human(proof: string) {
      let payload: Pick<Parameters<typeof verifySolution>[0], 'challenge' | 'solution'>
      try {
        payload = JSON.parse(Buffer.from(proof, 'base64').toString('utf8')) as typeof payload
        const { challenge, solution } = payload
        if (!(await verifySolution({ challenge, solution, deriveKey, ...secrets })).verified)
          throw new Fault('invalid_request')
      } catch {
        throw new Fault('invalid_request')
      }
      const signature = String((payload.challenge as { signature?: unknown }).signature)
      const spent = createHash('sha256')
        .update('proof:' + signature)
        .digest('hex')
      try {
        await signup.limit('proof', spent)
      } catch {
        throw new Fault('invalid_request')
      }
    },
  }
}
