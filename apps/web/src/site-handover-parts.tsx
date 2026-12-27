import './programs.css'
import './site-handover.css'
import { useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { Organization } from '@crawlfoundry/contracts/organization'
import type {
  HandoverCommand,
  HandoverEntry,
  HandoverResult,
  HandoverScope,
} from '@crawlfoundry/contracts/site-transfer'
import { Icon, type SymbolName } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { useSessionPage } from './context.ts'
import { useDeadlines } from './evidence.tsx'
import type { Label, Locale, Translate } from './messages.ts'
import { orgApi } from './organization-api.ts'

const orgKey = (org: Organization | undefined) => [
  org?.organizationId,
  org?.accessRevision,
  org?.revision,
]

// Open handovers of an organization, both directions. The other side acts at any time, so an
// open one is read again until it is over.
export function useHandovers(org: Organization | undefined, wanted = true): HandoverEntry[] {
  const { data, generation } = useSessionPage()
  const query = useQuery({
    queryKey: ['handovers', generation, ...orgKey(org)],
    queryFn: async ({ signal }) => {
      if (!org) throw new RequestError('not_found')
      const result = await orgApi(data.identity.session, org).handover({ action: 'list' }, signal)
      if (result.action !== 'list') throw new RequestError('proxy')
      return result.items
    },
    enabled: wanted && org?.role === 'owner' && !org.archived,
    // The organization changes with every step of a handover. Its list stays meanwhile.
    placeholderData: (before, previous) =>
      previous?.queryKey[2] === org?.organizationId ? before : undefined,
    refetchInterval: ({ state }) => (state.data?.length ? 5000 : false),
    retry: false,
    gcTime: 0,
  })
  const items = query.data ?? []
  const now = useDeadlines(items.map((item) => item.expiresAt))
  return items.filter((item) => item.expiresAt > now)
}

// What moves, what ends and what stays, read again while a job holds it up.
export function useHandoverCheck(
  org: Organization,
  workspaceId: HandoverScope['workspaceId'],
  on: boolean,
) {
  const { data, generation } = useSessionPage()
  return useQuery({
    queryKey: ['handover-check', generation, workspaceId, ...orgKey(org)],
    queryFn: async ({ signal }) => {
      const result = await orgApi(data.identity.session, org).handover(
        { action: 'check', workspaceId },
        signal,
      )
      if (result.action !== 'check') throw new RequestError('proxy')
      return result
    },
    enabled: on,
    placeholderData: (before) => before,
    refetchInterval: ({ state }) => (state.data?.blockers.length ? 5000 : false),
    retry: false,
    gcTime: 0,
  })
}

type Change = HandoverCommand['change']
// One step of a handover. The window stays and names the reason when the server refuses.
export function useHandoverStep(problems: Partial<Record<RequestError['code'], Label>> = {}) {
  const { data, feed } = useSessionPage()
  const queries = useQueryClient()
  const [busy, working] = useState(false)
  const [problem, warn] = useState<Label>()
  async function send(
    prepare: () => Promise<{ org: Organization; change: Change }>,
    done: (result: HandoverResult) => void,
  ) {
    working(true)
    warn(undefined)
    try {
      const { org, change } = await prepare()
      const step = async () => done(await orgApi(data.identity.session, org).handover(change))
      // Looking at a code changes nothing.
      await (change.action === 'inspect' ? step() : feed.own(step))
    } catch (error) {
      if (error instanceof RequestError && error.code === 'unauthorized') {
        feed.fail(error)
        return
      }
      warn((error instanceof RequestError && problems[error.code]) || errorLabel(error))
      feed.refresh()
    } finally {
      working(false)
      queries
        .invalidateQueries({ predicate: ({ queryKey: [name] }) => String(name).startsWith('handover') })
        .catch(() => undefined)
    }
  }
  return {
    busy,
    problem,
    dismiss: () => warn(undefined),
    run: (org: Organization, change: Change, done: (result: HandoverResult) => void) => {
      if (!busy) send(() => Promise.resolve({ org, change }), done).catch(feed.fail)
    },
    // For a step that first needs something else, such as a new client.
    after: (
      prepare: () => Promise<{ org: Organization; change: Change }>,
      done: (result: HandoverResult) => void,
    ) => {
      if (!busy) send(prepare, done).catch(feed.fail)
    },
  }
}

export type Fact = {
  icon: SymbolName
  tone?: 'good' | 'warn' | 'bad'
  title: string
  text: ReactNode
}
export function HandoverFacts({ facts }: { facts: Fact[] }) {
  return (
    <ul className="handover-facts">
      {facts.map(({ icon, tone, title, text }) => (
        <li key={title} data-tone={tone}>
          <Icon name={icon} />
          <div>
            <strong>{title}</strong>
            <span className="sub">{text}</span>
          </div>
        </li>
      ))}
    </ul>
  )
}

const counted = [
  ['keywords', 'hoKeywords'],
  ['rankings', 'hoRankings'],
  ['metrics', 'hoMetrics'],
  ['audits', 'hoAudits'],
] as const
const left = {
  documents: 'hoDocuments',
  tasks: 'hoTasks',
  purchased: 'hoPurchased',
  audits: 'hoOwnAudits',
} as const satisfies Record<HandoverScope['stays'][number], Label>
export const movesText = ({ inventory }: HandoverScope, t: Translate, locale: Locale) => {
  const parts = counted.flatMap(([key, label]) =>
    inventory[key] ? [t(label, { count: inventory[key] })] : [],
  )
  return parts.length ? new Intl.ListFormat(locale).format(parts) : t('hoBasics')
}
export const staysText = ({ stays }: HandoverScope, t: Translate, locale: Locale) =>
  new Intl.ListFormat(locale).format(stays.map((key) => t(left[key])))

const initial = (name: string) => (Array.from(name.trim())[0] ?? '?').toUpperCase()
// Both organizations with the line between them. The far one is unknown until it accepted.
export function Pair({ from, to, waiting }: { from: string; to: string | undefined; waiting: boolean }) {
  const { t } = useSessionPage()
  return (
    <div className="handover-pair">
      <span>
        <i className="site-mark teal" aria-hidden="true">
          {initial(from)}
        </i>
        <strong>{from}</strong>
      </span>
      <span className="va-wire" data-state={waiting ? 'waiting' : 'open'} aria-hidden="true">
        <span className="va-cable" />
      </span>
      <span>
        <i className="site-mark neutral" aria-hidden="true">
          {to ? initial(to) : '?'}
        </i>
        <strong>{to ?? t('hoReceiver')}</strong>
      </span>
    </div>
  )
}
