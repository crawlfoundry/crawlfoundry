import { useRef, useState } from 'react'
import { Button, FileField, Notice, TextArea } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { csvTemplate, importSize, RowError } from './delimited.ts'

export function ImportError({ error }: { error: unknown }) {
  const { t } = usePage()
  return error ? (
    <Notice
      title={error instanceof RowError ? t('kwInvalidLine', { line: error.row }) : t('kwInvalid')}
      tone="red"
      alert
    />
  ) : null
}

export function ImportFields({
  label,
  hint,
  columns,
  name,
  text,
  change,
  isFile,
  placeholder,
}: {
  label: string
  hint: string
  columns: readonly string[]
  name: string
  text: string
  change: (text: string, file: boolean) => void
  isFile: boolean
  placeholder?: string
}) {
  const { t } = usePage()
  const [failed, setFailed] = useState(false)
  const version = useRef(0)
  function edit(value: string, file: boolean) {
    version.current++
    setFailed(false)
    change(value, file)
  }
  async function select(file?: File) {
    const current = ++version.current
    change('', true)
    try {
      if (!file || file.size > importSize) throw new Error('size')
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      if (version.current === current) edit(text, true)
    } catch {
      if (version.current === current) setFailed(true)
    }
  }
  return (
    <div className="stack compact">
      <div className="feature-row">
        <FileField
          label={t('kwCsv')}
          accept=".csv,.tsv,text/csv,text/tab-separated-values"
          change={(files) => {
            select(files[0]).catch(() => setFailed(true))
          }}
        />
        <Button variant="link" icon="download" onClick={() => csvTemplate(columns, name)}>
          {t('kwCsvExample')}
        </Button>
        {isFile && (
          <Button variant="ghost" onClick={() => edit('', false)}>
            {t('kwPaste')}
          </Button>
        )}
      </div>
      <TextArea
        label={isFile ? t('kwCsvOnly') : label}
        value={text}
        change={(value) => edit(value, isFile)}
        placeholder={isFile ? columns.join(',') : (placeholder ?? '')}
        maxLength={importSize}
        required
      />
      <div className="sub">{hint}</div>
      {failed && <Notice title={t('kwInvalid')} tone="red" alert />}
    </div>
  )
}
