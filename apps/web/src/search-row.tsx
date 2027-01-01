import { Icon } from '@crawlfoundry/ui'
import { marked, type SearchRow } from './search-rows.ts'

// What a match says, in the list of the field and in the bar beside the page.
export function RowText({
  row,
  words,
}: {
  // verb: what happens with a name that was typed. It stays when a long one is cut.
  row: Pick<SearchRow, 'icon' | 'name' | 'detail'> & { verb?: string }
  words: string[]
}) {
  return (
    <>
      <Icon name={row.icon} />
      <bdi className="truncate">
        {marked(row.name, words).map((part, i) => (i % 2 ? <b key={i}>{part}</b> : part))}
      </bdi>
      {row.verb && (
        <>
          {' '}
          <span className="search-verb">{row.verb}</span>
        </>
      )}
      {row.detail && (
        <>
          {/* The space keeps both apart in the name a screen reader says. */}{' '}
          <span className="search-detail">{row.detail}</span>
        </>
      )}
    </>
  )
}
