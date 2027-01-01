import { operatorReportMessages } from '@crawlfoundry/contracts/operator-board'
import { backupMessages, type Language } from '@crawlfoundry/contracts/session'
import { supplierNames } from '@crawlfoundry/contracts/data-suppliers'
import type { MarketFailure } from '@crawlfoundry/contracts/backlinks'
import { MailAddress } from '@crawlfoundry/contracts/mail'
import { familyOf, type OperatorReason } from '@crawlfoundry/contracts/reasons'
import {
  agents,
  chromeSpeed,
  installation,
  localVolume,
  mail,
  marketOrders,
  studyWork,
  operatorBoard,
  purchaseChannels,
  visibilityRuns,
  type Database,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './fault.ts'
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

// Older accounts without a choice still receive both versions for unattended jobs.
function noticeMessage(language: Language | null, de: [string, ...string[]], en: [string, ...string[]]) {
  const [subject, ...lines] = language === 'de' ? de : en
  return {
    subject: 'Crawl Foundry · ' + subject,
    text: (language ? lines : [...de.slice(1), '', ...lines]).join('\r\n'),
  }
}

export function operatorMail(
  reason: OperatorReason<'market'>,
  day: string,
  language: Language | null = null,
) {
  const { title, fix } = operatorRemedies[reason]
  return noticeMessage(
    language,
    [
      title[0] + ' · ' + day,
      title[0] + ' (' + reason + ')',
      fix[0],
      'Bis dahin scheitern weitere Datenkäufe aus diesem Grund. Du erhältst diese Mail höchstens einmal am Tag je Grund.',
      day + ' (UTC)',
    ],
    [
      title[1] + ' · ' + day,
      title[1] + ' (' + reason + ')',
      fix[1],
      'Data purchases with this reason fail until you fix it. This email arrives at most once per day and reason.',
      day + ' (UTC)',
    ],
  )
}

// The own mail server carries the full text in the language of the operator.
// Without one, Connect may send its fixed notice.
async function enqueueOperator(
  tx: Tx,
  queue: Database['queue'],
  operator: string | null,
  key: string,
  compose: (language: Language | null) => { subject: string; text: string },
  template: 4 | 5 = 4,
  source?: string,
) {
  const to = MailAddress.safeParse(operator).data
  const language = to ? await installation.mailLanguage(tx, to) : null
  if (to && (await enqueueMail(tx, queue, { key, to, ...compose(language) }))) return
  const notice = await mail.enqueueNotice(tx, queue, key, template, language ?? 'de', source)
  if (notice && 'issue' in notice) throw new Fault('limit_reached')
}

// The supplier did not answer the free account check. All unsent orders pause
// together and one of them asks again later. One mail per outage.
export async function reportOutage(db: Database, orderId: string) {
  return db.process(async (tx) => {
    const outage = await marketOrders.supplierDown(tx, orderId)
    if (!outage) return false
    logEvent('warn', 'supplier.paused', { operationId: orderId })
    await enqueueOperator(
      tx,
      db.queue,
      outage.operator,
      'operator:outage:' + outage.since,
      (language) =>
        noticeMessage(
          language,
          [
            'DataForSEO nicht erreichbar',
            'Alle offenen Aufträge warten. Nach 5 Minuten, 30 Minuten und 3 Stunden prüfen wir erneut. Es wurde nichts bestellt oder berechnet.',
          ],
          [
            'DataForSEO unreachable',
            'All open jobs are waiting. We check again after 5 minutes, 30 minutes and 3 hours. Nothing was ordered or charged.',
          ],
        ),
      4,
      orderId,
    )
    return true
  })
}

const agentAdvice = {
  acceptance_unknown: [
    'Prüfe die Abrechnung dieses Laufs beim Anbieter. Der Betrag bleibt bis dahin reserviert.',
    'Check this run against the provider’s bill. The amount stays reserved until reconciliation.',
  ],
  provider_access: [
    'Prüfe deinen Zugang und die Freigaben beim Anbieter.',
    'Check your access and permissions with the provider.',
  ],
  provider_balance: ['Lade Guthaben bei OpenRouter auf.', 'Top up the OpenRouter balance.'],
  provider_limit: ['Prüfe die Grenze bei OpenRouter.', 'Check the limit at OpenRouter.'],
  key_limit: ['Prüfe deine Monatsgrenze.', 'Check the monthly limit.'],
} as const

async function noticeAgentRuns(db: Database) {
  return db.process(async (tx) => {
    const { items, operator, day } = await agents.notices(tx)
    for (const { runId, reason } of items) {
      if (familyOf('agentStart', reason) !== 'operator' || !(reason in agentAdvice))
        throw new Error('Unexpected agent notice')
      logEvent('warn', 'operator.notice', { operationId: runId, code: reason, family: 'operator' })
      const [de, en] = agentAdvice[reason as keyof typeof agentAdvice]
      const subject = 'Agent · ' + runId
      await enqueueOperator(
        tx,
        db.queue,
        operator,
        'operator:agent:' + (reason === 'acceptance_unknown' ? runId : reason + ':' + day),
        (language) =>
          noticeMessage(language, [subject, 'Lauf ' + runId, de], [subject, 'Run ' + runId, en]),
        reason === 'provider_balance' ? 5 : 4,
        runId,
      )
    }
    return items.length > 0
  })
}

async function noticeBackup(db: Database, uptimeMs: number) {
  return db.process(async (tx) => {
    const notice = await installation.backupNotice(tx, uptimeMs >= 2 * 3600000)
    if (!notice) return false
    const { day, reason, file } = notice
    logEvent('warn', 'operator.notice', { code: reason, family: 'operator' })
    const archive = file ? [file] : []
    await enqueueOperator(
      tx,
      db.queue,
      notice.operator,
      'operator:backup:' + reason + ':' + (file ?? day),
      (language) =>
        noticeMessage(
          language,
          ['Sicherung prüfen', ...archive, backupMessages.de[reason], day + ' (UTC)'],
          ['Check backups', ...archive, backupMessages.en[reason], day + ' (UTC)'],
        ),
    )
    return true
  })
}

// Called by the worker after it recorded a failure. Returns whether a notice was
// recorded. The activity entry stays even without either delivery route.
export async function noticeOperator(
  db: Database,
  ...order:
    | [area: 'agents' | 'study']
    | [lab: { kind: 'answer_lab'; operationId: string }]
    | [comparison: { kind: 'comparison'; operationId: string }]
    | [alert: { kind: 'relay'; link: string; event: string }]
    | [backup: { kind: 'backup'; uptimeMs: number }]
    | [
        id: string,
        reason: MarketFailure,
        // Orders of websites and checks of any domain lie in different tables.
        record?: (
          tx: Tx,
          id: string,
          reason: string,
        ) => Promise<{ day: string; operator: string | null } | null>,
      ]
) {
  if (order.length === 1) {
    const alert = order[0]
    if (alert === 'study')
      return db.process(async (tx) => {
        const due = await studyWork.notices(tx)
        for (const { id, reason, day, operator } of due) {
          const lost = reason === 'unknown_receipt'
          logEvent('warn', 'operator.notice', { operationId: id, code: reason, family: 'operator' })
          await enqueueOperator(
            tx,
            db.queue,
            operator,
            'operator:study:' + reason + ':' + day,
            (language) =>
              noticeMessage(
                language,
                [
                  'Tiefenanalyse',
                  lost
                    ? 'Prüfe den fehlenden Beleg beim Anbieter. Sende den Auftrag nicht erneut.'
                    : 'Prüfe den Dienst zum Lesen öffentlicher Seiten.',
                  id,
                ],
                [
                  'Deep analysis',
                  lost
                    ? 'Check the missing receipt with the provider. Do not send the order again.'
                    : 'Check the public page reading service.',
                  id,
                ],
              ),
            4,
            id,
          )
        }
        return due.length > 0
      })
    if (alert === 'agents') return noticeAgentRuns(db)
    if (alert.kind === 'backup') return noticeBackup(db, alert.uptimeMs)
    if (alert.kind === 'answer_lab' || alert.kind === 'comparison') {
      logEvent('warn', 'operator.notice', {
        operationId: alert.operationId,
        code: alert.kind === 'comparison' ? 'operator' : 'provider_setup',
        family: 'operator',
      })
      return true
    }
    logEvent('warn', 'operator.notice', { operationId: alert.event, code: 'setup', family: 'operator' })
    const queued = await mail.relayAlert(
      db,
      alert.link,
      alert.event,
      'Crawl Foundry · Connect · E-Mail / Email',
      'Prüfe den Mailserver für Connect. Ein Hinweis konnte nicht bestätigt werden.\r\n' +
        'Check the Connect mail server. Delivery of a notice could not be confirmed.',
    )
    if (queued && 'issue' in queued) throw new Fault('limit_reached')
    return !!queued?.created
  }
  const [orderId, reason, record = marketOrders.notice] = order
  if (!isOperatorReason(reason)) return false
  return db.process(async (tx) => {
    const notice = await record(tx, orderId, reason)
    if (!notice) return false
    logEvent('warn', 'operator.notice', { operationId: orderId, code: reason, family: 'operator' })
    await enqueueOperator(
      tx,
      db.queue,
      notice.operator,
      'operator:market:' + reason + ':' + notice.day,
      (language) => operatorMail(reason, notice.day, language),
      reason === 'balance' ? 5 : 4,
      orderId,
    )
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
      await enqueueOperator(
        tx,
        db.queue,
        operator,
        ['operator:webmaster', service, day].join(':'),
        (language) =>
          noticeMessage(
            language,
            [
              name + ' lehnt den Zugang ab',
              name + ' liefert für keine Website neue Werte. Vorhandene Werte bleiben lesbar.',
              fix[0],
              'Danach geht der automatische Abruf spätestens am nächsten Tag weiter. Diese Mail kommt höchstens einmal je Tag.',
            ],
            [
              name + ': access refused',
              name + ' refused access. No website gets new values. Stored ones stay readable.',
              fix[1],
              'Automatic requests resume by the next day. This email arrives at most once a day.',
            ],
          ),
      )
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
    await enqueueOperator(
      tx,
      db.queue,
      notice.operator,
      'operator:local-volume:' + orderId,
      (language) =>
        noticeMessage(
          language,
          [
            'Suchvolumen ohne Antwort berechnet',
            'DataForSEO hat Suchvolumen je Ort berechnet. Die Antwort kam nicht an oder war nicht lesbar.',
            'Der Kunde hat nichts bezahlt. Die Kosten trägst du. Neu bestellt wurde nichts.',
            'Auftrag ' + orderId,
          ],
          [
            'Search volume billed without an answer',
            'DataForSEO billed local search volume. The answer never arrived or could not be read.',
            'The customer paid nothing. You cover the costs. Nothing was ordered again.',
            'Order ' + orderId,
          ],
        ),
      4,
      orderId,
    )
    return true
  })
}

// The recorded permission ends at an exclusive UTC cutoff. The supplier's
// contract may outlast it, and each channel has its own permission.
export function agreementMail(a: purchaseChannels.AgreementWarning, language: Language | null = null) {
  const end = new Date(a.endsAt)
  const day = (locale: string) => end.toLocaleDateString(locale, { dateStyle: 'long', timeZone: 'UTC' })
  const de = day('de-DE')
  const en = day('en-GB')
  const time = end.toISOString().slice(11, 16) + ' UTC'
  const name = { ...supplierNames, openrouter: 'OpenRouter' }[a.supplier]
  const channel = { cloud: 'Cloud', connect: 'Connect', selfhost: null }[a.channel]
  const german = `${name} (${channel ?? 'Eigenbetrieb'})`
  const english = `${name} (${channel ?? 'Self-hosted'})`
  return noticeMessage(
    language,
    [
      `${german} – Einkaufsfreigabe endet am ${de}`,
      `Die in Crawl Foundry hinterlegte Einkaufsfreigabe für ${german} endet am ${de} um ${time}.`,
      `Prüfe vor Ablauf die Rechte und den Tarif für die Freigabe ${a.reference}. Ohne neue Freigabe pausieren Käufe der betroffenen Produkte. Bereits gekaufte Daten bleiben lesbar.`,
    ],
    [
      `${english} – Purchase approval expires on ${en}`,
      `The purchase approval recorded in Crawl Foundry for ${english} expires on ${en} at ${time}.`,
      `Review the rights and rates for approval ${a.reference} before it expires. Without a new approval, purchases of the affected products pause. Previously purchased data remains readable.`,
    ],
  )
}

const euros = (cents: number, locale: string) =>
  new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(cents / 100)

export function supplyMail(
  { percent, used, limit, month }: Omit<purchaseChannels.SupplyWarning, 'operator'>,
  language: Language | null = null,
) {
  if (percent === 0)
    return noticeMessage(
      language,
      [
        'Connect braucht eine Einkaufsgrenze',
        'Du hast keine Einkaufsgrenze gesetzt. Deshalb verkauft Connect nichts.',
        'Setze die Grenze mit limit-connect. Laufende Käufe werden abgerechnet.',
      ],
      [
        'Connect: purchase limit missing',
        'Connect has no purchase limit and cannot sell data.',
        'Set it with limit-connect. Purchases already underway will be settled.',
      ],
    )
  const next = new Date(month)
  next.setUTCMonth(next.getUTCMonth() + 1)
  const day = next.toISOString().slice(0, 10)
  const full = percent === 100
  const de = euros(used, 'de-DE') + ' von ' + euros(limit, 'de-DE')
  const en = euros(used, 'en-IE') + ' of ' + euros(limit, 'en-IE')
  const usedPercent = String(Math.floor((used * 100) / limit)) + ' %'
  return noticeMessage(
    language,
    [
      full
        ? 'Connect hat die Einkaufsgrenze erreicht'
        : 'Connect hat ' + usedPercent + ' der Einkaufsgrenze verbraucht',
      full
        ? `Connect hat einen Kauf abgelehnt, weil deine Einkaufsgrenze erreicht ist. Verbraucht oder reserviert: ${de}.`
        : `Connect hat in diesem Monat ${de} deiner Einkaufsgrenze verbraucht oder reserviert.`,
      full
        ? `Bis zum ${day} (UTC) können Kunden keine größeren Käufe mehr machen. Mit limit-connect erhöhst du die Grenze sofort.`
        : `Ist die Grenze erreicht, kaufen Kunden bis zum ${day} (UTC) nichts mehr. Mit limit-connect erhöhst du sie sofort.`,
    ],
    [
      full
        ? 'Connect: purchase limit reached'
        : 'Connect: ' + usedPercent + ' of the purchase limit used',
      full
        ? `Connect refused a purchase because your purchase limit is reached. Used or reserved: ${en}.`
        : `Connect has used or reserved ${en} of your purchase limit this month.`,
      full
        ? `Until ${day} (UTC) customers cannot make larger purchases. Raise the limit at once with limit-connect.`
        : `Once it is reached, customers cannot buy until ${day} (UTC). Raise it at once with limit-connect.`,
    ],
  )
}

export async function sendOperatorReport(db: Database) {
  return db.process(async (tx) => {
    const report = await operatorBoard.dailyReport(tx)
    if (!report) return false
    const { day, key, to, figures, deposits, credits, failed, accounts } = report
    const date = new Date(day).toISOString().slice(0, 10)
    const language = await installation.mailLanguage(tx, to)
    function lines(locale: Language): [string, ...string[]] {
      const t = operatorReportMessages[locale]
      const money = (amount: number) => euros(amount, locale === 'de' ? 'de-DE' : 'en-IE')
      return [
        t.title + ' ' + date,
        date + ' (UTC)',
        t.deposits + ' ' + money(deposits),
        t.refunds + ' ' + money(figures.refundCents),
        t.chargebacks + ' ' + money(figures.chargebackCents),
        t.restored + ' ' + money(figures.restoredCents),
        t.uncovered + ' ' + money(figures.uncoveredCents),
        t.fees + ' ' + money(figures.paymentFeeCents),
        t.revenue + ' ' + money(figures.revenueCents),
        t.gifts + ' ' + money(figures.giftCents),
        t.credits + ' ' + money(credits),
        t.cost + ' ' + money(figures.supplierCents),
        t.margin + ' ' + money(figures.marginCents),
        t.lost + ' ' + money(figures.lostCents),
        t.failed + ' ' + failed,
        t.accounts + ' ' + accounts,
      ]
    }
    const body = noticeMessage(language, lines('de'), lines('en'))
    return !!(await enqueueMail(tx, db.queue, { key, to, ...body }))
  })
}

export async function warnSupply(db: Database) {
  return db.process(async (tx) => {
    const price = await purchaseChannels.connectPriceWarning(tx)
    if (price)
      await enqueueOperator(
        tx,
        db.queue,
        price.operator,
        'operator:connect-price:' + price.day,
        (language) =>
          noticeMessage(
            language,
            [
              'Connect · Höchstpreis überschritten',
              'Prüfe die Preise für KI-Antworten. Die zu teure Antwort wurde nicht berechnet.',
            ],
            [
              'Connect · Price cap exceeded',
              'Check the AI answer rates. The customer was not charged for the overrun.',
            ],
          ),
      )
    const due = await purchaseChannels.supplyWarnings(tx)
    for (const w of due) {
      logEvent('warn', w.percent ? 'connect.supply_limit_near' : 'connect.supply_limit_missing')
      await enqueueOperator(
        tx,
        db.queue,
        w.operator,
        ['operator:connect-supply', w.month, w.limit, w.percent].join(':'),
        (language) => supplyMail(w, language),
      )
    }
    return due.length
  })
}

export async function warnAgreements(db: Database) {
  return db.process(async (tx) => {
    const due = await purchaseChannels.agreementWarnings(tx)
    for (const a of due) {
      logEvent('warn', 'supplier.contract_ends')
      await enqueueOperator(
        tx,
        db.queue,
        a.operator,
        'operator:agreement:' + a.id + ':' + String(a.days),
        (language) => agreementMail(a, language),
      )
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
      'Prüfe deine Monatsgrenze und das Guthaben beim Anbieter.',
      'Check your monthly limit and your balance with the provider.',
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
      await enqueueOperator(
        tx,
        db.queue,
        operator,
        ['operator:visibility', provider, reason, day].join(':'),
        (language) =>
          noticeMessage(
            language,
            [
              `${label}: ${title[0]} · ${day}`,
              `${label}: ${title[0]} (${reason})`,
              fix[0],
              provider === 'openrouter' && reason === 'provider_limit'
                ? 'Prüfe auch die offenen Käufe und die Verkäufe über Connect.'
                : 'Bis dahin bleiben Fragen der KI-Sichtbarkeit an diesen Anbieter ohne Antwort. Berechnet wird dafür nichts. Diese Mail kommt höchstens einmal je Tag und Grund.',
              day + ' (UTC)',
            ],
            [
              `${label}: ${title[1]} · ${day}`,
              `${label}: ${title[1]} (${reason})`,
              fix[1],
              provider === 'openrouter' && reason === 'provider_limit'
                ? 'Also check outstanding purchases and sales through Connect.'
                : 'Until then this provider answers no AI visibility questions. Nothing is charged. This email arrives at most once per day and reason.',
              day + ' (UTC)',
            ],
          ),
        reason === 'balance' ? 5 : 4,
      )
    }
    return due.length
  })
}
