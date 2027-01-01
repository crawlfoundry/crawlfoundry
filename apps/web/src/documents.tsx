import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import { useState, type ReactNode } from 'react'
import { Button, DataTable, Dialog, Field, Notice, Panel, Select, ToolButton } from '@crawlfoundry/ui'
import {
  DocumentId,
  SaveDocument,
  documentPage,
  type DocumentInfo,
  type Stored,
  type Kind,
  type Index,
  type Browse,
} from '@crawlfoundry/contracts/documents'
import { usePage, useSessionPage, displayDate } from './context.ts'
import { RequestError, workspaceApi } from './api.ts'
import { useSiteQuery, useCommand, ResultPanel } from './feature-state.tsx'
import { useSiteOptions } from './site-options.ts'
import type { documentRemovalMessages } from './document-removal-messages.ts'
import { useBinned } from './trash-api.ts'

export function useDocuments(kind: Kind, page = 1, text = '', enabled = true) {
  return useBrowse({ kind, page, ...(text.trim() ? { text: text.trim() } : {}) }, enabled)
}

export function useBrowse(input: Browse, enabled = true) {
  const { client } = usePage()
  return useSiteQuery(['documents', input], (signal) => client.browse(input, signal), enabled)
}

export function useDocument(kind: Kind, id?: string) {
  const { client } = usePage()
  return useSiteQuery(
    ['document', kind, id],
    async (signal) => {
      const value = DocumentId.safeParse(id)
      if (!value.success) throw new RequestError('not_found')
      const record = await client.document(kind, value.data, signal)
      if (record.kind !== kind || record.id !== value.data) throw new RequestError('proxy')
      return record
    },
    id !== undefined,
  )
}

export function useSave(target?: WorkspaceOverview, owner?: ReturnType<typeof useCommand>) {
  const { client: current, data, t } = usePage()
  const client = target ? workspaceApi(data.identity.session, target) : current
  const local = useCommand()
  const { pending, problem, run, clear, retryable } = owner ?? local
  const [invalid, setInvalid] = useState(false)
  function save(
    title: string,
    body: unknown,
    finished: (result: Stored) => void,
    previous?: DocumentInfo,
  ) {
    const parsed = SaveDocument.safeParse({
      body,
      title,
      id: previous?.id ?? crypto.randomUUID(),
      version: previous?.version ?? null,
      maximumCents: 0,
    })
    setInvalid(!parsed.success)
    if (parsed.success) run(() => client.save(parsed.data), finished)
  }
  return {
    pending,
    retryable,
    save,
    clear: () => {
      setInvalid(false)
      clear()
    },
    problem: invalid ? <Notice title={t('kwInvalid')} tone="red" alert /> : problem,
  }
}
type Effect = Extract<
  keyof typeof documentRemovalMessages,
  'drmReceipt' | 'drmReuse' | 'drmQuote' | 'drmSchedule' | 'drmLibrary' | 'drmFile'
>

// Only consequences the server enforces: the receipt stays, reuse and catalogue import end,
// schedules are independent and only a new confirmed purchase saves a new snapshot.
// Report modules are purchases by schema, even when a catalogue entry carries no snapshot.
// These go into the trash, everything else is erased at once.
const kept: Partial<Record<DocumentInfo['kind'], string>> = {
  prompt: 'ai_visibility.question',
  answer: 'ai_visibility.answer',
  competitor: 'ai_visibility.competitor',
  areaMeasurement: 'local.measurement',
  mapsMeasurement: 'local.measurement',
  note: 'knowledge.document',
}
function removalEffects({ kind, snapshot }: DocumentInfo): Effect[] {
  if (kind === 'domainReport' || kind === 'linkReport' || snapshot?.delivery === 'purchase')
    return [
      'drmReceipt',
      'drmReuse',
      'drmQuote',
      ...(kind === 'domainSnapshot' ? (['drmSchedule'] as const) : []),
    ]
  if (!snapshot) return []
  return [snapshot.delivery === 'library' ? 'drmLibrary' : 'drmFile']
}

// `label` names the target for screen readers and in the dialog when several sections offer deletion.
export function RemoveDocument({
  record,
  done,
  label,
  head = false,
  closed,
}: {
  record: DocumentInfo
  // Receives the deleted record. The selection may have moved on while the request ran.
  done: (removed: DocumentInfo) => void
  label?: string
  // Among the icons of a page head.
  head?: boolean
  // Opened from a menu: the window alone, and what happens once it is closed.
  closed?: () => void
}) {
  const { site, t, client } = usePage()
  const options = useSiteOptions()
  // The dialog keeps the record and version it was opened for. Another selection or lost rights close it.
  const [target, setTarget] = useState(closed && record)
  const { pending, run, problem, clear } = useCommand()
  const binned = useBinned()
  const allowed = !!options.data?.canManage
  if (target && !pending && (target.id !== record.id || !allowed)) setTarget(undefined)
  if (!allowed) return null
  const effects = target ? removalEffects(target) : []
  const paid = effects.includes('drmReceipt')
  function close() {
    if (!pending) {
      setTarget(undefined)
      clear()
      closed?.()
    }
  }
  function ask() {
    clear()
    setTarget(record)
  }
  return (
    <>
      {head ? (
        <ToolButton icon="trash" label={t('docDelete')} onClick={ask} />
      ) : (
        !closed && (
          <Button
            variant="ghost"
            icon="trash"
            aria-label={label ? t('drmDeleteLabel', { name: label }) : undefined}
            onClick={ask}
          >
            {t('docDelete')}
          </Button>
        )
      )}
      {target && (
        <Dialog closeLabel={t('close')} close={close} title={t('docDelete')}>
          <div className="stack">
            <p>
              {t(target.kind === 'note' ? 'drmTrash' : kept[target.kind] ? 'drmKept' : 'docConfirm', {
                domain: site.domain,
                name: target.title,
              })}
            </p>
            <p className="sub">
              {label && label !== target.title
                ? t('drmTarget', { name: label, version: target.version })
                : t('docVersion', { number: target.version })}
            </p>
            {effects.length > 0 && (
              <Notice
                icon="warning"
                tone={paid ? 'amber' : 'neutral'}
                title={t(paid ? 'drmPaid' : 'drmImported')}
                description={
                  <ul>
                    {effects.map((key) => (
                      <li key={key}>{t(key)}</li>
                    ))}
                  </ul>
                }
              />
            )}
            {problem}
            <div className="actions">
              <Button disabled={pending} onClick={close}>
                {t('cancel')}
              </Button>
              <Button
                className="danger"
                icon="trash"
                disabled={pending}
                onClick={() => {
                  const { id, kind, version } = target
                  run(
                    () => client.remove({ id, version, kind, confirmed: true }),
                    () => {
                      const bin = kept[kind]
                      if (bin) binned({ kind: bin, items: [id], name: target.title })
                      setTarget(undefined)
                      done(target)
                    },
                  )
                }}
              >
                {t('docDelete')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}

export function Pages({
  page,
  total,
  limit = 20,
  change,
}: {
  page: number
  total: number
  limit?: number
  change: (page: number) => void
}) {
  const { t } = useSessionPage()
  const pages = Math.max(1, Math.ceil(total / limit))
  if (pages < 2 && page === 1) return null
  return (
    <div className="feature-row pages">
      <span className="sub">{t('kwPageNumber', { page, pages })}</span>
      <Button
        icon="left"
        aria-label={t('kwEarlier')}
        disabled={page <= 1}
        onClick={() => change(page - 1)}
      />
      <Button
        icon="right"
        aria-label={t('next')}
        disabled={page >= pages}
        onClick={() => change(page + 1)}
      />
    </div>
  )
}
export function Library({
  kind,
  title,
  open,
  empty,
  tools,
}: {
  kind: Kind
  title: string
  open: (id: DocumentId) => void
  empty: ReactNode
  tools?: ReactNode
}) {
  const { t, locale } = useSessionPage()
  const [filter, setFilter] = useState('')
  const [page, setPage] = useState(1)
  const docs = useDocuments(kind, page, filter)
  return (
    <Panel
      className="table-panel"
      title={title}
      tools={
        <div className="feature-row">
          <Field
            label={t('docName')}
            value={filter}
            maxLength={200}
            change={(s) => {
              setFilter(s)
              setPage(1)
            }}
          />
          {tools}
        </div>
      }
    >
      <ResultPanel query={docs}>
        {(data) => (
          <>
            <DataTable
              caption={title}
              rows={data.items}
              identify={(row) => row.id}
              columns={[
                {
                  id: 'name',
                  title: t('docName'),
                  mobile: true,
                  display: (r) => (
                    <Button variant="link" onClick={() => open(r.id)}>
                      {r.title}
                    </Button>
                  ),
                },
                {
                  id: 'date',
                  title: t('docStored'),
                  mobile: true,
                  display: (r) => displayDate(r.updatedAt, locale),
                },
                {
                  id: 'read',
                  title: t('docOptions'),
                  display: (r) => (
                    <Button variant="ghost" icon="right" onClick={() => open(r.id)}>
                      {t('docRead')}
                    </Button>
                  ),
                },
              ]}
              empty={filter || page > 1 ? <Notice title={t('docEmptyFilter')} /> : empty}
            />
            <Pages page={page} change={setPage} limit={documentPage} total={data.total} />
          </>
        )}
      </ResultPanel>
    </Panel>
  )
}

export function SnapshotSelect({
  index,
  active,
  choose,
  reset = false,
  label,
}: {
  index: Index
  active?: string | undefined
  choose: (id: string) => void
  reset?: boolean
  label?: string
}) {
  const { t, locale } = useSessionPage()
  return (
    <Select
      label={label ?? t('docChoose')}
      value={active ?? ''}
      options={[
        ...(reset || !active ? [{ label: t('docNone'), value: '' }] : []),
        ...index.items.map((item) => ({
          value: item.id,
          label: item.title + ' · ' + displayDate(item.createdAt, locale),
        })),
      ]}
      change={choose}
    />
  )
}

export function periodEndingToday(days = 28) {
  const now = Date.now()
  return {
    from: new Date(now - (days - 1) * 86400000).toISOString().slice(0, 10),
    to: new Date(now).toISOString().slice(0, 10),
  }
}
export function PeriodFields({
  value,
  change,
}: {
  value: { from: string; to: string }
  change: (next: { from: string; to: string }) => void
}) {
  const { t } = useSessionPage()
  return (
    <div className="feature-pair">
      <Field
        label={t('docDateFrom')}
        value={value.from}
        type="date"
        change={(from) => change({ ...value, from })}
      />
      <Field
        label={t('docDateTo')}
        value={value.to}
        type="date"
        change={(to) => change({ ...value, to })}
      />
    </div>
  )
}
