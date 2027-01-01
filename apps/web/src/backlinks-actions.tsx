import { useEffect, useMemo, useRef, useState } from 'react'
import type { BacklinkPackagePrice, LinkFlag } from '@crawlfoundry/contracts/backlinks'
import type { LinkCheckRow } from '@crawlfoundry/contracts/link-checks'
import { Button, Icon } from '@crawlfoundry/ui'
import { CreateTask, TaskCreated } from '@crawlfoundry/contracts/task-work'
import { actionClient } from './action-client.ts'
import { read } from './api.ts'
import { usePage } from './context.ts'
import { linkId, pathOf } from './backlinks-rows.tsx'
import { longDay, useBacklinks, type BacklinkTarget } from './backlinks-state.ts'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import { ToastLine } from './keyword-discovery-buy.tsx'

// What a person does with links: remember, look whether they still stand, turn into a task.

// The latest checks of the domain. Newer ones win.
const rowsPerCheck = 500
export type Verdict = Pick<LinkCheckRow, 'state' | 'changes' | 'status' | 'checkedAt' | 'reason'>

function useVerdicts({ domain, at }: BacklinkTarget) {
  const api = useBacklinks()
  const query = useSiteQuery(
    ['backlinks-verdicts', domain],
    async (signal) => {
      const { checks } = await api.verifications(signal)
      return Promise.all(
        checks
          .filter((check) => check.domain === domain)
          .map(({ id }) => api.verification({ id, limit: rowsPerCheck }, signal)),
      )
    },
    !at,
    (found) => found.some(({ check }) => check.state === 'running'),
  )
  const verdicts = useMemo(() => {
    const map = new Map<string, Verdict>()
    for (const { check, rows } of query.data ?? []) {
      for (const row of rows) {
        const key = linkId(row)
        const latest = map.get(key)
        if (!row.state && check.state !== 'running') continue
        if (!latest || (latest.checkedAt && row.checkedAt && row.checkedAt > latest.checkedAt))
          map.set(key, row)
      }
    }
    return map
  }, [query.data])
  const again = () => {
    query.refetch().catch(() => undefined)
  }
  return { verdicts, refetch: again }
}

const verdictText = {
  present: ['lnStands', 'ln-good'],
  changed: ['lnChanged', 'ln-warn'],
  gone: ['lnGone', 'ln-bad'],
  unreachable: ['lnUnreachable', 'sub'],
} as const
const reasons = {
  denied: 'lnDenied',
  robots: 'lnDenied',
  unreachable: 'lnNoAnswer',
  oversize: 'lnTooLarge',
  interrupted: 'lnInterrupted',
  unsupported: 'lnUnsupported',
  busy: 'lnBusy',
  dns: 'lnNoAnswer',
  redirect: 'lnRedirectFailed',
  address: 'lnBadAddress',
  incomplete: 'lnIncomplete',
  status: 'lnPageError',
} as const
const changeText = {
  target: 'lnChangedTarget',
  anchor: 'lnChangedAnchor',
  follow: 'lnChangedFollow',
} as const

export function VerdictCell({
  verdict,
  check,
  pending,
}: {
  verdict: Verdict | undefined
  // Left out for people who only read.
  check?: (() => void) | undefined
  pending: boolean
}) {
  const { t, locale } = usePage()
  if (verdict && !verdict.state)
    return (
      <span className="ln-verdict sub">
        <Icon name="loading" />
        {t('lnChecking')}
      </span>
    )
  if (verdict?.state) {
    const [label, tone] = verdictText[verdict.state]
    const day =
      verdict.checkedAt && longDay(new Date(verdict.checkedAt).toISOString().slice(0, 10), locale)
    const unreachable = verdict.state === 'unreachable'
    const why =
      unreachable &&
      (verdict.reason
        ? t(reasons[verdict.reason])
        : verdict.status && t('lnAnswered', { status: verdict.status }))
    const title = [
      t(label),
      verdict.status && verdict.reason && t('lnAnswered', { status: verdict.status }),
      day && t('lnCheckedOn', { date: day }),
      ...verdict.changes.map((change) => t(changeText[change])),
      why,
    ]
      .filter(Boolean)
      .join('. ')
    return (
      <span className={'ln-verdict ' + tone} title={title}>
        {unreachable && check ? (
          <span className="ln-two">
            <small>{why || t(label)}</small>
            <Button variant="link" disabled={pending} onClick={check}>
              {t('lnRecheck')}
            </Button>
          </span>
        ) : (
          why || t(label)
        )}
      </span>
    )
  }
  if (!check) return <span className="bl2-nil">–</span>
  return (
    <Button variant="link" disabled={pending} title={t('lnCheckHint')} onClick={check}>
      {t('lnCheckOne')}
    </Button>
  )
}

export const canRedirect = (status: number | null) => status === 404 || status === 410
const pageTasks = {
  redirect: ['redirect:', 'lnGoalRedirect', 'lnWhyRedirect'],
  check: ['check:', 'lnGoalCheck', 'lnWhyCheck'],
  links: ['backlink:', 'lnGoalLinks', 'lnWhyLinks'],
} as const
export type PageTask = {
  url: string
  broken: boolean
  links: number | null
  status: number | null
  clicks: number | null
  position: number | null
  // The own page that fits instead of a missing one.
  redirectTo?: string | undefined
}
function usePageTask() {
  const { t, locale, data, site } = usePage()
  const { send } = actionClient(data.identity.session, site, undefined, () => Promise.resolve())
  return async ({ url, broken, links, status, clicks, position, redirectTo }: PageTask) => {
    const path = pathOf(url)
    const redirect = canRedirect(status)
    const [prefix, goal, why] = pageTasks[redirect ? 'redirect' : broken ? 'check' : 'links']
    const subject = prefix + path
    const stated = (label: string, value: number | null) =>
      value === null ? [] : [{ label, value: value.toLocaleString(locale) }]
    const body = CreateTask.parse({
      from: 'free',
      task: {
        ...(/^\S{1,200}$/u.test(path) && { subject }),
        goal: t(goal, { path }).slice(0, 500),
        rationale: t(why),
        pages: url.length <= 1024 ? [url] : [],
        evidence: [
          ...stated(t('b2Links'), links),
          ...stated(t('lnAnswer'), status),
          ...stated(t('lnClicks'), clicks),
          ...stated(t('lnPosition'), position),
          ...(redirect && redirectTo
            ? [{ label: t('lnProposal'), value: pathOf(redirectTo).slice(0, 200) }]
            : []),
        ],
      },
    })
    return read(
      send('/workspaces/' + site.workspaceId + '/tasks', { method: 'POST', body }),
      TaskCreated,
    )
  }
}

export const taskLimit = 20
export function useLinkActions(target: BacklinkTarget, changed: () => void) {
  const { t, site } = usePage()
  const openPageTask = usePageTask()
  const api = useBacklinks()
  const marking = useCommand('backlinks-mark')
  const checking = useCommand('backlinks-verify')
  const tasking = useCommand('backlinks-task')
  const { verdicts, refetch } = useVerdicts(target)
  const [text, say] = useState<string>()
  // Marks, checks and tasks belong to the own links as they are now.
  const may = site.canStart === true && !target.at
  const checked = ({ count, total }: { count: number; total: number }) => {
    say(
      !count
        ? t('lnNoneToCheck')
        : total > count
          ? t('lnCheckPart', { count, total })
          : t('lnCheckStarted', { count }),
    )
    refetch()
  }
  const check = async (links: { from: string; to: string }[], total = links.length) => {
    const list = links.slice(0, rowsPerCheck).map(({ from, to }) => ({ from, to }))
    if (list.length)
      await api.verify({
        domain: target.domain,
        ...(target.part && { target: target.part }),
        selection: { kind: 'links', links: list },
      })
    return { count: list.length, total }
  }
  const opened = (tasks: { status: TaskCreated['status'] }[]) => {
    const fresh = tasks.filter(({ status }) => status === 'created').length
    say(fresh ? t('lnTasked', { count: fresh }) : t('lnTaskKnown', { count: tasks.length }))
  }
  return {
    ...{ may, verdicts, checking: checking.pending },
    marks: may && target.own,
    tasks: may && target.own && site.modules?.includes('agents') === true,
    mark: (domains: string[], flag: LinkFlag | null) =>
      marking.run(
        () => api.mark({ domains, flag }),
        () => {
          say(
            t(flag === 'important' ? 'lnMarked' : flag === 'ignored' ? 'lnIgnored' : 'lnUnmarked', {
              count: domains.length,
            }),
          )
          changed()
        },
      ),
    verify: (links: { from: string; to: string }[]) => checking.run(() => check(links), checked),
    // The saved links of whole domains, as many as one check takes.
    verifyDomains: (domains: string[]) =>
      checking.run(async () => {
        const links: { from: string; to: string }[] = []
        let total = 0
        for (const referrer of domains) {
          const found = await api.table({
            ...{ domain: target.domain, span: target.span, table: 'links', referrer, size: 100 },
            ...(target.part && { target: target.part }),
          })
          if (found.table === 'links') {
            total += found.total
            links.push(...found.rows.filter((row) => row.state !== 'lost' && !row.fromCut))
          }
          if (links.length >= rowsPerCheck) break
        }
        return check(links, total)
      }, checked),
    task: (domains: string[], kind: 'gaps' | 'lost', done?: (keys: string[]) => void) =>
      tasking.run(
        () => (kind === 'lost' ? api.lostTasks : api.gapTasks)(domains.slice(0, taskLimit)),
        (tasks) => {
          opened(tasks)
          done?.(tasks.filter(({ status }) => status === 'created').map(({ domain }) => domain))
        },
      ),
    pageTasks: (pages: PageTask[], done?: (keys: string[]) => void) =>
      tasking.run(
        async () => {
          const tasks: TaskCreated[] = []
          for (const page of pages.slice(0, taskLimit)) {
            const task = await openPageTask(page)
            tasks.push(task)
            if (task.status === 'created') done?.([page.url])
          }
          return tasks
        },
        (tasks) => {
          opened(tasks)
        },
      ),
    tasking: tasking.pending,
    say,
    problem: marking.problem ?? checking.problem ?? tasking.problem,
    toast: text !== undefined && <ToastLine toast={{ text }} close={() => say(undefined)} />,
  }
}
export type LinkActions = ReturnType<typeof useLinkActions>

// ---------------------------------------------------------------- prices of single links

type Awaited = { id: string; running: boolean; state: BacklinkPackagePrice['state'] }
export const packageParts = (packages: BacklinkPackagePrice[] = []): Awaited[] =>
  packages.flatMap(({ parts }) =>
    parts.map(({ domain, module, running, state }) => ({ id: domain + ' ' + module, running, state })),
  )
// Reads the lists again once one arrived. A quick supplier delivers before any read saw the
// order running, so a list that became fresh counts as well.
export function useArrived(lists: Awaited[] | undefined, arrived: () => void) {
  const before = useRef<Awaited[]>([])
  useEffect(() => {
    if (!lists) return
    const landed = before.current.some((was) => {
      const now = lists.find(({ id }) => id === was.id)
      return was.running ? !now?.running : was.state !== 'fresh' && now?.state === 'fresh'
    })
    before.current = lists
    if (landed) arrived()
  }, [JSON.stringify(lists)])
}

// What the links of domains without any would cost, and which are on their way. A domain whose
// links arrived leaves that list, then the rows are read again.
export function useReferrerPrices(
  target: BacklinkTarget,
  domains: string[],
  canBuy: boolean,
  arrived: () => void,
) {
  const api = useBacklinks()
  const wanted = domains.slice(0, 100)
  const query = useSiteQuery(
    ['backlinks-link-prices', target.domain, { wanted }],
    (signal) => api.linkPrices(target.domain, wanted, signal),
    canBuy && !target.at && !target.part && wanted.length > 0,
    (data) => data.rows.some((row) => row.running),
  )
  useArrived(
    query.data?.rows.map(({ referrer, running, state }) => ({ id: referrer, running, state })),
    arrived,
  )
  return {
    canBuy: query.data?.canBuy === true,
    of: (domain: string) => query.data?.rows.find((row) => row.referrer === domain),
    refetch: () => {
      query.refetch().catch(() => undefined)
    },
  }
}
export type ReferrerCosts = ReturnType<typeof useReferrerPrices>
