import type { Sample } from '../displays.ts'
import { frame } from './purchase.ts'

const id = (n: number) => `e3000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const at = '2026-12-23T14:20:00.000Z'
const site = 'https://laufschuhe-profi.example'
const answered = (data: object, more?: object) => ({
  ...frame,
  data,
  ...{ asOf: at, source: 'mixed', ...more },
  link: 'https://app.example/o/nordlicht/w/laufschuhe-profi/action-center/41',
})
const task = {
  ...{ id: id(1), number: 41, title: 'Titel der Laufschuh-Seiten schärfen', subject: null },
  ...{ source: 'free', pages: [`${site}/laufschuhe/breite-fuesse`], by: 'person', priority: 'high' },
  ...{ status: 'approval', changedAt: at },
}
const result = {
  ...{ id: id(2), kind: 'instruction', state: 'ready', createdAt: at, approvedAt: null, mine: true },
  summary:
    'Drei Titel nennen jetzt zuerst das Suchwort und bleiben unter 60 Zeichen. Die Beschreibung der Seite für breite Füße fehlte und ist neu.',
}
const brief = {
  task,
  goal: 'Die drei wichtigsten Laufschuh-Seiten sollen in der Suche öfter angeklickt werden',
  rationale: 'Die Seiten stehen auf den Plätzen 4 bis 8, werden aber seltener angeklickt als üblich.',
  ...{ finding: null, recheck: null },
  evidence: [
    { label: 'Klickrate', value: '1,9 %', url: null, observedAt: at },
    { label: 'Impressionen in 28 Tagen', value: 38_400, url: null, observedAt: at },
  ],
  affected: [
    {
      group: 'Titel',
      items: [
        {
          target: `${site}/laufschuhe/breite-fuesse`,
          before: 'Breite Füße | Laufschuhe Profi | Dein Laufladen in Hamburg seit 1998',
          after: 'Laufschuhe für breite Füße: 24 Modelle im Test',
        },
        {
          target: `${site}/laufschuhe/damen`,
          before: 'Damen | Laufschuhe Profi',
          after: 'Laufschuhe für Damen mit Anprobe in Hamburg',
        },
      ],
      total: 3,
    },
    {
      group: 'Beschreibung',
      items: [
        {
          target: `${site}/laufschuhe/breite-fuesse`,
          before: null,
          after:
            'Welche Laufschuhe vorne genug Platz lassen, zeigt unser Vergleich mit gemessener Weite.',
        },
      ],
      total: 1,
    },
    {
      group: 'Vorlagen',
      items: [{ target: 'templates/kategorie.html', before: null, after: null }],
      total: 1,
    },
  ],
  acceptance: ['Jeder Titel nennt das Suchwort am Anfang.', 'Kein Titel ist länger als 60 Zeichen.'],
  constraints: ['Preise nicht nennen.'],
  knowledge: [],
  instructions: [],
  writtenBy: null,
  proposed: null,
  previous: null,
  requestedBy: { kind: 'user', mine: true },
  ...{ assignee: null, company: null, links: [], briefVersion: 2, claim: null, questions: [] },
  ...{ result, removed: null, next: null, lastStep: 9 },
}
const step = (n: number, by: string, kind: string, text: string) => ({
  ...{ step: n, at, by, kind, text, program: by === 'connection' ? 'Claude Code' : null },
  ...{ result: null, replyTo: null, options: null },
})
const tool = 'actions_get'
export const cases: Record<string, Sample> = {
  freigabe: { tool, input: { taskId: '41' }, answered: answered(brief) },
  frage: {
    tool,
    input: { view: 'brief', taskId: '41' },
    answered: answered({
      ...brief,
      task: { ...task, status: 'question' },
      ...{ affected: [], result: null, evidence: [], constraints: [] },
      questions: [
        { step: 6, text: 'Sollen die Titel den Ort Hamburg nennen oder für ganz Deutschland gelten?' },
      ],
      instructions: [{ text: 'Bitte die Marke immer am Ende nennen.', at, by: 'person', program: null }],
    }),
  },
  freigegeben: {
    tool,
    input: { taskId: '41' },
    answered: answered({
      ...brief,
      task: { ...task, status: 'waiting' },
      ...{ affected: brief.affected.slice(0, 1), evidence: [], constraints: [], rationale: null },
      result: { ...result, kind: 'pull_request', state: 'approved', approvedAt: at },
    }),
  },
  weg: {
    tool,
    input: { view: 'change', taskId: '41' },
    answered: answered({
      ...{ task: id(1), summary: result.summary, stage: 'not_live', reason: 'cache' },
      ...{ waitsForPerson: true, mergedAt: at, liveAt: null, next: null },
      pullRequest: 'https://github.com/nordlicht/laufschuhe-profi/pull/128',
    }),
  },
  online: {
    tool,
    input: { view: 'change', taskId: '41' },
    answered: answered({
      ...{ task: id(1), summary: result.summary, stage: 'live', reason: null },
      ...{ waitsForPerson: false, mergedAt: at, liveAt: at },
      pullRequest: 'https://github.com/nordlicht/laufschuhe-profi/pull/128',
      next: {
        step: 'place_key_file',
        addresses: [`${site}/laufschuhe/breite-fuesse`, `${site}/laufschuhe/damen`],
      },
    }),
  },
  ergebnisse: {
    tool,
    input: { view: 'results', taskId: '41' },
    answered: answered({
      items: [
        result,
        { ...result, id: id(3), state: 'superseded', summary: 'Erster Entwurf mit zwei Titeln.' },
      ],
    }),
  },
  verlauf: {
    tool,
    input: { view: 'events', taskId: '41' },
    answered: answered({
      items: [
        step(7, 'connection', 'claimed', 'Aufgabe angenommen.'),
        step(8, 'person', 'instructed', 'Bitte die Marke immer am Ende nennen.'),
        step(9, 'connection', 'handedBack', result.summary),
      ],
      lastStep: 9,
    }),
  },
  text: {
    tool,
    input: { view: 'project' },
    answered: answered({ repository: null }, { asOf: null }),
  },
}
export const answers = ({ view, action }: Record<string, unknown>) =>
  action === 'instruct'
    ? { ...frame, data: { task: id(1), number: 41, briefVersion: 3 } }
    : (Object.values(cases).find(({ input }) => input?.view === view)?.answered ?? {})
