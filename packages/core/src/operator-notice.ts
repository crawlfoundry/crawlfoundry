import { supplierNames } from '@crawlfoundry/contracts/data-suppliers'
import type { MarketFailure } from '@crawlfoundry/contracts/backlinks'
import { MailAddress } from '@crawlfoundry/contracts/mail'
import { familyOf, type OperatorReason } from '@crawlfoundry/contracts/reasons'
import {
  chromeSpeed,
  localVolume,
  marketOrders,
  purchaseChannels,
  visibilityRuns,
  type Database,
  type Tx,
} from '@crawlfoundry/database'
import { logEvent } from './log.ts'
import { enqueueMail } from './mail.ts'
import { VISIBILITY_MODEL_DEFAULTS } from './providers/visibility-models.ts'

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

// The supplier did not answer the free account check. All unsent orders pause
// together and one of them asks again later. One mail per outage.
export async function reportOutage(db: Database, orderId: string) {
  return db.process(async (tx) => {
    const outage = await marketOrders.supplierDown(tx, orderId)
    if (!outage) return false
    logEvent('warn', 'supplier.paused', { operationId: orderId })
    const to = MailAddress.safeParse(outage.operator)
    if (to.success)
      await enqueueMail(tx, db.queue, {
        key: 'operator:outage:' + outage.since,
        to: to.data,
        subject: 'Crawl Foundry · DataForSEO unreachable',
        text: [
          'Crawl Foundry · Betreiberhinweis / Operator notice',
          '',
          'DataForSEO ist gerade nicht erreichbar.',
          'Alle offenen Aufträge warten. Nach 5 Minuten, 30 Minuten und 3 Stunden fragt ein Auftrag wieder an. Bestellt oder berechnet wurde dabei nichts.',
          '',
          'DataForSEO is unreachable right now.',
          'All open jobs are waiting. One of them asks again after 5 minutes, 30 minutes and 3 hours. Nothing was ordered or charged meanwhile.',
        ].join('\r\n'),
      })
    return true
  })
}

// Called by the worker after it recorded a failure. Returns whether a notice was
// recorded. Without a mail server or operator address only the activity entry stays.
export async function noticeOperator(
  db: Database,
  orderId: string,
  reason: MarketFailure,
  // Orders of websites and checks of any domain lie in different tables.
  record: (
    tx: Tx,
    id: string,
    reason: string,
  ) => Promise<{ day: string; operator: string | null } | null> = marketOrders.notice,
) {
  if (!isOperatorReason(reason)) return false
  return db.process(async (tx) => {
    const notice = await record(tx, orderId, reason)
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

// A free service refused the access of this installation, so every website waits for it. The worker
// asks regularly and sends one mail per service and UTC day.
const freeServices = {
  bing: {
    name: 'Bing Webmaster Tools',
    fix: [
      'Prüfe Client-ID und Secret von Bing in den Anbieter-Einstellungen.',
      'Check the client ID and secret of Bing in the provider settings.',
    ],
  },
  chrome: {
    name: 'Chrome UX Report',
    fix: [
      'Prüfe den Schlüssel in den Anbieter-Einstellungen und ob die Chrome UX Report API in deinem Google-Projekt eingeschaltet ist.',
      'Check the key in the provider settings and whether the Chrome UX Report API is enabled in your Google project.',
    ],
  },
} as const
export async function noticeWebmasters(db: Database) {
  return db.process(async (tx) => {
    const due = await chromeSpeed.notices(tx)
    for (const { service, day, operator } of due) {
      const { name, fix } = freeServices[service]
      logEvent('warn', 'operator.notice', { code: 'setup', family: 'operator' })
      const to = MailAddress.safeParse(operator)
      if (to.success)
        await enqueueMail(tx, db.queue, {
          key: ['operator:webmaster', service, day].join(':'),
          to: to.data,
          subject: `Crawl Foundry · ${name}: access refused`,
          text: [
            'Crawl Foundry · Betreiberhinweis / Operator notice',
            '',
            `${name} hat den Zugang dieser Installation abgelehnt. Neue Werte bleiben für alle Websites aus, vorhandene bleiben lesbar.`,
            fix[0],
            'Danach geht der automatische Abruf spätestens am nächsten Tag weiter. Diese Mail kommt höchstens einmal je Tag.',
            '',
            `${name} refused the access of this installation. No website gets new values, stored ones stay readable.`,
            fix[1],
            'The automatic fetch then goes on by the next day at the latest. This mail arrives at most once per day.',
          ].join('\r\n'),
        })
    }
    return due.length
  })
}

// The supplier billed search volume that never reached the customer. The balance paid nothing,
// so the operator carries the costs. One mail per order.
export async function noticeLostVolume(db: Database, orderId: string) {
  return db.process(async (tx) => {
    const notice = await localVolume.notice(tx, orderId, 'receipt')
    if (!notice) return false
    logEvent('warn', 'operator.notice', { operationId: orderId, code: 'receipt', family: 'operator' })
    const to = MailAddress.safeParse(notice.operator)
    if (to.success)
      await enqueueMail(tx, db.queue, {
        key: 'operator:local-volume:' + orderId,
        to: to.data,
        subject: 'Crawl Foundry · Search volume billed without an answer',
        text: [
          'Crawl Foundry · Betreiberhinweis / Operator notice',
          '',
          'DataForSEO hat Suchvolumen je Ort berechnet, aber die Antwort kam nicht an oder war nicht lesbar.',
          'Der Kunde hat nichts bezahlt. Die Kosten trägst du. Neu bestellt wurde nichts.',
          'Auftrag: ' + orderId,
          '',
          'DataForSEO billed search volume of a town, but the answer never arrived or could not be read.',
          'The customer paid nothing. You carry the costs. Nothing was ordered again.',
          'Order: ' + orderId,
        ].join('\r\n'),
      })
    return true
  })
}

// A supplier contract ends on a date. Without a new one the Cloud stops selling,
// so the operator hears of it 60, 30, 14, 7 and 1 day before. One mail per step.
export function agreementMail(a: purchaseChannels.AgreementWarning) {
  const day = new Date(a.endsAt).toISOString().slice(0, 10)
  const name = { ...supplierNames, openrouter: 'OpenRouter' }[a.supplier]
  const text = [
    'Crawl Foundry · Betreiberhinweis / Operator notice',
    '',
    `Der Vertrag ${a.reference} mit ${name} endet am ${day} (UTC).`,
    'Danach verkauft diese Installation keine neuen Daten dieses Anbieters. Bezahlte Daten bleiben lesbar. Hinterlege vorher den neuen Vertrag.',
    '',
    `The contract ${a.reference} with ${name} ends on ${day} (UTC).`,
    'After that this installation sells no new data of this supplier. Paid data stays readable. Record the new contract before that day.',
  ].join('\r\n')
  return { subject: `Crawl Foundry · ${name} contract ends on ${day}`, text }
}

const euros = (cents: number, locale: string) =>
  new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(cents / 100)

export function supplyMail({
  percent,
  used,
  limit,
  month,
}: Omit<purchaseChannels.SupplyWarning, 'operator'>) {
  if (percent === 0)
    return {
      subject: 'Crawl Foundry · Connect: purchase limit missing',
      text: [
        'Crawl Foundry · Betreiberhinweis / Operator notice',
        '',
        'Andere Installationen sind über Connect verbunden, aber es ist keine Einkaufsgrenze gesetzt. Deshalb verkauft Connect nichts.',
        'Setze sie mit limit-connect. Danach sind Käufe sofort wieder möglich, laufende Käufe werden in jedem Fall abgerechnet.',
        '',
        'Other installations are connected through Connect, but no purchase limit is set. Connect therefore sells nothing.',
        'Set it with limit-connect. Purchases then work again at once, those under way are settled in any case.',
      ].join('\r\n'),
    }
  const next = new Date(month)
  next.setUTCMonth(next.getUTCMonth() + 1)
  const day = next.toISOString().slice(0, 10)
  const full = percent === 100
  const de = euros(used, 'de-DE') + ' von ' + euros(limit, 'de-DE')
  const en = euros(used, 'en-IE') + ' of ' + euros(limit, 'en-IE')
  const text = [
    'Crawl Foundry · Betreiberhinweis / Operator notice',
    '',
    full
      ? `Connect hat einen Kauf abgelehnt, weil deine Einkaufsgrenze erreicht ist. Verbraucht oder reserviert: ${de}.`
      : `Connect hat in diesem Monat ${de} deiner Einkaufsgrenze verbraucht oder reserviert.`,
    full
      ? `Bis zum ${day} (UTC) können Kunden keine größeren Käufe mehr machen. Mit limit-connect erhöhst du die Grenze sofort.`
      : `Ist die Grenze erreicht, kaufen Kunden bis zum ${day} (UTC) nichts mehr. Mit limit-connect erhöhst du sie sofort.`,
    '',
    full
      ? `Connect refused a purchase because your purchase limit is reached. Used or reserved: ${en}.`
      : `Connect has used or reserved ${en} of your purchase limit this month.`,
    full
      ? `Until ${day} (UTC) customers cannot make larger purchases. Raise the limit at once with limit-connect.`
      : `Once it is reached, customers cannot buy until ${day} (UTC). Raise it at once with limit-connect.`,
  ].join('\r\n')
  return {
    subject: full
      ? 'Crawl Foundry · Connect: purchase limit reached'
      : `Crawl Foundry · Connect: ${String(Math.floor((used * 100) / limit))} % of the purchase limit used`,
    text,
  }
}

export async function warnSupply(db: Database) {
  return db.process(async (tx) => {
    const due = await purchaseChannels.supplyWarnings(tx)
    for (const w of due) {
      logEvent('warn', w.percent ? 'connect.supply_limit_near' : 'connect.supply_limit_missing')
      const to = MailAddress.safeParse(w.operator)
      if (to.success)
        await enqueueMail(tx, db.queue, {
          key: ['operator:connect-supply', w.month, w.limit, w.percent].join(':'),
          to: to.data,
          ...supplyMail(w),
        })
    }
    return due.length
  })
}

export async function warnAgreements(db: Database) {
  return db.process(async (tx) => {
    const due = await purchaseChannels.agreementWarnings(tx)
    for (const a of due) {
      logEvent('warn', 'supplier.contract_ends')
      const to = MailAddress.safeParse(a.operator)
      if (to.success)
        await enqueueMail(tx, db.queue, {
          key: 'operator:agreement:' + a.id + ':' + String(a.days),
          to: to.data,
          ...agreementMail(a),
        })
    }
    return due.length
  })
}

const refusedAnswers = {
  balance: {
    title: ['Guthaben aufgebraucht', 'balance used up'],
    fix: ['Lade das Guthaben im Konto des Anbieters auf.', 'Top up the balance in your account there.'],
  },
  access: {
    title: ['Zugang abgelehnt', 'access refused'],
    fix: [
      'Prüfe den Schlüssel in den Anbieter-Einstellungen und die Abrechnung im Konto des Anbieters.',
      'Check the key in the provider settings and the billing in your account there.',
    ],
  },
  provider_limit: {
    title: ['Guthaben oder Kostenlimit aufgebraucht', 'credit or cost limit used up'],
    fix: [
      'Prüfe im Konto des Anbieters Guthaben, Limit und Kontingent.',
      'Check the credit, the limit and the quota in your account there.',
    ],
  },
} as const satisfies Record<OperatorReason<'visibility'>, Remedy>

// The AI provider answers no question of any website until the operator acts.
export async function noticeVisibility(db: Database) {
  return db.process(async (tx) => {
    const due = await visibilityRuns.notices(tx)
    for (const { provider, reason, day, operator } of due) {
      const { title, fix } = refusedAnswers[reason]
      const { label } = VISIBILITY_MODEL_DEFAULTS[provider]
      logEvent('warn', 'operator.notice', { kind: provider, code: reason, family: 'operator' })
      const to = MailAddress.safeParse(operator)
      if (to.success)
        await enqueueMail(tx, db.queue, {
          key: ['operator:visibility', provider, reason, day].join(':'),
          to: to.data,
          subject: `Crawl Foundry · ${label}: ${title[1]} · ${day}`,
          text: [
            'Crawl Foundry · Betreiberhinweis / Operator notice',
            '',
            `${label}: ${title[0]} (${reason})`,
            fix[0],
            'Bis dahin bleiben Fragen der KI-Sichtbarkeit an diesen Anbieter ohne Antwort. Berechnet wird dafür nichts. Diese Mail kommt höchstens einmal je Tag und Grund.',
            '',
            `${label}: ${title[1]} (${reason})`,
            fix[1],
            'Until then this provider answers no questions of AI visibility. Nothing is charged for them. This mail arrives at most once per day and reason.',
            '',
            'Tag / Day: ' + day + ' (UTC)',
          ].join('\r\n'),
        })
    }
    return due.length
  })
}
