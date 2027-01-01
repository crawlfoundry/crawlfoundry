import type { Language } from '@crawlfoundry/contracts/session'
import { randomBytes } from 'node:crypto'
import { MailAddress } from '@crawlfoundry/contracts/mail'
import type { Organization } from '@crawlfoundry/contracts/organization'
import {
  type HandoverCommand,
  handoverLetters,
  HandoverResult,
  readHandoverCode,
} from '@crawlfoundry/contracts/site-transfer'
import { installation, mail, siteTransfers, type Database, type Tx } from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import { appPaths, appUrl } from './addresses.ts'
import { linkRoute, queueLink } from './person-mail.ts'
import { enqueueMail, handoverMail, receivedMail } from './mail.ts'

// Every byte gives one of 32 characters, so all of them are equally likely.
function newCode() {
  const letters = Array.from(randomBytes(16), (byte) => handoverLetters[byte % 32]).join('')
  const code = readHandoverCode(letters)
  if (!code) throw new Fault('internal_error')
  return code
}

function fromInvitation(input: string, origin?: string) {
  const value = input.trim()
  const prefix = origin ? appUrl(origin, appPaths.handover('')) : appPaths.handover('')
  const code = readHandoverCode(value.startsWith(prefix) ? value.slice(prefix.length) : value)
  if (!code) throw new Fault('not_found')
  return code
}

export async function handoverSite(
  tx: Tx,
  queue: Database['queue'],
  org: Organization,
  input: HandoverCommand,
  key: Buffer,
  origin?: string,
  language: Language = 'en',
): Promise<HandoverResult> {
  if (org.role !== 'owner') throw new Fault('forbidden')
  if (org.revision !== input.revision) throw new Fault('conflict')
  const { code, email, ...command } = {
    code: undefined as string | undefined,
    email: undefined as string | undefined,
    ...input.change,
  }
  const issued = command.action === 'create' ? newCode() : undefined
  if (email && !origin) throw new Fault('mail_unavailable')
  const token = code === undefined ? issued : fromInvitation(code, origin)
  // Only a digest crosses the database boundary, including in query diagnostics.
  const result = await siteTransfers.handover(tx, org, command, token ? digest(token) : null)
  if ('error' in result) throw new Fault(result.error)
  if (result.action === 'check') {
    const via = await linkRoute(tx, 'handover', origin)
    return via === 'smtp' || via === 'connect'
      ? result
      : { ...result, mailUnavailable: 'mail_unavailable' }
  }
  if (result.action === 'claim') {
    const via = await linkRoute(tx, 'received', origin)
    return { ...result, mailed: result.mailed && (via === 'smtp' || via === 'connect') }
  }
  if ('notice' in result) {
    const { notice, ...done } = result
    // The website has moved. A full mail queue or an old address must not undo that.
    if (origin && command.action === 'confirm' && MailAddress.safeParse(notice.email).success) {
      const via = await linkRoute(tx, 'received', origin)
      if (via === 'connect')
        await queueLink(tx, queue, key, {
          key: 'received:' + done.workspaceId + ':' + command.scope.workspaceId,
          template: 'received',
          language: notice.locale,
          to: notice.email,
          origin,
        })
      else if (via === 'smtp')
        await mail.enqueue(
          tx,
          queue,
          receivedMail(notice, {
            key: command.id,
            domain: command.scope.domain,
            source: command.scope.sourceName,
            target: command.recipient.organization,
            url: appUrl(origin, appPaths.workspace(notice.team, notice.site)),
          }),
        )
    }
    return done
  }
  if (result.action !== 'create') return result
  if (!issued) throw new Fault('internal_error')
  const link = origin ? appUrl(origin, appPaths.handover(issued)) : appPaths.handover(issued)
  const connected =
    email &&
    origin &&
    command.action === 'create' &&
    (await sendHandover(tx, queue, key, {
      email,
      origin,
      language,
      issued,
      link,
    }))
  return HandoverResult.parse({
    ...result,
    code: issued,
    link,
    mailed: !!email,
    ...(connected && { delivery: 'pending' }),
  })
}

async function sendHandover(
  tx: Tx,
  queue: Database['queue'],
  key: Buffer,
  {
    email,
    origin,
    language,
    issued,
    link,
  }: { email: string; origin: string; language: Language; issued: string; link: string },
) {
  const locale = (await installation.mailLanguage(tx, email)) ?? language
  const via = await linkRoute(tx, 'handover', origin)
  const queued =
    via === 'connect'
      ? await queueLink(tx, queue, key, {
          key: 'handover',
          template: 'handover',
          language: locale,
          to: email,
          origin,
          token: issued,
        })
      : via === 'smtp'
        ? await enqueueMail(tx, queue, handoverMail(key, email, link, locale))
        : null
  if (!queued) throw new Fault('mail_unavailable')
  if ('issue' in queued) throw new Fault('limit_reached')
  return via === 'connect'
}
