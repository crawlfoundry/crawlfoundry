import crypto from 'node:crypto'
import { syncBuiltinESMExports } from 'node:module'

// Hashing one password takes 80 to 150 ms on purpose. The same password and salt always give
// the same key, so a test process derives it once. The product still compares every password,
// and a wrong one or a new salt is derived in full.
type Done = (error: Error | null, key: Buffer) => void
type Derive = (
  secret: crypto.BinaryLike,
  salt: crypto.BinaryLike,
  size: number,
  options: crypto.ScryptOptions,
  done: Done,
) => void
const derive: Derive = crypto.scrypt
const known = new Map<string, Promise<Buffer>>()

const cached: Derive = (secret, salt, size, options, done) => {
  if (typeof secret !== 'string' || typeof salt !== 'string')
    return derive(secret, salt, size, options, done)
  const name = JSON.stringify([secret, salt, size, options])
  let key = known.get(name)
  if (!key) {
    key = new Promise((resolve, reject) =>
      derive(secret, salt, size, options, (error, value) => (error ? reject(error) : resolve(value))),
    )
    known.set(name, key)
  }
  key.then(
    (value) => done(null, Buffer.from(value)),
    (error: Error) => done(error, Buffer.alloc(0)),
  )
}

// Calls without options use the default cost and keep the original.
const { scrypt } = crypto
crypto.scrypt = (...args: unknown[]) => {
  if (args.length === 5) cached(...(args as Parameters<Derive>))
  else Reflect.apply(scrypt, crypto, args)
}
syncBuiltinESMExports()
