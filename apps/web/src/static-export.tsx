import { useEffect, useRef, useState } from 'react'
import type { SiteImport } from '@crawlfoundry/contracts/audit'
import { Button, Check, FileField, Icon, Select } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import {
  indexExport,
  prepareExport,
  type ExportSelection,
  type ExportIndex,
  type Selection,
} from './first-audit-files.ts'
import { ExportChooser, type ExportChoice } from './export-choice.tsx'

export function FileSelection({
  limit,
  packageId,
  disabled,
  change,
}: {
  limit: number
  packageId?: SiteImport['packageId']
  disabled: boolean
  change: (files: ExportSelection | undefined) => void
}) {
  const { t, locale } = usePage()
  const size = (bytes: number) =>
    bytes < 1024
      ? bytes + ' B'
      : (bytes / 1024).toLocaleString(locale, { maximumFractionDigits: 1 }) + ' KiB'
  const [mode, setMode] = useState<'folder' | 'page'>('folder')
  const [selection, setSelection] = useState<Selection>({ status: 'empty' })
  const [index, setIndex] = useState<ExportIndex>()
  const [revision, update] = useState(0)
  const [choice, setChoice] = useState<ExportChoice>()
  const [selectFirst, setSelectFirst] = useState(false)
  const [editing, setEditing] = useState(false)
  const reading = useRef<AbortController | null>(null)
  useEffect(() => () => reading.current?.abort(), [])
  const folder = mode === 'folder'
  const locked = disabled || selection.status === 'reading'
  function clear() {
    reading.current?.abort()
    setSelection({ status: 'empty' })
    setIndex(undefined)
    setEditing(false)
    setChoice(undefined)
    change(undefined)
  }
  function pick(files: File[]) {
    if (locked) return
    clear()
    if (!files.length) return
    const pages = indexExport(files, folder)
    if (pages.status === 'invalid') {
      setSelection(pages)
      return
    }
    setIndex(pages)
    update((old) => old + 1)
    if (folder && (selectFirst || pages.pages.length > limit)) {
      setEditing(true)
      return
    }
    read(pages)
  }
  function read(pages: ExportIndex, paths?: Set<string>) {
    const controller = new AbortController()
    reading.current = controller
    setSelection({ status: 'reading' })
    setEditing(false)
    prepareExport(pages, folder, { pageLimit: limit, packageId }, controller.signal, paths)
      .then((result) => {
        if (controller.signal.aborted) return
        if (result.status === 'invalid') setSelection(result)
        else {
          setSelection(result.preview)
          change({ files: result.files, ...(result.subset && { subset: true }) })
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setSelection({ status: 'invalid', code: 'badExport' })
      })
  }
  return (
    <section className="export-box stack compact" aria-label={t('exportFiles')}>
      {!editing && (
        <>
          <Select
            label={t('source')}
            value={mode}
            disabled={locked}
            options={[
              { value: 'folder', label: t('faFolderMode') },
              { value: 'page', label: t('faFileMode') },
            ]}
            change={(v) => {
              if (locked) return
              clear()
              setMode(v)
            }}
          />
          {folder && !index && (
            <Check
              label={t('faChooseFirst')}
              checked={selectFirst}
              change={setSelectFirst}
              disabled={locked}
            />
          )}
          <FileField
            key={mode}
            accept=".html,text/html"
            label={t(folder ? 'faFolder' : 'faFile')}
            folder={folder}
            disabled={locked}
            change={pick}
          />
        </>
      )}
      {editing && index && (
        <ExportChooser
          key={revision}
          previous={choice}
          index={index}
          limit={limit}
          size={size}
          apply={(next, paths) => {
            setChoice(next)
            read(index, paths)
          }}
        />
      )}
      {selection.status === 'invalid' && (
        <p className="fa-error" role="alert">
          <Icon name="warning" />
          <span>
            {t(
              selection.code,
              selection.args?.path === '/' ? { path: t('faHomepage') } : selection.args,
            )}
          </span>
        </p>
      )}
      {selection.status === 'reading' ? (
        <p className="sub" role="status">
          {t('faReading')}
        </p>
      ) : selection.status === 'ready' ? (
        <>
          <details className="fa-preview" open={selection.pages.length <= 5}>
            <summary>
              <span role="status">
                {t('faReady', {
                  count: selection.pages.length,
                  size: size(selection.bytes),
                })}
              </span>
            </summary>
            <ul tabIndex={selection.pages.length > 3 ? 0 : undefined}>
              {selection.pages.map((item) => (
                <li key={item.path}>
                  <bdi>{item.path}</bdi>
                  <span className="sub">{size(item.bytes)}</span>
                </li>
              ))}
            </ul>
          </details>
          {selection.ignored > 0 && (
            <p className="sub">{t('faIgnored', { count: selection.ignored })}</p>
          )}
          {index && selection.pages.length < index.pages.length && (
            <p className="sub">
              {t('faPartial')} {t('faPartialRetention')}
            </p>
          )}
        </>
      ) : !editing ? (
        <p className="sub">{t(folder ? 'exportLimits' : 'singleLimit', { limit })}</p>
      ) : null}
      {index && (
        <div className="feature-row split">
          {folder && !editing && index.pages.length > 1 && (
            <Button
              variant="link"
              disabled={locked}
              onClick={() => {
                change(undefined)
                setSelection({ status: 'empty' })
                setEditing(true)
              }}
            >
              {t('faEditChoice')}
            </Button>
          )}
          <Button className="fa-clear" variant="link" icon="close" disabled={disabled} onClick={clear}>
            {t('faClear')}
          </Button>
        </div>
      )}
    </section>
  )
}
