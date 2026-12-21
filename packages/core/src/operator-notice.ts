import type { MarketFailure } from '@crawlfoundry/contracts/backlinks'
import { MailAddress } from '@crawlfoundry/contracts/mail'
import { familyOf, type OperatorReason } from '@crawlfoundry/contracts/reasons'
import { marketOrders, type Database } from '@crawlfoundry/database'
import { logEvent } from './log.ts'
import { enqueueMail } from './mail.ts'

// Failures only the operator of the installation can fix (docs/adr/0013-errors.md):
// the activity of the organization names the reason, and the operator receives at
// most one mail per reason and UTC day. Other people see "operator informed".
// The texts may name the supplier. Customer texts never do.
type Remedy = { title: [string, string]; fix: [string, string] }
export const operatorRemedies = {
  balance: {
    title: ['Guthaben beim Datenanbieter reicht nicht', 'Data provider balance too low'],
    fix: ['Lade das Guthaben bei DataForSEO auf.', 'Top up the balance at DataForSEO.'],
  },
  account: {
    title: ['Zugang beim Datenanbieter abgelehnt', 'Data provider login refused'],
    fix: [
      'Prüfe Login und Sperre des DataForSEO-Kontos in den Anbieter-Einstellungen.',
      'Check the login and any suspension of the DataForSEO account in the provider settings.',
    ],
  },
  rates: {
    title: ['Preisliste des Datenanbieters weicht ab', 'Data provider rates differ'],
    fix: [
      'Aktualisiere die Preisliste in den Anbieter-Einstellungen.',
      'Update the rate card in the provider settings.',
    ],
  },
  tariff: {
    title: ['Bereich beim Datenanbieter nicht freigegeben', 'Area not enabled for the data provider'],
    fix: [
      'Gib den Bereich in den Anbieter-Einstellungen frei.',
      'Enable the area in the provider settings.',
    ],
  },
} as const satisfies Record<OperatorReason<'market'>, Remedy>
const isOperatorReason = (reason: MarketFailure): reason is OperatorReason<'market'> =>
  familyOf('market', reason) === 'operator'

export function operatorMail(reason: OperatorReason<'market'>, day: string) {
  const { title, fix } = operatorRemedies[reason]
  const text = [
    'Crawl Foundry · Betreiberhinweis / Operator notice',
    '',
    title[0] + ' (' + reason + ')',
    fix[0],
    '',
    title[1] + ' (' + reason + ')',
    fix[1],
    '',
    'Datenkäufe mit diesem Grund scheitern, bis du ihn behebst. Diese Mail kommt höchstens einmal je Tag und Grund.',
    'Data purchases with this reason fail until you fix it. This mail arrives at most once per day and reason.',
    '',
    'Tag / Day: ' + day + ' (UTC)',
  ].join('\r\n')
  return { subject: 'Crawl Foundry · ' + title[1] + ' · ' + day, text }
}

// Called by the worker after it recorded a failure. Returns whether a notice was
// recorded. Without a mail server or operator address only the activity entry stays.
export async function noticeOperator(db: Database, orderId: string, reason: MarketFailure) {
  if (!isOperatorReason(reason)) return false
  return db.process(async (tx) => {
    const notice = await marketOrders.notice(tx, orderId, reason)
    if (!notice) return false
    logEvent('warn', 'operator.notice', { operationId: orderId, code: reason, family: 'operator' })
    const to = MailAddress.safeParse(notice.operator)
    if (to.success)
      await enqueueMail(tx, db.queue, {
        key: 'operator:market:' + reason + ':' + notice.day,
        to: to.data,
        ...operatorMail(reason, notice.day),
      })
    return true
  })
}
