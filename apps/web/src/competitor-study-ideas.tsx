import { useState } from 'react'
import type { StudyDetail, StudyIdea, StudyPage } from '@crawlfoundry/contracts/competitor-study'
import type { TaskCreated } from '@crawlfoundry/contracts/task-work'
import { Button, Icon, Panel, SuggestField } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { addressLimit, usePages, websitePage } from './create-task.tsx'
import { useStudyApi } from './competitor-study-api.ts'
import { useStudyRefresh } from './competitor-study-data.ts'
import { useComparisonEntry } from './content-comparison-entry.ts'
import { Facts, PageLink, Share } from './competitor-study-side.tsx'
import { pathOf, useStudyWords } from './competitor-study-words.ts'
import { useCommand } from './feature-state.tsx'
import { useFreeTask } from './free-task.ts'

type Made = Record<string, Pick<TaskCreated, 'status' | 'packageId'>>

// The own page an idea begins with: the one the analysis names, else the counterpart of an example.
const ownPage = ({ target, ownPages, evidence }: StudyIdea, pages: StudyPage[]) =>
  target ??
  ownPages[0] ??
  evidence.map(({ url }) => pages.find((page) => page.url === url)?.ownUrl).find(Boolean) ??
  undefined

export function StudyIdeas({
  detail: { run, result, wordingState },
  pages,
  improve,
}: {
  detail: StudyDetail
  pages: StudyPage[]
  // Undefined without the right to buy.
  improve: (() => void) | undefined
}) {
  const { t } = usePage()
  const words = useStudyWords()
  const [chosen, choose] = useState<string>()
  const [made, note] = useState<Made>({})
  const ideas = result?.ideas ?? []
  const open = ideas.find(({ id }) => id === chosen) ?? ideas[0]
  if (!result || !open)
    return (
      <Panel title={t('cyIdeas')}>
        <p className="cst-nothing cst-none">
          <strong>{t('cyNoIdeas')}</strong>
          <span>{t('cyNoIdeasText', { read: words.count(result?.coverage.read) })}</span>
        </p>
      </Panel>
    )
  const few = ideas.length < 4
  const writing = wordingState === 'pending'
  const taken = ({ id, packageId }: StudyIdea) => made[id]?.packageId ?? packageId
  return (
    <Panel
      title={t('cyIdeas')}
      tools={
        improve && (
          <Button
            variant="ghost"
            icon={writing ? 'loading' : 'edit'}
            disabled={writing}
            onClick={improve}
          >
            {t(writing ? 'cyWordingPending' : 'cyWording')}
          </Button>
        )
      }
    >
      <div className="cst-beside">
        <ol className="cst-ideas">
          {ideas.map((idea, i) => {
            const { title, why } = words.ideaWords(idea, run.scope.host)
            const benefit = words.benefit(idea)
            return (
              <li key={idea.id}>
                <Button
                  variant="row"
                  aria-current={idea === open || undefined}
                  onClick={() => choose(idea.id)}
                >
                  <i className={taken(idea) ? 'done' : undefined}>
                    {taken(idea) ? <Icon name="check" /> : i + 1}
                  </i>
                  <span>
                    <strong>{title}</strong>
                    <small>
                      {t('cyEffortOf', {
                        effort: t(`cyEffort_${idea.effort}`),
                        proof: t(idea.confidence === 'solid' ? 'cySolid' : 'cyHint'),
                      })}
                    </small>
                    {few && <small className="cst-why">{why}</small>}
                  </span>
                  {benefit && (
                    <b title={t('cyBenefitHint', { count: idea.benefit!.keywords })}>{benefit}</b>
                  )}
                </Button>
              </li>
            )
          })}
        </ol>
        {/* Every sheet keeps its room, so nothing moves when another one opens. */}
        <div className="cst-sheets">
          {ideas.map((idea) => (
            <Sheet
              key={idea.id}
              idea={idea}
              own={ownPage(idea, pages)}
              run={run.id}
              host={run.scope.host}
              most={Math.max(1, ...ideas.flatMap(({ evidence }) => evidence.map((e) => e.visits ?? 0)))}
              shown={idea === open}
              made={made[idea.id]}
              note={(result) => note((all) => ({ ...all, [idea.id]: result }))}
            />
          ))}
        </div>
      </div>
    </Panel>
  )
}

function Sheet({
  idea,
  own,
  run,
  host,
  most,
  shown,
  made,
  note,
}: {
  idea: StudyIdea
  own: string | undefined
  run: string
  host: string
  most: number
  shown: boolean
  made: Made[string] | undefined
  note: (made: Made[string]) => void
}) {
  const { t } = usePage()
  const compareQuestion = useComparisonEntry()
  const words = useStudyWords()
  const { title, why, firstStep, check } = words.ideaWords(idea, host)
  const [asking, ask] = useState(false)
  const benefit = words.benefit(idea)
  return (
    <article className="cst-sheet" inert={!shown} data-hidden={!shown || undefined}>
      <div className="cst-text">
        <h3>{title}</h3>
        <p>{why}</p>
      </div>
      <Facts
        items={[
          {
            name: t('cyEffort'),
            value: t(`cyEffort_${idea.effort}`),
            hint: t(`cyEffortHint_${idea.effort}`),
          },
          {
            name: t('cyBenefit'),
            value: benefit ?? '–',
            hint: idea.benefit
              ? t('cyBenefitHint', { count: idea.benefit.keywords })
              : t('cyBenefitNone'),
          },
          {
            name: t('cyProof'),
            value: t(idea.confidence === 'solid' ? 'cySolid' : 'cyHint'),
            hint: t(idea.confidence === 'solid' ? 'cyIdeaSolid' : 'cyIdeaHint'),
          },
        ]}
      />
      <div className="cst-two">
        <div>
          <h4>{t('cyModels')}</h4>
          <ul className="cst-models">
            {idea.evidence.map(({ url, title, visits }) => (
              <li key={url}>
                <PageLink url={url} text={title || pathOf(url)} />
                <Share part={(visits ?? 0) / most} />
                <b title={visits === null ? t('cyStanding_unlisted') : t('cyVisitsEach')}>
                  {words.count(visits)}
                </b>
              </li>
            ))}
          </ul>
        </div>
        {asking && shown ? (
          <Target idea={idea} own={own} run={run} note={note} close={() => ask(false)} />
        ) : (
          <div>
            <h4>{t('cyFirstStep')}</h4>
            <p>{firstStep}</p>
            <h4>{t('cyDoneWhen')}</h4>
            <p>{check}</p>
            <h4>{t('cyFrom')}</h4>
            {idea.target ? (
              <p>
                <PageLink url={idea.target} text={pathOf(idea.target)} />
              </p>
            ) : (
              <p>{t(idea.kind === 'topic' || idea.kind === 'format' ? 'cyFromNew' : 'cyFromOpen')}</p>
            )}
          </div>
        )}
      </div>
      <footer className="cst-bottom">
        <span>{t('cyNoCopy')}</span>
        <span className="actions">
          {compareQuestion && (
            <Button
              variant="ghost"
              icon="compare"
              className="icon-only"
              aria-label={t('cvOpen')}
              title={t('cvOpen')}
              onClick={() => compareQuestion({ phrase: idea.question, own })}
            />
          )}
          {!asking && <Adopt idea={idea} made={made} note={note} ask={() => ask(true)} />}
        </span>
      </footer>
    </article>
  )
}

function useAdopt(note: (made: Made[string]) => void) {
  const { adopt } = useFreeTask()
  const command = useCommand('competitor-study-task')
  const refresh = useStudyRefresh()
  return {
    command,
    save: (load: () => Promise<string>) =>
      command.run(
        async () => adopt(await load()),
        (created) => {
          note(created)
          refresh().catch(() => undefined)
        },
      ),
  }
}

// Turns the strategy into a task, and afterwards leads to it.
function Adopt({
  idea,
  made,
  note,
  ask,
}: {
  idea: StudyIdea
  made: Made[string] | undefined
  note: (made: Made[string]) => void
  ask: () => void
}) {
  const { t, site, href, go } = usePage()
  const { offered } = useFreeTask()
  const { command, save } = useAdopt(note)
  const task = made?.packageId ?? idea.packageId
  if (made?.status === 'dismissed')
    return (
      <Button className="cst-adopt" disabled title={t('cyDismissedHint')}>
        {t('cyDismissed')}
      </Button>
    )
  if (task) {
    const target = { site: site.workspaceId, task }
    return (
      <Button
        className="cst-adopt"
        icon="check"
        href={href('/action', target)}
        onClick={() => go('/action', target)}
      >
        {t('cyOpenTask')}
      </Button>
    )
  }
  // Tasks belong to the Action Center. Without it nobody could open one.
  if (!offered) return null
  const { ref } = idea
  return (
    <>
      {!!command.error && (
        <span className="bad" role="alert">
          {t(errorLabel(command.error))}
        </span>
      )}
      <Button
        className="cst-adopt"
        variant="primary"
        icon={command.pending ? 'loading' : 'plus'}
        disabled={command.pending}
        onClick={() => (ref ? save(() => Promise.resolve(ref)) : ask())}
      >
        {t('cyAdopt')}
      </Button>
    </>
  )
}

// A task needs a page of the own website it begins with. It is chosen where the starting point
// stands, not in another window.
function Target({
  idea,
  own,
  run,
  note,
  close,
}: {
  idea: StudyIdea
  own: string | undefined
  run: string
  note: (made: Made[string]) => void
  close: () => void
}) {
  const { t, site, openSite } = usePage()
  const api = useStudyApi()
  const { command, save } = useAdopt((made) => {
    note(made)
    close()
  })
  const [typed, type] = useState<string>()
  const [picked, pick] = useState<string>()
  const { guess, entries, none } = usePages(idea.question || idea.subject, typed)
  const url = websitePage(site.domain, typed ?? picked ?? own ?? guess ?? '')
  const known = site.modules?.includes('content') === true && !!site.latest
  if (!known)
    return (
      <div className="cst-target">
        <h4>{t('cyPageAsk')}</h4>
        <p>{t('cyNeedAudit')}</p>
        <div className="actions">
          <Button onClick={close}>{t('cancel')}</Button>
          {site.modules?.includes('content') && (
            <Button variant="primary" icon="audit" onClick={() => openSite(site, '/audit')}>
              {t('cyToAudit')}
            </Button>
          )}
        </div>
      </div>
    )
  // The server binds only pages its audit reached.
  const unknown =
    command.error instanceof RequestError && ['conflict', 'not_found'].includes(command.error.code)
  const wrong = unknown ? 'cyPageWrong' : !!command.error && errorLabel(command.error)
  const change = (run: () => void) => {
    command.clear()
    run()
  }
  return (
    <div className="cst-target">
      <h4>{t('cyPageAsk')}</h4>
      <SuggestField
        label={t('cyPageOwn')}
        placeholder={t('cyPagePlaceholder')}
        icon="globe"
        maxLength={addressLimit + 1}
        invalid={unknown}
        disabled={command.pending}
        value={typed ?? (url ? pathOf(url) : '')}
        change={(value) => change(() => type(value))}
        suggestions={entries}
        note={none ? t('naPageNone') : undefined}
        pick={(page) =>
          change(() => {
            pick(page)
            type(undefined)
          })
        }
      />
      <p className={wrong ? 'bad' : 'sub'} role={wrong ? 'alert' : undefined}>
        {t(wrong || 'cyPageHint')}
      </p>
      <div className="actions">
        <Button disabled={command.pending} onClick={close}>
          {t('cancel')}
        </Button>
        <Button
          variant="primary"
          icon={command.pending ? 'loading' : 'plus'}
          disabled={command.pending || !url}
          onClick={() =>
            save(async () => {
              const { ref } = await api.target({ id: run, idea: idea.id, page: url })
              if (!ref) throw new RequestError('proxy')
              return ref
            })
          }
        >
          {t('cyPageTake')}
        </Button>
      </div>
    </div>
  )
}
