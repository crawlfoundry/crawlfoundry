import { useState } from 'react'
import { Button, Dialog } from '@crawlfoundry/ui'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import type { ReportAnswers } from '@crawlfoundry/contracts/shared-reports'
import { displayDate, usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
import { Paged } from './paged.tsx'
import { errorLabel } from './api.ts'
import { refused } from './api-response.ts'
import { ProblemReference } from './evidence.tsx'
import { releaseApi } from './shared-reports-api.ts'

export function useReportAnswers(ids: DocumentId[]) {
  const { site, data, t } = usePage()
  const api = releaseApi(data.identity.session, site)
  const query = useSiteQuery(
    ['report-answers', ids],
    (signal) => api.answers(ids, signal),
    ids.length > 0,
    () => true,
  )
  // What is known stays while a later check fails. The next one follows by itself.
  const known = query.isPlaceholderData || refused(query.error) ? undefined : query.data
  return (id: DocumentId) => {
    // Short, so that it fits where the answers would stand.
    if (query.isError && !known && id === ids[0])
      return (
        <span role="alert">
          <Button
            variant="link"
            title={t(errorLabel(query.error))}
            onClick={() => {
              query.refetch().catch(() => undefined)
            }}
          >
            {t('rpAnswersReload')}
          </Button>
          <ProblemReference error={query.error} />
        </span>
      )
    return <Answers rows={(known ?? []).filter((row) => row.reportId === id)} />
  }
}

function Answers({ rows }: { rows: ReportAnswers }) {
  const { t, locale } = usePage()
  const [open, show] = useState(false)
  if (!rows.length) return null
  const approvals = rows.filter((row) => row.kind === 'approve').length
  const questions = rows.length - approvals
  const label = [
    approvals ? t('rpApprovalCount', { count: approvals }) : null,
    questions ? t('rpQuestionCount', { count: questions }) : null,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <>
      <Button variant="link" onClick={() => show(true)}>
        {label}
      </Button>
      {open && (
        <Dialog title={t('rpReplies')} closeLabel={t('close')} close={() => show(false)}>
          <Paged items={rows} most={1}>
            {(shown) =>
              shown.map((row) => (
                <div className="stack compact rp-answer" key={row.at}>
                  <strong>
                    <bdi>{row.person}</bdi> · {t(row.kind === 'approve' ? 'rpApproved' : 'rpQuestion')}
                  </strong>
                  <span className="sub">
                    {t('rpAnswerVersion', { number: row.version + 1 })} · {displayDate(row.at, locale)}
                  </span>
                  {row.text && (
                    <Paged items={row.text.match(/.{1,120}/gsu) ?? []} most={9}>
                      {(parts) => <bdi>{parts.join('')}</bdi>}
                    </Paged>
                  )}
                </div>
              ))
            }
          </Paged>
        </Dialog>
      )}
    </>
  )
}
