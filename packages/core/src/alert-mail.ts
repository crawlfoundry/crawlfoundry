import type { mail } from '@crawlfoundry/database'
import { appPaths, appUrl } from './addresses.ts'
import type { NotificationEvent } from '@crawlfoundry/contracts/automation'

const messages = {
  de: {
    alert: 'Alarm',
    digest: 'Zusammenfassung',
    finished: 'Auftrag abgeschlossen',
    failed: 'Auftrag fehlgeschlagen',
    threshold_reached: 'Grenzwert erreicht',
    budget_low: 'Budget knapp',
    count: 'Anzahl',
    schedule: 'Zeitplan',
    rest: (count: number) => '… und ' + count + ' weitere Meldungen in Crawl Foundry.',
    stop: 'Du kannst Alarme in deinem Konto abbestellen.',
  },
  en: {
    alert: 'Alert',
    digest: 'Summary',
    finished: 'Job complete',
    failed: 'Job failed',
    threshold_reached: 'Threshold reached',
    budget_low: 'Budget low',
    count: 'Count',
    schedule: 'Schedule',
    rest: (count: number) => '… and ' + count + ' more notifications in Crawl Foundry.',
    stop: 'You can turn off alerts in your account.',
  },
} as const

export function detailedAlert(data: NonNullable<mail.Claim['alert']>) {
  const words = messages[data.language]
  const title =
    data.template === 'alert' ? data.entries[0]!.title : words.digest + ' (' + data.count + ')'
  const lines: string[] = []
  let length = 0
  for (const entry of data.entries) {
    const heading = entry.title.startsWith(entry.name + ':')
      ? entry.title
      : entry.name + ' · ' + entry.title
    const line =
      data.template === 'alert'
        ? entry.message + '\n\nWebsite: ' + data.domain + '\n' + words.schedule + ': ' + entry.name
        : '[' + data.domain + '] ' + heading + '\n' + entry.message
    length += line.length + 2
    if (length > 90_000) break
    lines.push(line)
  }
  if (lines.length < data.count) lines.push(words.rest(data.count - lines.length))
  if (data.origin) lines.push(appUrl(data.origin, appPaths.dashboard()))
  lines.push(words.stop)
  return [title.replace(/[\r\n]/g, ' '), lines.join('\n\n')] as const
}

export function alertCopy(
  language: 'de' | 'en',
  template: 'alert' | 'digest',
  data: { type: NotificationEvent; domain: string; count: number },
) {
  const words = messages[language]
  return [
    words[template],
    [words[data.type], data.domain, words.count + ' ' + data.count].join(' · '),
  ] as const
}
