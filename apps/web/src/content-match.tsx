import './content-match.css'
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { UrlId } from '@crawlfoundry/contracts/access'
import {
  CheckText,
  contentTextLimit,
  type ContentCheck,
  type FactConflict,
} from '@crawlfoundry/contracts/agent/content'
import { quoteAt, words as wordsOf } from '@crawlfoundry/contracts/content-signals'
import {
  Button,
  GhostList,
  Icon,
  Loading,
  Notice,
  PageHeader,
  Panel,
  Segments,
  Tap,
  TextArea,
  type Crumb,
  urlPath,
  type SymbolName,
} from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { announce } from './closure-api.ts'
import { useContentRights } from './content-actions.ts'
import { useComparisonEntry } from './content-comparison-entry.ts'
import { gone, useContentApi, usePageScore } from './content-api.ts'
import { pageStructure, StructureView, textStructure } from './content-check.tsx'
import { useFigures } from './content-parts.tsx'
import {
  canReplace,
  hitsOf,
  looksLikeAddress,
  pieces,
  placeIn,
  replaceAll,
  replaceHit,
  type Compared,
  type Hit,
} from './content-places.ts'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { fullAddress, isOwn, sourceProblem, useDraftKey, useStoppable } from './knowledge-source.ts'
import type { Label } from './messages.ts'
import { copyText } from './program-copy.tsx'
import { OwnPages, Said, useOwnPages } from './source-parts.tsx'

// A text or an own page beside the knowledge of the company: on the left what is written, on the
// right what the knowledge says instead. Nothing is stored and nothing is changed by itself.
type Result = Compared & { check: ContentCheck; page?: ContentCheck['address'] | undefined }
type Work = {
  typed: string
  // The text that stood in the field before somebody picked a page.
  kept?: string | undefined
  result?: Result | undefined
  before: Result[]
  term: string
  title: string
}
const empty: Work = { typed: '', before: [], term: '', title: '' }
// What somebody typed and compared stays per website while they look up something else.
const works = new Map<string, Work>()
// Another area brings a finished text here. The page asks first where somebody is still writing.
export const keepsText = (key: string, text: string) => {
  const work = works.get(key)
  const known = work?.result?.text || work?.typed
  return !!known?.trim() && known !== text
}
export const openText = (key: string, { text, title }: { text: string; title: string }) => {
  works.set(key, { ...empty, typed: text, title })
}
function useWork() {
  const key = useDraftKey()
  const [work, set] = useState<Work>(() => works.get(key) ?? empty)
  const change = (next: Partial<Work>) => {
    const all = { ...(works.get(key) ?? empty), ...next }
    works.set(key, all)
    set(all)
  }
  return [work, change] as const
}

type Kind = 'empty' | 'page' | 'foreign' | 'locked' | 'text'
type Part = 'knowledge' | 'structure'

export function ContentMatch({ pageId, trail }: { pageId: UrlId | undefined; trail: Crumb[] }) {
  const { t } = usePage()
  const [work, change] = useWork()
  const area = useRef<HTMLDivElement>(null)
  // A page from a menu is read once and takes the place of what was compared before.
  const [waiting, read] = useState(pageId)
  // Where the caret goes when somebody returns to the text for one place.
  const [caret, aim] = useState<{ at: number; length: number }>()
  const edit = (hit?: Hit) => {
    const { result } = work
    if (result && !result.page) {
      aim(hit && placeIn(result, hit))
      change({ typed: result.text, result: undefined, before: [] })
    } else change({ result: undefined, before: [] })
  }
  return (
    <>
      <PageHeader title={t('cmTitle')} trail={trail} />
      <Panel className="cm">
        <div className="cm-both" ref={area}>
          {work.result && !waiting ? (
            <Comparison work={work} result={work.result} change={change} edit={edit} />
          ) : (
            <Entry
              waiting={waiting}
              read={() => read(undefined)}
              work={work}
              change={change}
              caret={caret}
            />
          )}
        </div>
      </Panel>
    </>
  )
}

function Entry({
  waiting,
  read,
  work,
  change,
  caret,
}: {
  // The page somebody came from.
  waiting: UrlId | undefined
  read: () => void
  work: Work
  change: (next: Partial<Work>) => void
  caret: { at: number; length: number } | undefined
}) {
  const { t, site } = usePage()
  const { writes } = useContentRights()
  const { number } = useFigures()
  const api = useContentApi()
  const pages = useOwnPages(4)
  const { busy, error, run, stop, fail } = useStoppable()
  const form = useRef<HTMLFormElement>(null)
  const { typed, kept, result } = work
  const own = (url: string) =>
    [site.domain, ...pages.rows.flatMap((row) => URL.parse(row.url)?.hostname ?? [])].some((host) =>
      isOwn(url, host),
    )
  const address = looksLikeAddress(typed) ? fullAddress(typed, site.domain) : undefined
  const kind: Kind = !typed.trim()
    ? 'empty'
    : !address
      ? 'text'
      : !own(address)
        ? 'foreign'
        : writes
          ? 'page'
          : 'locked'
  const field = () => form.current?.querySelector('textarea')
  useEffect(() => {
    const text = field()
    if (!text || waiting) return
    text.focus({ preventScroll: true })
    if (!caret) return
    text.setSelectionRange(caret.at, caret.at + caret.length)
    // The browser scrolls to a selection only while somebody types.
    text.scrollTop = (text.scrollHeight * caret.at) / Math.max(1, text.value.length) - 120
  }, [])
  const readPage = (url: string) =>
    run(
      (signal) => api.checkPage({ url }, signal),
      ({ check, page: { paragraphs, ...page } }) =>
        change({
          result: { check, page, paragraphs, text: '', hits: hitsOf(check.conflicts, paragraphs) },
          before: [],
        }),
    )
  function compare(event?: FormEvent) {
    event?.preventDefault()
    if (busy) return
    if (kind === 'page' && address) return readPage(address)
    if (kind !== 'text') return
    const text = CheckText.shape.text.safeParse(typed)
    if (!text.success) return fail(new RequestError('too_large'))
    run(
      (signal) => api.checkText({ text: text.data }, signal),
      ({ paragraphs, ...check }) =>
        change({
          result: { check, paragraphs, text: text.data, hits: hitsOf(check.conflicts, paragraphs) },
          before: [],
          kept: undefined,
        }),
    )
  }
  const write = (next: string) => {
    if (error !== undefined) fail(undefined)
    change({ typed: next })
  }
  // A page takes the place of a text that may be long. It waits until somebody wants it back.
  const pick = (url: string) => {
    if (kind === 'text') change({ kept: result?.text || typed })
    change({ result: undefined, before: [] })
    write(url)
    if (writes) readPage(url)
  }
  const ownText = () => {
    write(kept ?? '')
    change({ kept: undefined })
    field()?.focus()
  }
  const problem = error !== undefined && sourceProblem(error)
  const other =
    error instanceof RequestError && error.fields.some(({ issue }) => issue === 'other_website')
  if (waiting)
    return (
      <FromPage
        pageId={waiting}
        read={(url) => {
          read()
          pick(url)
        }}
      />
    )
  return (
    <>
      <form className="cm-left" ref={form} onSubmit={compare}>
        <div className="cm-head">
          <strong>{t('cmField')}</strong>
          <Button
            type="submit"
            variant="primary"
            icon={busy ? 'loading' : 'checked'}
            disabled={busy || !['text', 'page'].includes(kind)}
          >
            {t('cmCompare')}
          </Button>
        </div>
        <TextArea
          hiddenLabel
          label={t('cmField')}
          placeholder={t('cmPlaceholder', { domain: site.domain })}
          maxLength={contentTextLimit}
          describedBy="cm-said"
          disabled={busy}
          value={typed}
          change={write}
        />
        <div className="cm-said" id="cm-said">
          {busy ? (
            <Said
              tone="busy"
              action={
                <Button variant="link" onClick={stop}>
                  {t('cancel')}
                </Button>
              }
            >
              {t(kind === 'page' ? 'kxReadsPage' : 'cmReadsText')}
            </Said>
          ) : problem ? (
            <Said
              tone="bad"
              action={
                <>
                  {problem.again && (
                    <Button variant="link" onClick={() => compare()}>
                      {t('retry')}
                    </Button>
                  )}
                  {kind !== 'text' && (
                    <Button variant="link" onClick={ownText}>
                      {t('kxInsertText')}
                    </Button>
                  )}
                </>
              }
            >
              {other ? t('cmForeign', { domain: site.domain }) : t(problem.text)}
            </Said>
          ) : kind === 'foreign' || kind === 'locked' ? (
            <Said
              tone="bad"
              action={
                <Button variant="link" onClick={ownText}>
                  {t(kept ? 'cmBackToText' : 'kxInsertText')}
                </Button>
              }
            >
              {t(kind === 'locked' ? 'cmLocked' : 'cmForeign', { domain: site.domain })}
            </Said>
          ) : (
            <Said
              tone={kind === 'empty' ? undefined : 'good'}
              action={
                kind !== 'text' &&
                kept && (
                  <Button variant="link" onClick={ownText}>
                    {t('cmBackToText')}
                  </Button>
                )
              }
            >
              {kind === 'text'
                ? t('cmIsText', { count: number(wordsOf(typed).length) })
                : t(kind === 'page' ? 'cmIsPage' : 'cmHint')}
            </Said>
          )}
        </div>
        {writes && <OwnPages pages={pages} pick={(url) => !busy && pick(url)} />}
      </form>
      <aside className="cm-right" aria-label={t('cmKnowledge')}>
        <div className="cm-head">
          <strong>{t('cmKnowledge')}</strong>
        </div>
        {busy ? (
          <div className="cm-wait">
            <GhostList label={t('loading')} />
          </div>
        ) : (
          <div className="cm-what">
            <h2>{t('cmWhat')}</h2>
            <ul>
              {(['number', 'brand', 'word'] as const).map((kind) => (
                <li key={kind}>
                  <Icon name={hitKinds[kind].icon} />
                  {t(hitKinds[kind].what)}
                </li>
              ))}
            </ul>
          </div>
        )}
      </aside>
    </>
  )
}

// Somebody chose this page in a menu, so it is read without another click.
function FromPage({ pageId, read }: { pageId: UrlId; read: (url: string) => void }) {
  const { t } = usePage()
  const query = usePageScore(pageId)
  const url = query.isError ? undefined : query.data?.url
  const asked = useRef(false)
  useEffect(() => {
    if (!url || asked.current) return
    asked.current = true
    read(url)
  }, [url])
  if (gone(query.error)) return <Notice title={t('notAvailable')} description={t('coPageGone')} alert />
  if (query.isError) return <LoadProblem query={query} />
  return <Loading label={t('loading')} />
}

const hitKinds = {
  number: { icon: 'tag', label: 'cmNumber', what: 'cmWhatNumbers' },
  brand: { icon: 'star', label: 'cmBrand', what: 'cmWhatName' },
  word: { icon: 'list', label: 'cmWord', what: 'cmWhatWords' },
} as const satisfies Record<FactConflict['kind'], { icon: SymbolName; label: Label; what: Label }>

function Comparison({
  work,
  result,
  change,
  edit,
}: {
  work: Work
  result: Result
  change: (next: Partial<Work>) => void
  edit: (hit?: Hit) => void
}) {
  const { t, site, locale, go } = usePage()
  const compareQuestion = useComparisonEntry()
  const { day, number } = useFigures()
  const { check, page, paragraphs, hits, text } = result
  const { before, term, title } = work
  const [part, show] = useState<Part>('knowledge')
  const [active, mark] = useState<string>()
  const [copied, copy] = useState(false)
  const left = useRef<HTMLDivElement>(null)
  const right = useRef<HTMLUListElement>(null)
  const structure = useMemo(
    () =>
      page ? pageStructure(check, paragraphs, term, locale) : textStructure(text, title, term, locale),
    [check, page, paragraphs, text, title, term, locale],
  )
  const jump = (root: HTMLElement | null, selector: string) =>
    root?.querySelector(selector)?.scrollIntoView({ block: 'center' })
  const toText = (hit: Hit) => {
    mark(hit.id)
    jump(left.current, `[data-hit="${hit.id}"], [data-paragraph="${hit.paragraph}"]`)
  }
  const toHit = (hit: Hit) => {
    mark(hit.id)
    show('knowledge')
    requestAnimationFrame(() => jump(right.current, `[data-hit="${hit.id}"]`))
  }
  const step = (next: Compared | undefined) => {
    if (!next) return
    copy(false)
    change({ result: { ...result, ...next }, before: [...before, result] })
  }
  const undo = () => {
    copy(false)
    change({ result: before.at(-1), before: before.slice(0, -1) })
  }
  const replaceable = page ? [] : hits.filter(canReplace)
  const address = page && urlPath(page.url)
  return (
    <>
      <section className="cm-left" aria-label={t(page ? 'cmYourPage' : 'cmYourText')}>
        <div className="cm-head">
          <strong>{t(page ? 'cmYourPage' : 'cmYourText')}</strong>
          {page && (
            <a href={page.url} target="_blank" rel="noreferrer" title={page.title ?? page.url}>
              <bdi>{address}</bdi>
              <Icon name="external" />
            </a>
          )}
          <span className="cm-tools">
            {!page && (
              <>
                {compareQuestion && (
                  <Button
                    variant="ghost"
                    icon="compare"
                    className="icon-only"
                    title={t('cvOpen')}
                    aria-label={t('cvOpen')}
                    onClick={() => compareQuestion({ phrase: title })}
                  />
                )}
                <Button
                  variant="ghost"
                  icon="history"
                  className="icon-only"
                  title={t('kwUndo')}
                  aria-label={t('kwUndo')}
                  disabled={!before.length}
                  onClick={undo}
                />
                <Button
                  variant="ghost"
                  icon={copied ? 'done' : 'copy'}
                  className="icon-only"
                  title={t(copied ? 'cmCopied' : 'cmCopy')}
                  aria-label={t(copied ? 'cmCopied' : 'cmCopy')}
                  onClick={() => {
                    copyText(text)
                      .then((done) => {
                        copy(done)
                        if (!done) announce({ text: t('coCopyFailed') })
                      })
                      .catch(() => undefined)
                  }}
                />
              </>
            )}
            <Button icon={page ? 'search' : 'edit'} onClick={() => edit()}>
              {t(page ? 'cmOther' : 'cmEdit')}
            </Button>
          </span>
        </div>
        <div className="cm-text" ref={left} tabIndex={0} role="group" aria-label={t('cmMarked')}>
          {paragraphs.map((block, i) => (
            <div key={i} data-paragraph={i + 1}>
              <small aria-hidden>{i + 1}</small>
              <p>
                {pieces(
                  block,
                  hits.filter((hit) => hit.paragraph === i + 1),
                ).map(({ text, hit }, at) =>
                  hit ? (
                    <mark
                      key={at}
                      role="button"
                      tabIndex={0}
                      data-hit={hit.id}
                      data-kind={hit.kind}
                      data-on={active === hit.id || undefined}
                      onClick={() => toHit(hit)}
                      onKeyDown={(event) => {
                        if (event.key !== 'Enter' && event.key !== ' ') return
                        event.preventDefault()
                        toHit(hit)
                      }}
                    >
                      {text}
                    </mark>
                  ) : (
                    text
                  ),
                )}
              </p>
            </div>
          ))}
        </div>
        <div className="cm-foot sub">
          {page ? t('cmReadAt', { date: day(page.readAt) }) : t('ctWords', { count: structure.words })}
        </div>
      </section>
      <section className="cm-right" aria-label={t('cmKnowledge')}>
        <div className="cm-head">
          <strong>{t('cmKnowledge')}</strong>
          <Segments<Part>
            label={t('cmParts')}
            value={part}
            options={[
              { value: 'knowledge', label: t('cmDiffers', { count: number(hits.length) }) },
              {
                value: 'structure',
                label: t('cmStructure', { passed: structure.passed, total: structure.total }),
              },
            ]}
            change={show}
          />
        </div>
        {part === 'structure' ? (
          <div className="cm-scroll">
            <StructureView
              structure={structure}
              term={term}
              setTerm={(term) => change({ term })}
              title={title}
              setTitle={page ? undefined : (title) => change({ title })}
              show={(paragraph) => jump(left.current, `[data-paragraph="${paragraph}"]`)}
            />
          </div>
        ) : hits.length ? (
          <>
            <ul className="cm-hits" ref={right}>
              {hits.map((hit) => (
                <HitRow
                  key={hit.id}
                  hit={hit}
                  written={<Written of={result} hit={hit} />}
                  on={active === hit.id}
                  look={() => toText(hit)}
                  open={page?.url}
                  replace={!page && canReplace(hit) ? () => step(replaceHit(result, hit)) : undefined}
                  edit={page ? undefined : () => edit(hit)}
                  leave={() => step({ ...result, hits: hits.filter((other) => other.id !== hit.id) })}
                />
              ))}
            </ul>
            {replaceable.length > 1 && (
              <div className="cm-foot">
                <Button icon="done" onClick={() => step(replaceAll(result))}>
                  {t('cmReplaceAll', { count: replaceable.length })}
                </Button>
                {hits.length > replaceable.length && <span className="sub">{t('cmNumbersYours')}</span>}
              </div>
            )}
          </>
        ) : (
          <div className="cm-what" role="status">
            <Icon name={check.facts ? 'done' : 'book'} />
            <h2>
              {t(
                check.facts === null
                  ? 'cmNoAccess'
                  : !check.facts
                    ? 'cmNoFacts'
                    : check.conflicts.length
                      ? 'cmSettled'
                      : 'cmFits',
              )}
            </h2>
            <p className="sub">
              {check.facts === null
                ? t('cmNoAccessText')
                : check.facts
                  ? t('cmFitsText', { count: check.facts })
                  : t('cmNoFactsText')}
            </p>
            {check.facts === 0 && site.canStart && (
              <Button
                icon="plus"
                onClick={() => go('/wissen', { site: site.workspaceId, entry: 'new' })}
              >
                {t('kxAdd')}
              </Button>
            )}
          </div>
        )}
      </section>
    </>
  )
}

// The very words, with the sentence around a figure, which says nothing on its own. Where the
// exact place is unknown, the sentence is all there is.
function Written({ of, hit }: { of: Compared; hit: Hit }) {
  const { kind, paragraph, position, quote } = hit
  const block = of.paragraphs[paragraph - 1]
  if (!block || !position) return quote
  const words = block.slice(position.start, position.start + position.length)
  if (kind !== 'number') return words
  const sentence = quoteAt(block, position.start)
  const at = position.start - block.lastIndexOf(sentence, position.start)
  if (sentence.slice(at, at + words.length) !== words) return sentence
  return (
    <>
      {sentence.slice(0, at)}
      <em>{words}</em>
      {sentence.slice(at + words.length)}
    </>
  )
}

function HitRow({
  hit,
  written,
  on,
  look,
  open,
  replace,
  edit,
  leave,
}: {
  hit: Hit
  written: ReactNode
  on: boolean
  look: () => void
  // The address of a page, which nobody can change here.
  open: string | undefined
  replace: (() => void) | undefined
  edit: (() => void) | undefined
  leave: () => void
}) {
  const { t, site, go } = usePage()
  const { day } = useFigures()
  const { kind, fact, paragraph, replacement } = hit
  const { icon, label } = hitKinds[kind]
  return (
    <li data-hit={hit.id} data-on={on || undefined}>
      <Tap className="cm-hit" onClick={look} aria-pressed={on}>
        <span className="cm-kind">
          <Icon name={icon} />
          {t(label)}
          <small>{t('cmParagraph', { number: paragraph })}</small>
        </span>
        <span className="cm-pair">
          <span>{t(open ? 'cmOnPage' : 'cmInText')}</span>
          <b data-kind={kind}>{written}</b>
          <span>{t('cmInKnowledge')}</span>
          <b>{kind === 'number' ? fact.quote : (replacement ?? t('cmNeverUse'))}</b>
        </span>
        <small>{t('cmFrom', { title: fact.title, date: day(fact.updatedAt) })}</small>
      </Tap>
      <div className="cm-do">
        {replace ? (
          <Button icon="done" onClick={replace}>
            {t('cmReplace')}
          </Button>
        ) : edit ? (
          <Button icon="edit" onClick={edit}>
            {t('cmChangeText')}
          </Button>
        ) : (
          <a className="btn" href={open} target="_blank" rel="noreferrer">
            <Icon name="external" />
            {t('cmOpenPage')}
          </a>
        )}
        {kind === 'number' && site.canStart && (
          <Button
            icon="book"
            onClick={() => go('/wissen', { site: site.workspaceId, entry: fact.documentId })}
          >
            {t('cmChangeKnowledge')}
          </Button>
        )}
        <Button
          variant="ghost"
          icon="close"
          className="icon-only"
          title={t('cmLeave')}
          aria-label={t('cmLeave')}
          onClick={leave}
        />
      </div>
    </li>
  )
}
