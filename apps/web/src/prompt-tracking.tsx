import { useState, type ReactNode } from 'react'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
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

function Adding({ asked, sites, children }: View & { sites?: WorkspaceOverview[] }) {
  const [open, setOpen] = useState(false)
  const { question, brand, market, language } = asked
  return (
    <>
      {children(() => setOpen(true))}
      {open && (
        <AddPrompt
          sites={sites}
          text={question}
          preset={{ market, language, ...(brand && { brand }) }}
          close={() => setOpen(false)}
        />
      )}
    </>
  )
}

function SiteTracking({ asked, writable, children }: View & { writable: boolean }) {
  // Match the whole question and its campaign, as when adding it.
  const known = useVisibility({ text: asked.question.slice(0, 200), tracked: true, page: 1 })
  const tracked = known.data?.questions.some(
    ({ body }) =>
      body.text.trim().toLowerCase() === asked.question.trim().toLowerCase() &&
      (!asked.brand || body.brand.trim().toLowerCase() === asked.brand.trim().toLowerCase()) &&
      body.market === asked.market &&
      body.language === asked.language,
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
  sites,
  children,
}: View & { domain: string | null; tied: boolean; sites: WorkspaceOverview[] }) {
  const { site } = useSessionPage()
  if (tied)
    return site?.modules?.includes('visibility') ? (
      <SiteTracking asked={asked} writable={sites.some((row) => row.workspaceId === site.workspaceId)}>
        {children}
      </SiteTracking>
    ) : (
      children(undefined)
    )
  const own = sites.filter((row) => domain !== null && belongsTo(domain, row.domain))
  return own.length ? (
    <Adding asked={asked} sites={own}>
      {children}
    </Adding>
  ) : (
    children(undefined)
  )
}
