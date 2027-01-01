import { useTextDraft } from './use-text-draft.ts'
import { shortGoal } from './input-issues.ts'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { agentLimits, type AgentRow } from '@crawlfoundry/contracts/agents'
import { ruleLevel } from '@crawlfoundry/contracts/evidence'
import { PublicPage } from '@crawlfoundry/contracts/keywords'
import { Button, Dialog, Icon, Radio, SuggestField, TextArea } from '@crawlfoundry/ui'
import { useAgents } from './action-api.ts'
import { displayName } from './agents-labels.ts'
import { useOpportunities, useSettled } from './content-api.ts'
import { useAi } from './ai-display.ts'
import { usePage } from './context.ts'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import { useFreeTask } from './free-task.ts'
import type { Translate } from './messages.ts'

const goalLimit = 500
export const addressLimit = 1024
const pathOf = (url: string) => URL.parse(url)?.pathname ?? url

export function websitePage(domain: string, value: string) {
  if (value.length > addressLimit) return ''
  const raw = value.trim()
  const input = raw.startsWith('/') ? 'https://' + domain + raw : raw
  if (!/^https?:\/\/[^/]/i.test(input) || input.includes('@') || !PublicPage.safeParse(input).success)
    return ''
  const url = new URL(input)
  return url.hostname.replace(/^www\./, '') === domain.replace(/^www\./, '') &&
    !url.pathname.startsWith('//') &&
    url.href.length <= addressLimit
    ? url.href
    : ''
}

function firstPageIssue(address: string, url: string, required: boolean, t: Translate) {
  if (url) return undefined
  if (address.length > addressLimit) return t('naLongAddress')
  if (address.trim()) return t('naFirstAddress')
  return required ? t('naFirstPage') : undefined
}

// An impact measurement treats addresses with and without a final slash as one page.
function taskPages(domain: string, first: string, extra: string | undefined, t: Translate) {
  if (extra === undefined) return { pages: first ? [first] : [], problem: undefined }
  const max = agentLimits.impactPages
  const pages = [first]
  if (!first) return { problem: undefined, pages }
  const key = (url: string) => pathOf(url).replace(/\/+$/, '')
  const paths = new Set([key(first)])
  for (const [index, raw] of extra.split('\n').entries()) {
    if (!raw.trim()) continue
    const line = index + 1
    const page = websitePage(domain, raw)
    if (!page) return { problem: t('naPagePath', { line }), pages }
    if (paths.has(key(page))) return { problem: t('naPageRepeat', { line }), pages }
    if (pages.length === max) return { problem: t('naPageLimit', { max }), pages }
    paths.add(key(page))
    pages.push(page)
  }
  return { pages, problem: undefined }
}

// Who can be asked: the two that change the website, and the one the window was opened from.
function makers(team: readonly AgentRow[], site: string, wanted?: string) {
  const here = team.filter(
    ({ state, workspaceId }) => state !== 'removed' && (!workspaceId || workspaceId === site),
  )
  const from = here.find(({ agentId }) => agentId === wanted)
  const usual = (['content_maker', 'technical_maker'] as const).flatMap(
    (type) => here.find((agent) => agent.type === type) ?? [],
  )
  const lead = here.filter(({ type }) => type === 'strategist').slice(0, 1)
  const others = (usual.length ? usual : lead).filter((agent) => agent !== from)
  return [...(from ? [from] : []), ...others].slice(0, 2)
}

// What the website already knows about the page. Nothing is bought or read anew.
function usePageFacts(url: string) {
  const { t, client, site, locale } = usePage()
  const known = site.modules?.includes('content') === true && url !== ''
  const list = useOpportunities({ scope: 'all', path: pathOf(url) || '/', limit: 1 }, known)
  const row = known ? list.data?.items[0] : undefined
  const auditId = site.latest?.auditId
  const pageId = row?.pageId ?? undefined
  const audited = useSiteQuery(
    ['content-insight', auditId, pageId],
    async (signal) => {
      if (!auditId || !pageId) return null
      const found = await client.insights(auditId, { part: 'page', focus: pageId }, signal)
      return found.part === 'page' ? found.page.issues : null
    },
    !!auditId && !!pageId,
  )
  const number = (value: number, digits = 0) =>
    value.toLocaleString(locale, { maximumFractionDigits: digits })
  const period = list.data?.period
  const days = period ? (Date.parse(period.to) - Date.parse(period.from)) / 86_400_000 + 1 : 0
  const issues = audited.data
  const errors = issues?.filter((rule) => ruleLevel(rule) === 'error').length ?? 0
  const open = issues ? issues.length - errors : 0
  const facts: { label: string; value: string; tone?: 'bad' | 'warn' }[] = [
    ...(row?.title ? [{ label: t('naTitle'), value: row.title }] : []),
    ...(row?.keyword ? [{ label: t('naQuery'), value: row.keyword }] : []),
    ...(row && row.clicks !== null
      ? [{ label: days ? t('naClicks', { days }) : t('msClicks'), value: number(row.clicks) }]
      : []),
    ...(row && row.position !== null
      ? [{ label: t('naPosition'), value: number(row.position, 1) }]
      : []),
    ...(issues
      ? [
          {
            label: t('naFindings'),
            value: t('naFindingCount', { errors, others: open }),
            ...(errors ? { tone: 'bad' as const } : open ? { tone: 'warn' as const } : {}),
          },
        ]
      : []),
  ]
  return { facts, reading: known && (list.isPending || (!!pageId && !!auditId && audited.isPending)) }
}

// The page the words of the task are about, and the pages that fit what somebody types.
export function usePages(goal: string, typed: string | undefined) {
  const { site, locale, t } = usePage()
  const { suggest } = useFreeTask()
  const words = useSettled(goal.trim())
  const search = typed?.trim() ?? ''
  // Keep pasted URLs and query parameters out of the suggestion requests.
  const searchable = search.length <= 200 && !/[:?#@\\]|^\/\//.test(search)
  const text = useSettled(searchable ? search : '')
  const listed = site.modules?.includes('content') === true
  const match = (value: string) => async (signal: AbortSignal) => ({
    pages: value ? await suggest(value, signal) : [],
  })
  const guessed = useSiteQuery(['task-page', words], match(words), words.length > 3)
  const named = useSiteQuery(['task-page', text], match(text), !listed && searchable && text.length > 1)
  const list = useOpportunities(
    { scope: 'all', sort: 'clicks', direction: 'desc', limit: 5, ...(text && { search: text }) },
    listed && searchable,
  )
  const entries = listed
    ? (list.data?.items ?? []).flatMap(({ url, clicks }) =>
        url
          ? [
              {
                id: url,
                label: pathOf(url),
                ...(clicks !== null && {
                  detail: t('naPageClicks', { count: clicks, shown: clicks.toLocaleString(locale) }),
                }),
              },
            ]
          : [],
      )
    : (named.data?.pages ?? []).map((url) => ({ id: url, label: pathOf(url) }))
  const searching = listed ? list.isPending : text.length > 1 && named.isPending
  return {
    guess: guessed.data?.pages[0],
    entries: searchable ? entries : [],
    none: searchable && !!text && !searching && !entries.length,
  }
}

function ShortGoal({ shown, id }: { shown: boolean; id: string }) {
  const { t } = usePage()
  return shown ? (
    <p className="sub" id={id} role="status">
      {t('naShortGoal')}
    </p>
  ) : null
}

export function CreateTask({ agent, close }: { agent?: string | undefined; close: () => void }) {
  const { t, site, openSite } = usePage()
  const { create } = useFreeTask()
  const command = useCommand('create-task')
  const agents = useAgents().data?.view?.agents
  const team = makers((useAi() && agents) || [], site.workspaceId, agent)
  const [goal, setGoal, discardGoal] = useTextDraft('task', agent ?? '')
  const [picked, pick] = useState<string>()
  const [typed, type] = useState<string>()
  const [chosen, choose] = useState<string>()
  const { guess, entries, none } = usePages(goal, typed)
  const address = typed ?? picked ?? guess ?? ''
  const url = websitePage(site.domain, address)
  const who = chosen ?? team[0]?.agentId ?? 'self'
  const maker = team.find(({ agentId }) => agentId === who)
  const [extra, changeExtra] = useState<string>()
  const panel = useRef<HTMLElement>(null)
  const hint = useId()
  const editing = extra !== undefined
  const { facts, reading } = usePageFacts(editing ? '' : url)
  useLayoutEffect(() => {
    if (editing) panel.current?.querySelector('textarea')?.focus()
  }, [editing])
  const { pages, problem } = taskPages(site.domain, url, extra, t)
  const firstProblem = firstPageIssue(address, url, editing, t)
  const warning = firstProblem ?? (maker && editing ? t('naOneForAgent') : problem)
  const goalHint = useId()
  const tooShort = shortGoal(goal)
  const ready = !tooShort && !warning && (!editing || pages.length > 1)
  const save = () =>
    command.run(
      () =>
        create({
          goal: goal.trim(),
          rationale: maker ? t('naWhyAgent', { agent: displayName(t, maker) }) : t('naWhySelf'),
          pages,
          evidence: editing
            ? []
            : facts.map(({ label, value }) => ({ label, value: value.slice(0, 300) })),
        }),
      ({ packageId }) => {
        discardGoal()
        close()
        openSite(site, '/action', { task: packageId })
      },
    )
  return (
    <Dialog title={t('naNew')} closeLabel={t('close')} close={() => !command.pending && close()}>
      <form
        className="na"
        onSubmit={(event) => {
          event.preventDefault()
          if (ready) save()
        }}
      >
        <div className="na-form">
          <TextArea
            label={t('naGoal')}
            placeholder={t('naGoalHint')}
            value={goal}
            change={setGoal}
            rows={2}
            maxLength={goalLimit}
            invalid={!!goal && tooShort}
            {...(tooShort && { describedBy: goalHint })}
            required
          />
          <ShortGoal shown={tooShort} id={goalHint} />
          <div className="na-page">
            <span aria-hidden="true">{t('naPage')}</span>
            <SuggestField
              label={t('naPage')}
              placeholder={t('naPageHint')}
              icon="globe"
              maxLength={addressLimit + 1}
              invalid={!!firstProblem}
              {...(firstProblem && { describedBy: hint })}
              value={typed ?? (url ? pathOf(url) : '')}
              change={type}
              suggestions={entries}
              note={none ? t('naPageNone') : undefined}
              pick={(page) => {
                pick(page)
                type(undefined)
              }}
            />
            {!maker && url && !editing && (
              <Button
                variant="link"
                icon="plus"
                onClick={() => {
                  // Keep the first page even when the goal changes and suggests a different one.
                  pick(url)
                  changeExtra('')
                }}
              >
                {t('naAddPage')}
              </Button>
            )}
          </div>
          {team.length > 0 && (
            <fieldset className="na-who">
              <legend>{t('naWho')}</legend>
              <div>
                {team.map((row) => (
                  <Radio
                    key={row.agentId}
                    name="maker"
                    label={displayName(t, row)}
                    checked={who === row.agentId}
                    change={() => choose(row.agentId)}
                  />
                ))}
                <Radio
                  name="maker"
                  label={t('naSelf')}
                  checked={who === 'self'}
                  change={() => choose('self')}
                />
              </div>
            </fieldset>
          )}
        </div>
        {editing ? (
          <section
            className="na-side"
            ref={panel}
            aria-label={t('naMorePages', { domain: site.domain })}
          >
            <TextArea
              label={t('naMorePages', { domain: site.domain })}
              value={extra}
              change={changeExtra}
              rows={3}
              placeholder={t('naPathExample')}
              describedBy={hint}
              invalid={!!problem && !maker}
            />
            <p className="sub" id={hint} role="status">
              {warning ? (
                <strong>{warning}</strong>
              ) : pages.length > 1 ? (
                t('naPagesCount', { count: pages.length, max: agentLimits.impactPages })
              ) : (
                t('naPathHint')
              )}
            </p>
            <div>
              <Button variant="link" onClick={() => changeExtra(undefined)}>
                {t(extra.trim() ? 'naRemovePages' : 'naOnlyFirst')}
              </Button>
            </div>
          </section>
        ) : (
          <section className="na-side" aria-label={t('naAuto')}>
            <h3>{t('naAuto')}</h3>
            {firstProblem ? (
              <p className="sub" id={hint} role="status">
                {firstProblem}
              </p>
            ) : facts.length > 0 ? (
              <dl>
                {facts.map(({ label, value, tone }) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd className={tone}>{value}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="sub">{t(!url ? 'naAutoHint' : reading ? 'loading' : 'naNoFacts')}</p>
            )}
            <p className="na-start">
              <Icon name="shield" />
              {t(maker ? 'naStartHint' : 'naDoneHint')}
            </p>
          </section>
        )}
        {command.problem}
        <div className="actions end">
          <Button disabled={command.pending} onClick={close}>
            {t('cancel')}
          </Button>
          <Button type="submit" variant="primary" icon="plus" disabled={!ready || command.pending}>
            {t('naCreate')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
