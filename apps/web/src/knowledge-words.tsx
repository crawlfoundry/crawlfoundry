import { useEffect, useRef, useState, type FormEvent } from 'react'
import { WordRule, type Profile, type Stored } from '@crawlfoundry/contracts/documents'
import { Button, Field, Icon, Loading, Panel } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import type { Company } from './company-profile-api.ts'
import { usePage } from './context.ts'
import { useDocument, useSave } from './documents.tsx'
import { LoadProblem } from './evidence.tsx'
import { useCommand } from './feature-state.tsx'
import type { Told } from './knowledge-brief-parts.tsx'
import { Side } from './knowledge-brief-side.tsx'

// Words the company avoids and what it writes instead. They belong to the company profile, and
// every text is compared with them.
export type Word = NonNullable<Profile['words']>[number]
const mostWords = 100
const mostLetters = 80
const plain = (word: string) => word.normalize('NFC').trim().toLowerCase()
const wordsOf = (record: Stored | undefined) =>
  record?.body.kind === 'profile' ? (record.body.words ?? []) : []

// What a proposal of the agents would do to the list.
export function wordChanges(now: readonly Word[], next: readonly Word[]) {
  const old = new Map(now.map((word) => [plain(word.avoid), word]))
  const kept = new Set(next.map((word) => plain(word.avoid)))
  return {
    added: next.filter((word) => old.get(plain(word.avoid))?.use !== word.use),
    gone: now.filter((word) => !kept.has(plain(word.avoid))),
  }
}

// The crossed out word and, behind an arrow, the one to write.
export function WordPair({ avoid, use }: Word) {
  const { t } = usePage()
  return (
    <span className="kx-word">
      <del>{avoid}</del>
      {use && (
        <>
          <Icon name="right" />
          <span className="sr">{t('kxInstead')}</span>
          <b>{use}</b>
        </>
      )}
    </span>
  )
}

export type Words = ReturnType<typeof useWords>
export function useWords(id: string | undefined, say: (told: Told) => void) {
  const { t, site } = usePage()
  const query = useDocument('profile', id)
  const command = useCommand('knowledge-words')
  const { save, pending, problem, retryable } = useSave(undefined, command)
  const [saved, keep] = useState<Stored>()
  // The answer to the last change is newer than the list until that is read again.
  const record =
    saved && saved.workspaceId === site.workspaceId && saved.version > (query.data?.version ?? 0)
      ? saved
      : query.data
  const latest = useRef(record)
  latest.current = record
  const stale = command.error instanceof RequestError && command.error.code === 'conflict'
  const again = useRef<() => void>(undefined)
  // Retry unrelated profile changes once. The edit checks the affected words again.
  useEffect(() => {
    if (!stale) return
    const repeat = again.current
    command.clear()
    keep(undefined)
    query.refetch().then(
      ({ data }) => {
        latest.current = data
        if (repeat) repeat()
        else say({ text: t('kxConflict'), bad: true })
      },
      () => undefined,
    )
  }, [stale])
  function change(edit: (words: Word[]) => Word[] | undefined, done?: () => void, last = false) {
    const now = latest.current
    if (now?.body.kind !== 'profile') return
    const words = edit([...wordsOf(now)])
    if (!words) return say({ text: t('kxConflict'), bad: true })
    again.current = last ? undefined : () => newest.current(edit, done, true)
    save(
      now.title,
      { ...now.body, words },
      (next) => {
        keep(next)
        done?.()
      },
      now,
    )
  }
  const newest = useRef(change)
  newest.current = change
  const same = (a: Word) => (b: Word) => plain(a.avoid) === plain(b.avoid)
  const unchanged = (a: Word) => (b: Word) => a.avoid === b.avoid && a.use === b.use
  return {
    query,
    list: wordsOf(record),
    busy: pending || retryable,
    problem: stale ? undefined : problem,
    add: (word: Word, done: () => void) =>
      change((words) => (words.some(same(word)) ? undefined : [...words, word]), done),
    replace: (old: Word, word: Word, done: () => void) =>
      change((words) => {
        const at = words.findIndex(unchanged(old))
        if (at < 0 || words.some((other, i) => i !== at && same(word)(other))) return
        return words.toSpliced(at, 1, word)
      }, done),
    remove(word: Word) {
      const at = wordsOf(record).findIndex(same(word))
      const back = () =>
        change((words) => (words.some(same(word)) ? undefined : words.toSpliced(at, 0, word)))
      change(
        (words) => {
          const index = words.findIndex(unchanged(word))
          return index < 0 ? undefined : words.toSpliced(index, 1)
        },
        () => say({ text: t('kxWordGone', { word: word.avoid }), undo: back }),
      )
    },
  }
}

// Both words in one line. An empty second field means the word is never used.
function WordForm({ words, word, close }: { words: Words; word?: Word; close?: () => void }) {
  const { t } = usePage()
  const [avoid, setAvoid] = useState(word?.avoid ?? '')
  const [use, setUse] = useState(word?.use ?? '')
  const form = useRef<HTMLFormElement>(null)
  const { list, busy } = words
  useEffect(() => {
    if (word) form.current?.querySelector('input')?.focus()
  }, [])
  const next = WordRule.safeParse({ avoid: avoid.trim(), use: use.trim() || null })
  const known = list.some(
    (other) => plain(other.avoid) === plain(avoid) && plain(other.avoid) !== plain(word?.avoid ?? ''),
  )
  const same = !!avoid.trim() && avoid.trim() === use.trim()
  const full = !word && list.length >= mostWords
  const wrong = known ? 'kxWordKnown' : same ? 'kxWordSame' : full ? 'kxWordsFull' : undefined
  const dirty = avoid.trim() !== (word?.avoid ?? '') || use.trim() !== (word?.use ?? '')
  const ready = next.success && !wrong && dirty && !busy
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!ready) return
    if (word) return words.replace(word, next.data, () => close?.())
    words.add(next.data, () => {
      setAvoid('')
      setUse('')
      form.current?.querySelector('input')?.focus()
    })
  }
  return (
    <form
      ref={form}
      className="kx-word-form"
      onSubmit={submit}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !close) return
        event.stopPropagation()
        close()
      }}
    >
      <Field
        type="text"
        label={t('kxAvoid')}
        placeholder={t('kxAvoidHint')}
        maxLength={mostLetters}
        disabled={busy}
        value={avoid}
        change={setAvoid}
      />
      <Icon name="right" />
      <Field
        type="text"
        optional
        label={t('kxInstead')}
        placeholder={t('kxInsteadHint')}
        maxLength={mostLetters}
        disabled={busy}
        value={use}
        change={setUse}
      />
      {close && (
        <Button
          variant="ghost"
          icon="close"
          className="icon-only"
          title={t('cancel')}
          aria-label={t('cancel')}
          onClick={close}
        />
      )}
      <Button type="submit" icon={word ? undefined : 'plus'} disabled={!ready}>
        {t(word ? 'save' : 'kxEnter')}
      </Button>
      {wrong && <p role="alert">{t(wrong, { word: avoid.trim(), count: mostWords })}</p>}
    </form>
  )
}

function WordRow({ word, words, manage }: { word: Word; words: Words; manage: boolean }) {
  const { t } = usePage()
  const [editing, edit] = useState(false)
  if (editing)
    return (
      <li className="kx-none">
        <WordForm words={words} word={word} close={() => edit(false)} />
      </li>
    )
  const named = (label: string) => label + ': ' + word.avoid
  return (
    <li>
      <WordPair {...word} />
      {manage && (
        <span className="kx-act">
          <Button
            variant="ghost"
            icon="edit"
            className="icon-only"
            title={t('kxEdit')}
            aria-label={named(t('kxEdit'))}
            disabled={words.busy}
            onClick={() => edit(true)}
          />
          <Button
            variant="ghost"
            icon="trash"
            className="icon-only"
            title={t('docDelete')}
            aria-label={named(t('docDelete'))}
            disabled={words.busy}
            onClick={() => words.remove(word)}
          />
        </span>
      )}
    </li>
  )
}

function WordList({
  words,
  shown,
  manage,
  most = Infinity,
}: {
  words: Words
  shown: Word[]
  manage: boolean
  most?: number
}) {
  const { t } = usePage()
  // The latest first, so a new word appears right below the fields.
  const latest = shown.toReversed()
  const parts = [
    ['kxSpellings', latest.filter(({ use }) => use)],
    ['kxNever', latest.filter(({ use }) => !use)],
  ] as const
  return (
    <div className="kx-word-parts">
      {parts.map(([label, rows]) => (
        <section key={label}>
          <h3>{t('kxTab', { label: t(label), count: rows.length })}</h3>
          <ul className="kx-l">
            {rows.slice(0, most).map((word) => (
              <WordRow
                key={plain(word.avoid) + ' ' + (word.use ?? '')}
                word={word}
                words={words}
                manage={manage}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

const shownWords = 4
export function WordsCard({
  words,
  firm,
  canEdit,
  canManage,
  active,
  all,
  profile,
  propose,
}: {
  words: Words
  firm: Company | undefined
  canEdit: boolean
  canManage: boolean
  // What the pane beside it shows right now.
  active: string | undefined
  all: () => void
  profile: () => void
  propose: () => void
}) {
  const { t, site, go } = usePage()
  const { query, list, problem } = words
  const wished = firm?.proposal?.body.wordList
  const { added, gone } = wordChanges(list, wished?.words ?? list)
  const none = !firm?.profile
  const longest = Math.max(list.filter(({ use }) => use).length, list.filter(({ use }) => !use).length)
  return (
    <Panel className="kx-area kx-words">
      <header className="kx-h">
        <Icon name="list" />
        <h2>{t('kxWords')}</h2>
        {site.modules?.includes('content') && (
          <span className="kx-tools">
            <Button
              variant="link"
              onClick={() => go('/content', { site: site.workspaceId, coView: 'compare' })}
            >
              {t('kxCompareText')}
            </Button>
          </span>
        )}
      </header>
      {canManage && !none && <WordForm words={words} />}
      {problem}
      {wished && added.length + gone.length > 0 && (
        <ul className="kx-l">
          <li
            className="kx-new"
            data-active={active === 'proposal' || undefined}
            data-row="proposal-words"
          >
            <span>{t('kxWordsWished', { added: added.length, gone: gone.length })}</span>
            <Button variant="link" onClick={propose}>
              {t('fpView')}
            </Button>
          </li>
        </ul>
      )}
      {none ? (
        <div className="kx-word-none">
          <p className="sub">{t(canManage ? 'kxWordsProfile' : 'kxNone')}</p>
          {canManage && <Button onClick={profile}>{t('kxProfileNew')}</Button>}
        </div>
      ) : query.isError && !query.data ? (
        <LoadProblem query={query} />
      ) : !query.data ? (
        <Loading label={t('loading')} />
      ) : list.length ? (
        <WordList words={words} shown={list} manage={canManage} most={shownWords} />
      ) : (
        <p className="sub kx-word-none">{t(canManage ? 'kxWordsNone' : 'kxNone')}</p>
      )}
      {(longest > shownWords || (canEdit && !canManage)) && (
        <footer className="kx-word-foot">
          {longest > shownWords && (
            <Button variant="link" className="kx-all" onClick={all}>
              {t('kxShowAll', { count: list.length })}
            </Button>
          )}
          {canEdit && !canManage && <span className="sub">{t('kxManagers')}</span>}
        </footer>
      )}
    </Panel>
  )
}

export function WordsSide({
  words,
  canManage,
  close,
}: {
  words: Words
  canManage: boolean
  close: () => void
}) {
  const { t } = usePage()
  const [text, search] = useState('')
  const wanted = plain(text)
  const shown = words.list.filter(({ avoid, use }) =>
    [avoid, use ?? ''].some((word) => plain(word).includes(wanted)),
  )
  return (
    <Side
      icon="list"
      title={t('kxWords')}
      close={close}
      tools={<span className="sub">{t('kxShare', { done: words.list.length, total: mostWords })}</span>}
    >
      <div className="kx-pick kx-find">
        <Field label={t('kxFindWord')} placeholder={t('kxFindWord')} value={text} change={search} />
      </div>
      {words.problem}
      {shown.length ? (
        <WordList words={words} shown={shown} manage={canManage} />
      ) : (
        <p className="sub kx-word-none">{t('kxNoneHere')}</p>
      )}
    </Side>
  )
}
