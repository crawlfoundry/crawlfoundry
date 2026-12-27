import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { MailJob } from '@crawlfoundry/contracts/mail'
import { deliverMail, type SmtpOptions } from '@crawlfoundry/core/mail'
import { mail, type Database } from '@crawlfoundry/database'
import { RetryLater, workJobs } from './job.ts'

// pg-boss owns retries and backoff. The outbox row caps attempts and keeps the outcome.
export async function mailWorker(db: Database, key: Buffer, options: SmtpOptions = {}) {
  if (key.length !== 32) throw new Error('Invalid mail key')
  await workJobs(db, mail.mailQueue, { batchSize: 1, pollingIntervalSeconds: 2 }, async (job) => {
    const entry = MailJob.parse(job.data)
    if (entry.id !== job.id) throw new Error('Unexpected mail identity')
    // SMTP and Connect share the same job, backoff and attempt limit.
    const result = await deliverMail(db, entry.id, key, options)
    if (result === 'retry') throw new RetryLater()
  })
}

// The deployment mounts the derived mail key, never the application signing secret.
export async function mountedMailKey(path = '/run/secrets/mail') {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > 128 || (process.platform !== 'win32' && info.mode & 0o022))
      throw new Error('Invalid mail key')
    const value = (await file.readFile('utf8')).trim()
    if (!/^[0-9a-f]{64}$/.test(value)) throw new Error('Invalid mail key')
    return Buffer.from(value, 'hex')
  } finally {
    await file.close()
  }
}
