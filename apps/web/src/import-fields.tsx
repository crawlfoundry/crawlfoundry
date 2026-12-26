import { useRef, useState } from 'react'
import { Button, FileField, Notice, TextArea } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { csvTemplate, importSize, RowError } from './delimited.ts'
import { isWorkbook, readWorkbook } from './xlsx-read.ts'

// Excel saves CSV in the Windows code page, some SEO tools in UTF-16.
function decode(data: ArrayBuffer) {
  const [a, b] = new Uint8Array(data)
  if (a === 0xff && b === 0xfe) return new TextDecoder('utf-16le').decode(data)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data)
  } catch {
    return new TextDecoder('windows-1252').decode(data)
  }
}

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
  maxBytes = importSize,
}: {
  label: string
  hint: string
  columns: readonly string[]
  name: string
  text: string
  change: (text: string, file: boolean) => void
  isFile: boolean
  placeholder?: string
  maxBytes?: number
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
      if (!file || file.size > maxBytes) throw new Error('size')
      const data = await file.arrayBuffer()
      const text = isWorkbook(data) ? await readWorkbook(data) : decode(data)
      if (text.length > maxBytes) throw new Error('size')
      // Control characters mark a spreadsheet or another binary file.
      if (text.includes('\0')) throw new Error('binary')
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
          accept=".csv,.tsv,.xlsx,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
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
        maxLength={maxBytes}
        required
      />
      <div className="sub">{hint}</div>
      {failed && (
        <Notice title={t('kwFileProblem', { size: Math.floor(maxBytes / 1000) })} tone="red" alert />
      )}
    </div>
  )
}
