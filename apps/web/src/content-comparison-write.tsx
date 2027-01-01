import { useRef, useState } from 'react'
import type { ComparisonView, Entries, Result, Topic } from '@crawlfoundry/contracts/content-comparison'
import { comparisonLimits, type Draft } from '@crawlfoundry/contracts/content-comparison'
import { Button, Dialog, Field } from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { useContentRights } from './content-actions.ts'
import { useComparisonRoute } from './content-comparison-api.ts'
import {
  aiWanted,
  draftText,
  filledEntries,
  gapsOf,
  outline,
  ownSource,
  quoteOf,
  rivals,
  sameEntries,
  standing,
} from './content-comparison-data.ts'
import { levelLook, Passage } from './content-comparison-gaps.tsx'
import { keepsText, openText } from './content-match.tsx'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { useDraftKey } from './knowledge-source.ts'
import { CopyButton } from './program-copy.tsx'
import { areaOpen } from './site-areas.ts'
import { Said } from './source-parts.tsx'

// What somebody adds to the paragraphs. It is stored when a field is left and before the text is
// used anywhere. One write waits for the other, so an older value never wins.
export function useEntries(view: ComparisonView) {
  const route = useComparisonRoute()
  const [values, set] = useState<Entries>(view.entries)
  const [failed, fail] = useState<unknown>()
  const now = useRef(values)
  const stored = useRef(view.entries)
  const line = useRef<Promise<unknown>>(Promise.resolve())
  function save() {
    const write = line.current.then(async () => {
      const entries = filledEntries(now.current)
      if (sameEntries(entries, stored.current)) return
      await route.fill({ id: view.id, entries })
      stored.current = entries
      route.refresh().catch(() => undefined)
    })
    line.current = write.catch(() => undefined)
    return write
  }
  return {
    values,
    failed,
    save,
    set: (gap: string, value: string) => {
      now.current = { ...now.current, [gap]: value }
      set(now.current)
    },
    keep: () => {
      save().then(() => fail(undefined), fail)
    },
  }
}
type EntryStore = ReturnType<typeof useEntries>
type Props = { view: ComparisonView; result: Result; entries: EntryStore }

// Without AI nobody gets a text an AI wrote. The question and the field for the answer stay.
function useDrafts(result: Result): Draft[] {
  const { data } = usePage()
  const wanted = aiWanted(data)
  return wanted
    ? result.drafts
    : result.drafts.map((draft) => ({
        ...draft,
        parts: [{ gap: draft.topic, label: questionOf(result, draft.topic) }],
      }))
}
const questionOf = ({ topics }: Result, id: string) =>
  topics.find((topic) => topic.id === id)?.question ?? id

export function Write({ view, result, entries }: Props) {
  const { t, site } = usePage()
  const drafts = useDrafts(result)
  const own = ownSource(result)
  const { mentioned, answered, unread } = standing(result)
  const others = rivals(result, site.domain)
  if (!result.topics.length) return <p className="cv-say">{t('cvWantNoneText')}</p>
  if (!own)
    return (
      <ol className="cv-write">
        {result.topics.map((topic) => {
          const source = others.find(({ id }) => quoteOf(topic, id))
          return (
            <li key={topic.id}>
              <h3>{topic.question}</h3>
              {source && (
                <Passage topic={topic} source={source} who={t('cvSoThere', { host: source.host })} />
              )}
            </li>
          )
        })}
      </ol>
    )
  const rows = drafts.flatMap((draft) => {
    const topic = result.topics.find(({ id }) => id === draft.topic)
    return topic ? [{ draft, topic }] : []
  })
  if (!rows.length && !mentioned.length)
    return unread.length === result.topics.length ? (
      <p className="cv-say">{t('cvWriteUnreadText')}</p>
    ) : (
      <ol className="cv-write">
        {answered.map((topic) => (
          <li key={topic.id}>
            <h3>{topic.question}</h3>
            <Passage own topic={topic} source={own} who={t('cvOwnPage')} />
            <b className={levelLook.answered}>{t('cvLevel_answered')}</b>
          </li>
        ))}
      </ol>
    )
  return (
    <>
      <ol className="cv-write">
        {rows.map(({ draft, topic }) => (
          <Paragraph key={topic.id} {...{ view, draft, topic, entries }} />
        ))}
        {mentioned.map((topic) => (
          <li key={topic.id}>
            <h3>{topic.question}</h3>
            <Passage own topic={topic} source={own} who={t('cvOwnPage')} />
            <b className={levelLook.mentioned} title={t('cvLevelTip_mentioned')}>
              {t('cvLevel_mentioned')}
            </b>
          </li>
        ))}
      </ol>
      {entries.failed !== undefined && (
        <Said
          tone="bad"
          action={
            <Button variant="link" onClick={entries.keep}>
              {t('retry')}
            </Button>
          }
        >
          {t(errorLabel(entries.failed))}
        </Said>
      )}
    </>
  )
}

// One paragraph to take over. What only the website's owner knows is a field inside it.
function Paragraph({
  view,
  draft,
  topic,
  entries,
}: {
  view: ComparisonView
  draft: Draft
  topic: Topic
  entries: EntryStore
}) {
  const { t, site, href, openSite } = usePage()
  const { writes, tasks } = useContentRights()
  const route = useComparisonRoute()
  const command = useCommand('content-comparison-task')
  const [made, make] = useState<string>()
  const [hint, tell] = useState(false)
  const row = useRef<HTMLLIElement>(null)
  const missing = gapsOf(draft, entries.values)
  const link = made ? { task: made } : undefined
  function start() {
    if (missing.length) {
      tell(true)
      row.current?.querySelector<HTMLInputElement>('[data-empty] input')?.focus()
      return
    }
    command.run(
      async () => {
        await entries.save()
        return route.task({ id: view.id, topic: topic.id })
      },
      ({ packageId }) => make(packageId),
    )
  }
  return (
    <li ref={row}>
      <h3>{topic.question}</h3>
      <p className="cv-text">
        {draft.parts.map((part, i) => {
          if ('text' in part) return <span key={i}>{part.text}</span>
          if ('fact' in part)
            return (
              <mark key={i} title={t(typeof part.fact === 'string' ? 'cvFactKnowledge' : 'cvFactTip')}>
                {part.value}
              </mark>
            )
          const value = entries.values[part.gap] ?? ''
          if (!writes)
            return (
              <mark key={i} data-open={!value || undefined}>
                {value || '[' + t('cvDraftGap') + ']'}
              </mark>
            )
          return (
            <span
              key={i}
              className="cv-blank"
              title={t('cvGapTip')}
              data-empty={!value.trim() || undefined}
              onBlur={entries.keep}
            >
              <Field
                type="text"
                hiddenLabel
                label={t('cvGap') + ': ' + topic.question}
                placeholder={t('cvGap')}
                maxLength={comparisonLimits.value}
                value={value}
                change={(next) => entries.set(part.gap, next)}
              />
            </span>
          )
        })}
      </p>
      <div className="cv-do">
        <CopyButton
          t={t}
          label="cvCopy"
          about={topic.question}
          text={draftText(draft, entries.values)}
        />
        {link ? (
          <Button
            icon="done"
            href={href('/action', { ...link, site: site.workspaceId })}
            onClick={() => openSite(site, '/action', link)}
          >
            {t('cvTaskOpen')}
          </Button>
        ) : (
          tasks && (
            <Button
              icon={command.pending ? 'loading' : 'plus'}
              title={t('cvTaskTip')}
              disabled={command.pending}
              onClick={start}
            >
              {t('cvTask')}
            </Button>
          )
        )}
      </div>
      <p className="cv-hint" role="status">
        {hint && missing.length > 0 ? t('cvFillFirst') : made ? t('cvTaskMade') : null}
      </p>
      {command.problem}
    </li>
  )
}

type Text = { text: string; title: string }
// The one thing at the end: the whole text as a draft, or the question to keep an eye on.
export function Finish({
  view,
  result,
  entries,
  missing,
  primary,
}: Props & { missing: number; primary: boolean }) {
  const { t, site, data, href, openSite } = usePage()
  const { writes } = useContentRights()
  const key = useDraftKey()
  const route = useComparisonRoute()
  const command = useCommand('content-comparison-draft')
  const [waiting, ask] = useState<Text>()
  const own = ownSource(result)
  const { mentioned, unread } = standing(result)
  const { topics, drafts } = result
  const variant = primary ? 'primary' : 'plain'
  const open = (draft: Text) => {
    openText(key, draft)
    openSite(site, '/content', { coView: 'compare' })
  }
  const offer = (draft: Text) => (keepsText(key, draft.text) ? ask(draft) : open(draft))
  const local = (rows: Parameters<typeof outline>[0]) =>
    offer({ title: view.phrase, text: outline(rows, t('cvDraftGap')) })
  const nothing = !!own && !drafts.length && !mentioned.length
  if (!topics.length || (nothing && unread.length)) return null
  if (nothing) {
    if (!areaOpen(site, '/ki/prompts')) return null
    return (
      <Button
        variant={variant}
        icon="target"
        title={t('cvWatchTip')}
        href={href('/ki/prompts', { site: site.workspaceId })}
        onClick={() => openSite(site, '/ki/prompts')}
      >
        {t('cvWatch')}
      </Button>
    )
  }
  if (!writes) return null
  function take() {
    if (!own) return local(topics)
    if (!drafts.length)
      return local(
        mentioned.map((topic) => ({
          question: topic.question,
          said: quoteOf(topic, own.id)?.text,
        })),
      )
    command.run(
      async () => {
        await entries.save()
        return aiWanted(data)
          ? route.draft({ id: view.id, topics: drafts.map(({ topic }) => topic) })
          : undefined
      },
      (draft) =>
        draft
          ? offer(draft)
          : local(
              drafts.map(({ topic }) => ({
                question: questionOf(result, topic),
                entry: entries.values[topic] ?? '',
              })),
            ),
    )
  }
  return (
    <div className="cv-end">
      {command.problem}
      {own && missing > 0 && <span>{t('cvMissing', { count: missing })}</span>}
      <Button
        variant={variant}
        icon={command.pending ? 'loading' : 'document'}
        title={t(!own || missing ? 'cvDraftGaps' : 'cvDraftTip')}
        disabled={command.pending}
        onClick={take}
      >
        {t(!own ? 'cvDraftNew' : drafts.length > 1 ? 'cvDraftAll' : 'cvDraftOne')}
      </Button>
      {waiting && (
        <Dialog title={t('cvReplace')} closeLabel={t('close')} close={() => ask(undefined)} settled>
          <div className="stack">
            <p>{t('cvReplaceText')}</p>
            <div className="actions end">
              <Button onClick={() => ask(undefined)}>{t('cancel')}</Button>
              <Button variant="primary" onClick={() => open(waiting)}>
                {t('cvReplaceDo')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  )
}
