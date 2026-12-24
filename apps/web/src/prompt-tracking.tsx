import { useState, type ReactNode } from 'react'
import { belongsTo } from '@crawlfoundry/contracts/documents'
import { useSessionPage } from './context.ts'
import type { Campaign } from './visibility-data.ts'
import { AddPrompt } from './visibility-editor.tsx'
import { useVisibility } from './visibility-query.ts'

type Track = (() => void) | 'done' | undefined
type Asked = {
  question: string
  brand: string | null
  market: Campaign['market']
  language: Campaign['language']
}
type View = { asked: Asked; children: (track: Track) => ReactNode }

function Adding({ asked, global = false, children }: View & { global?: boolean }) {
  const [open, setOpen] = useState(false)
  const { question, brand, market, language } = asked
  return (
    <>
      {children(() => setOpen(true))}
      {open && (
        <AddPrompt
          global={global}
          tracked
          text={question}
          preset={{ market, language, ...(brand && { brand }) }}
          close={() => setOpen(false)}
        />
      )}
    </>
  )
}

function SiteTracking({ asked, writable, children }: View & { writable: boolean }) {
  // The server searches for a part of the text, so the whole question is compared here.
  const known = useVisibility({ text: asked.question.slice(0, 200), tracked: true, page: 1 })
  const tracked = known.data?.questions.some(
    ({ body }) =>
      body.text === asked.question && body.market === asked.market && body.language === asked.language,
  )
  if (tracked) return children('done')
  // Offered only once it is clear that the question is not tracked yet.
  return writable && known.data ? <Adding asked={asked}>{children}</Adding> : children(undefined)
}

// Decides whether a checked question can move into the tracking of a website.
// `tied` means the check belongs to the opened website. A free check needs a
// website of the organization behind its domain.
export function PromptTracking({
  asked,
  domain,
  tied,
  children,
}: View & { domain: string | null; tied: boolean }) {
  const { site, data } = useSessionPage()
  if (tied)
    return site?.modules?.includes('visibility') ? (
      <SiteTracking asked={asked} writable={site.canStart}>
        {children}
      </SiteTracking>
    ) : (
      children(undefined)
    )
  const own =
    domain !== null &&
    data.sites.some(
      (row) => row.canStart && row.modules?.includes('visibility') && belongsTo(domain, row.domain),
    )
  return own ? (
    <Adding asked={asked} global>
      {children}
    </Adding>
  ) : (
    children(undefined)
  )
}
