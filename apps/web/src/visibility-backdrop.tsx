import type { ReactNode } from 'react'
import { GhostChart, Panel, Share, Table } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import type { Tab } from './visibility-start.tsx'
import { Meters, Rated, share } from './visibility-parts.tsx'

// The finished page behind whatever is still missing: the real cards with shapes in place of
// figures. It is blurred and nothing in it can be reached or read out.
const heights = [64, 45, 43, 29]
const names = ['ChatGPT', 'Perplexity', 'AI Overviews', 'AI Mode']
const cells = ['2.', 'x', '1.', '', '3.', 'x', '', '1.', '2.', '1.', 'x', '', '1.']

export function Backdrop({ tab }: { tab: Tab | 'find' }): ReactNode {
  const { t, site } = usePage()
  if (tab === 'find')
    return (
      <Rows
        first={t('kvQuestion')}
        columns={[t('ktSearches'), t('kvCourse'), t('kfSource')]}
        label={t('kvTabQuestions')}
        count={9}
      />
    )
  if (tab === 'questions')
    return (
      <Rows
        first={t('kvQuestion')}
        columns={[...names, t('kvNamed')]}
        label={t('kvTabQuestions')}
        count={9}
      />
    )
  if (tab === 'sources')
    return (
      <div className="kv-overview">
        <Lead title={t('kvLinkedYou')} />
        <Rows
          first={t('kvPage')}
          columns={[t('kvAnswers'), t('kvShare'), t('kvTabQuestions')]}
          label={t('kvTabSources')}
          count={4}
        />
      </div>
    )
  if (tab === 'topics')
    return (
      <div className="kv-overview">
        <Lead title={t('kvNamed')} />
        <Rows
          first={t('ktTopic')}
          columns={[t('kvNamed'), t('kvCourse'), t('kvLeader')]}
          label={t('kvTabTopics')}
          count={4}
        />
      </div>
    )
  return (
    <div className="kv-overview">
      <Lead title={t('kvNamed')} />
      <div className="kv-row">
        <Shares title={t('kvBrands')} names={[t('kvRivals'), t('kvYou'), t('kvOthers')]} />
        <Shares title={t('kvAssistants')} names={names} />
        <Shares title={t('kvTabSources')} names={[t('kvRivals'), t('kvOthers'), site.domain]} />
      </div>
    </div>
  )
}

function Lead({ title }: { title: string }) {
  const { t, locale } = usePage()
  return (
    <div className="kv-row lead">
      <Panel className="kv-card kv-named" title={title}>
        <div className="kv-figure">
          <p className="kv-big">
            <strong>{share(45, locale)}</strong>
          </p>
          <p className="kv-verdict">{t('kvFair')}</p>
        </div>
      </Panel>
      <GhostChart label={t('kvCourse')} />
    </div>
  )
}

function Shares({ title, names }: { title: string; names: string[] }) {
  return (
    <Panel className="kv-card" title={title}>
      <Meters
        label={title}
        rows={names.map((name, i) => ({
          ...{ id: name, name, percent: heights[i] ?? 0, look: 'kv-tone-0' },
          tip: { title: name, rows: [] },
        }))}
      />
    </Panel>
  )
}

function Rows({
  first,
  columns,
  label,
  count,
}: {
  first: string
  columns: string[]
  label: string
  count: number
}) {
  const { t } = usePage()
  return (
    <Panel className="kv-ghost">
      <Table caption={label}>
        <thead>
          <tr>
            <th>{first}</th>
            {columns.map((column) => (
              <th key={column}>{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: count }, (_, row) => (
            <tr key={row}>
              <td>
                <Share className="kv-line" value={92 - ((row * 23) % 45)} />
              </td>
              {columns.map((column, i) => {
                const cell = cells[(row * columns.length + i) % cells.length]
                return (
                  <td key={column}>
                    <Rated tone={cell ? (cell === 'x' ? 'bad' : 'good') : undefined}>
                      {cell === 'x' ? t('kvNo') : cell || '–'}
                    </Rated>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </Table>
    </Panel>
  )
}
