import { Fragment, type ReactNode } from 'react'
import { Table } from '@crawlfoundry/ui'
import { cited, namesIn, type Source, type Sources } from './chat-sources.ts'
import { usePage } from './context.ts'

// The few forms an answer may have: paragraphs, lists, tables, bold and code. Links and pictures
// stay plain text, because an address from a crawled page could carry data away.

const bullet = /^\s*(?:[-*•]|\d+[.)])\s+/
const none: Sources = { list: [], of: new Map() }

// The small number behind a figure. It opens the page that shows it.
function Mark({ source: { number, name, route, search } }: { source: Source }) {
  const { t, site, go, href } = usePage()
  const target = { site: site.workspaceId, ...search }
  const label = t('chatSource', { name: t(name) })
  return (
    <a
      className="chat-mark"
      href={href(route, target)}
      title={label}
      aria-label={label}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        go(route, target)
      }}
    >
      {number}
    </a>
  )
}

function marked(text: string, sources: Sources): ReactNode[] {
  const parts: ReactNode[] = []
  let from = 0
  for (const match of text.matchAll(cited)) {
    const found = namesIn(match[0]).map((name) => sources.of.get(name))
    // A name that this answer never read stays as it was written.
    if (found.some((source) => !source)) continue
    parts.push(text.slice(from, match.index))
    for (const source of new Set(found))
      if (source) parts.push(<Mark key={match.index + '-' + source.number} source={source} />)
    from = match.index + match[0].length
  }
  parts.push(text.slice(from))
  return parts
}

function inline(text: string, sources: Sources): ReactNode[] {
  return text.split(/(\*\*[^*\n]+\*\*|(?<![([])`[^`\n]+`(?![)\]]))/).map((part, i) => {
    if (i % 2 === 0) return <Fragment key={i}>{marked(part, sources)}</Fragment>
    if (part.startsWith('**')) return <strong key={i}>{marked(part.slice(2, -2), sources)}</strong>
    const mark = marked(part, sources)
    return mark.length > 1 ? (
      <Fragment key={i}>{mark}</Fragment>
    ) : (
      <code key={i}>{part.slice(1, -1)}</code>
    )
  })
}

type Block = { kind: 'p' | 'ul' | 'ol' | 'table'; lines: string[] }
const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
const divider = /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*(?::?-{2,}:?\s*)?$/

function kindOf(line: string): Block['kind'] {
  if (/^\s*\|.*\|\s*$/.test(line)) return 'table'
  const mark = bullet.exec(line)?.[0]
  return !mark ? 'p' : /\d/.test(mark) ? 'ol' : 'ul'
}
function blocksOf(text: string) {
  // Lines that belong together: a paragraph, the entries of one list or the rows of one table.
  const blocks: Block[] = []
  let open = false
  for (const line of text.split('\n')) {
    const kind = kindOf(line)
    const last = blocks.at(-1)
    if (!line.trim()) open = false
    else {
      const words = kind === 'table' ? line : line.replace(bullet, '').replace(/^#+\s+/, '')
      // The entries of a list may stand apart.
      if (last?.kind === kind && (open || kind === 'ul' || kind === 'ol')) last.lines.push(words)
      else blocks.push({ kind, lines: [words] })
      open = true
    }
  }
  return blocks
}

function Rows({ lines, sources }: { lines: string[]; sources: Sources }) {
  const { t } = usePage()
  const headed = divider.test(lines[1] ?? '')
  const rows = lines.filter((line) => !divider.test(line)).map(cells)
  const head = headed ? rows.shift() : undefined
  return (
    <div className="chat-table" tabIndex={0}>
      <Table caption={t('chatTable')}>
        {head && (
          <thead>
            <tr>
              {head.map((cell, i) => (
                <th key={i} scope="col">
                  {inline(cell.trim(), sources)}
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, n) => (
                <td key={n}>{inline(cell.trim(), sources)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  )
}

export function ChatText({ text, sources = none }: { text: string; sources?: Sources }) {
  return blocksOf(text).map(({ kind, lines }, i) => {
    if (kind === 'table') return <Rows key={i} lines={lines} sources={sources} />
    if (kind === 'p') return <p key={i}>{inline(lines.join('\n'), sources)}</p>
    const List = kind
    return (
      <List key={i}>
        {lines.map((line, n) => (
          <li key={n}>{inline(line, sources)}</li>
        ))}
      </List>
    )
  })
}
