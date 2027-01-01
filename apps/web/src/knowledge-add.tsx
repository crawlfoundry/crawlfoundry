import { useState, type FormEvent, type ReactNode } from 'react'
import type { DocumentInfo } from '@crawlfoundry/contracts/documents'
import { Button, Field, FileField, Icon, Segments, Tap, TextArea } from '@crawlfoundry/ui'
import { useAi } from './ai-display.ts'
import { usePage } from './context.ts'
import { useBrowse, useSave } from './documents.tsx'
import { WebsiteWay } from './knowledge-analysis.tsx'
import { Side } from './knowledge-brief-side.tsx'
import {
  fullAddress,
  isOwn,
  useKnowledgeFile,
  sourceProblem,
  sourceTypes,
  useDraft,
  useReadSource,
  useStoppable,
  type Draft,
  type Found,
  type Way,
} from './knowledge-source.ts'
import type { Label } from './messages.ts'
import { Said } from './source-parts.tsx'

const ways = [
  ['address', 'kxWayAddress'],
  ['file', 'kxWayFile'],
  ['text', 'kxWayText'],
  ['website', 'kxWayWebsite'],
] as const satisfies [Way, Label][]
type Saved = { id: string; title: string; reviewed: boolean }
type WayProps = {
  draft: Draft
  change: (next: Partial<Draft>) => void
  saved: Saved | undefined
  choose: (way: Way) => void
}

// A note opened from here leads back to the list of notes, where it is kept.
function useLook() {
  const { site, go } = usePage()
  return (entry: string) => go('/wissen', { site: site.workspaceId, status: 'note', entry })
}

function Taken({ saved: { id, title, reviewed } }: { saved: Saved }) {
  const { t } = usePage()
  const open = useLook()
  const look = (
    <Button variant="link" onClick={() => open(id)}>
      {t('kxLook')}
    </Button>
  )
  return (
    <Said tone="good" action={look}>
      {t(reviewed ? 'kxTaken' : 'kxTakenLater', { title })}
    </Said>
  )
}

const kindOf = ({ note }: DocumentInfo) =>
  /^(https?:\/)?\//.test(note?.origin ?? '')
    ? 'link'
    : /\.(pdf|docx|txt|md)$/i.test(note?.origin ?? '')
      ? 'pages'
      : 'user'
// What came in last, so a person sees that it arrived and does not add it twice.
function Recent() {
  const { t, locale } = usePage()
  const open = useLook()
  const query = useBrowse({ kind: 'note', page: 1 })
  const rows = query.data?.items.slice(0, 4) ?? []
  if (!rows.length) return null
  const day = (at: number) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(at)
  return (
    <section className="kx-recent">
      <h3>{t('kxRecent')}</h3>
      <ul>
        {rows.map((row) => (
          <li key={row.id}>
            <Tap className="kx-source" onClick={() => open(row.id)}>
              <Icon name={kindOf(row)} />
              <span>
                <strong>{row.title}</strong>
                <small>{row.note?.origin?.replace(/^https?:\/\//, '') ?? t('kxMine')}</small>
              </span>
              <small>{day(row.updatedAt)}</small>
            </Tap>
          </li>
        ))}
      </ul>
    </section>
  )
}

function AddressWay({ draft, change, saved, choose }: WayProps) {
  const { t, site } = usePage()
  const source = useReadSource()
  const { busy, error, run, stop, fail } = useStoppable()
  const address = fullAddress(draft.url, site.domain)
  function read(event?: FormEvent) {
    event?.preventDefault()
    if (!address || busy) return
    run(
      (signal) => source({ url: address }, signal),
      (value) =>
        change({
          url: '',
          found: { ...value, own: isOwn(value.origin, site.domain), from: 'address' },
        }),
    )
  }
  const problem = error !== undefined && sourceProblem(error)
  return (
    <form className="kx-way" onSubmit={read}>
      <div className="kx-form">
        <Field
          type="text"
          label={t('kxAddress')}
          placeholder={site.domain + '/…'}
          maxLength={1100}
          value={draft.url}
          disabled={busy}
          change={(url) => {
            if (error !== undefined) fail(undefined)
            change({ url })
          }}
        />
        {busy ? (
          <Said
            tone="busy"
            action={
              <Button variant="link" onClick={stop}>
                {t('cancel')}
              </Button>
            }
          >
            {t('kxReadsPage')}
          </Said>
        ) : problem ? (
          <Said
            tone="bad"
            action={
              <Button variant="link" onClick={() => (problem.again ? read() : choose('text'))}>
                {t(problem.again ? 'retry' : 'kxInsertText')}
              </Button>
            }
          >
            {t(problem.text)}
          </Said>
        ) : saved ? (
          <Taken saved={saved} />
        ) : (
          <Said>{t('kxReadFree')}</Said>
        )}
      </div>
      <Recent />
      <footer className="kx-pay">
        <span className="sub">{t('kxNoCost')}</span>
        <Button type="submit" variant="primary" disabled={!address || busy}>
          {t('kxReadPage')}
        </Button>
      </footer>
    </form>
  )
}

function FileWay({ change, saved, choose }: WayProps) {
  const { t } = usePage()
  const { busy, problem, load, stop } = useKnowledgeFile()
  const [name, call] = useState('')
  const [over, hover] = useState(false)
  function read(file: File | undefined) {
    if (!file || busy) return
    call(file.name)
    load(file, (value) => change({ found: { ...value, own: true, from: 'file' } }))
  }
  return (
    <div className="kx-way">
      <div className="kx-form">
        <div
          className="kx-drop"
          data-over={over || undefined}
          onDragOver={(event) => {
            event.preventDefault()
            hover(true)
          }}
          onDragLeave={() => hover(false)}
          onDrop={(event) => {
            event.preventDefault()
            hover(false)
            read(event.dataTransfer.files[0])
          }}
        >
          <strong>{t('kxDrop')}</strong>
          <small className="sub">{t('kxFileTypes')}</small>
          <FileField
            label={t('kxChooseFile')}
            accept={sourceTypes}
            disabled={busy}
            change={([file]) => read(file)}
          />
        </div>
        {busy ? (
          <Said
            tone="busy"
            action={
              <Button variant="link" onClick={stop}>
                {t('cancel')}
              </Button>
            }
          >
            {t('kxReadsFile', { name })}
          </Said>
        ) : problem ? (
          <Said
            tone="bad"
            action={
              <Button variant="link" onClick={() => choose('text')}>
                {t('kxInsertText')}
              </Button>
            }
          >
            <b>{name}</b> {t(problem)}
          </Said>
        ) : saved ? (
          <Taken saved={saved} />
        ) : (
          <Said>{t('kxReadFree')}</Said>
        )}
      </div>
      <Recent />
    </div>
  )
}

// Title and text before they count. The same for what was read and for what somebody types.
function TextForm({
  value,
  write,
  lead,
  line,
  later = false,
  done,
}: {
  value: Pick<Found, 'title' | 'content'> & Partial<Found>
  write: (next: { title?: string; content?: string }) => void
  lead?: ReactNode
  line: ReactNode
  // What was read can wait for its check. Own words are checked while they are written.
  later?: boolean
  done: (saved: Saved) => void
}) {
  const { t } = usePage()
  const { save, pending, problem, retryable, clear } = useSave()
  const { title, content, origin, own = true } = value
  const ready = !!title.trim() && !!content.trim() && !pending && !retryable
  const take = (reviewed: boolean) => {
    if (!ready) return
    save(
      title.trim(),
      {
        kind: 'note',
        category: 'fact',
        // A page of somebody else says nothing about the own company.
        ...(own && { chamber: 'client' }),
        content,
        origin: origin ?? null,
        tags: [],
        reviewed,
      },
      ({ id, title }) => done({ id, title, reviewed }),
    )
  }
  const edit = (next: { title?: string; content?: string }) => {
    clear()
    write(next)
  }
  return (
    <form
      className="kx-way"
      onSubmit={(event) => {
        event.preventDefault()
        take(true)
      }}
    >
      <div className="kx-form kx-fill">
        {lead}
        <Field
          type="text"
          label={t('kxTitle')}
          placeholder={t('kxTitleHint')}
          maxLength={200}
          disabled={pending}
          value={title}
          change={(title) => edit({ title })}
        />
        <TextArea
          label={t('knText')}
          placeholder={t('kxTextHint')}
          rows={8}
          maxLength={150000}
          disabled={pending}
          value={content}
          change={(content) => edit({ content })}
        />
        {problem ?? line}
      </div>
      <footer className="kx-pay">
        {later && (
          <Button disabled={!ready} onClick={() => take(false)}>
            {t('kxCheckLater')}
          </Button>
        )}
        <Button type="submit" variant="primary" icon={pending ? 'loading' : 'done'} disabled={!ready}>
          {t('kxTake')}
        </Button>
      </footer>
    </form>
  )
}

export function AddSide({
  way,
  choose,
  canBuy,
  close,
}: {
  way: Way
  choose: (way: Way) => void
  canBuy: boolean
  close: () => void
}) {
  const { t, locale } = usePage()
  const ai = useAi()
  const open = ai ? ways : ways.filter(([value]) => value !== 'website')
  const [draft, change] = useDraft()
  const [saved, say] = useState<Saved>()
  const { found } = draft
  if (found)
    return (
      <Side
        className="kx-add"
        icon="edit"
        title={t('kxLookOver')}
        back={() => change({ found: undefined, ...(found.from === 'address' && { url: found.origin }) })}
        close={close}
      >
        <TextForm
          value={found}
          write={(next) => change({ found: { ...found, ...next } })}
          lead={
            <p className="kx-origin">
              <Icon name={found.from === 'address' ? 'link' : 'pages'} />
              <bdi>{found.origin.replace(/^https?:\/\//, '')}</bdi>
              <small>{t('kxChars', { count: found.content.length.toLocaleString(locale) })}</small>
            </p>
          }
          line={<Said>{t('kxLookHint')}</Said>}
          later
          done={(next) => {
            change({ found: undefined })
            say(next)
          }}
        />
      </Side>
    )
  const props = {
    draft,
    change,
    saved,
    choose: (next: Way) => {
      say(undefined)
      choose(next)
    },
  }
  return (
    <Side className="kx-add" icon="plus" title={t('kxAdd')} close={close}>
      <div className="kx-ways">
        <Segments<Way>
          label={t('kxAddWhat')}
          value={way === 'website' && !ai ? 'address' : way}
          options={open.map(([value, label]) => ({ value, label: t(label) }))}
          change={props.choose}
        />
      </div>
      {way === 'address' || (way === 'website' && !ai) ? (
        <AddressWay {...props} />
      ) : way === 'file' ? (
        <FileWay {...props} />
      ) : way === 'text' ? (
        <TextForm
          value={{ title: draft.title, content: draft.content }}
          write={change}
          line={saved ? <Taken saved={saved} /> : <Said>{t('kxOnlyConfirmed')}</Said>}
          done={(next) => {
            change({ title: '', content: '' })
            say(next)
          }}
        />
      ) : (
        <WebsiteWay canBuy={canBuy} started={close} />
      )}
    </Side>
  )
}
