import { z } from 'zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { GoogleInvoice, textPayer } from '@crawlfoundry/contracts/ai-payer'
import { TextPreview } from '@crawlfoundry/contracts/connect-installation'
import type { WriteCompanyBrief } from '@crawlfoundry/contracts/company'
import { DocumentId, Profile } from '@crawlfoundry/contracts/documents'
import { read, RequestError } from './api.ts'
import { actionClient, Missing, optional } from './action-client.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'

// Browser copy of the company routes (contracts/company). An older server has
// none of them. Extra fields of a newer one never break the page.
const version = z.int().nonnegative()
const at = z.int().positive()
const text = (max: number) => z.string().max(max)
export const companyFields = ['brand', 'offer', 'audience', 'tone', 'goals'] as const
const Field = z.enum(companyFields)
export type CompanyField = z.infer<typeof Field>
const Source = z.object({ source: text(60), ref: text(1000), quote: text(240) })
export type CompanySource = z.infer<typeof Source>
const Overview = z.object({
  workspaceId: WorkspaceId,
  canManage: z.boolean(),
  profile: z.object({ id: DocumentId, version }).nullable(),
  goal: z.object({ id: DocumentId, version, title: text(200), content: text(4000) }).nullable(),
  proposal: z
    .object({
      id: z.uuid(),
      changedSince: z.boolean(),
      body: z.object({
        statements: z
          .array(z.object({ field: Field, text: text(600), sources: z.array(Source).max(5) }))
          .max(20),
        questions: z.array(z.object({ field: Field, text: text(300) })).max(10),
        // The whole list as it would be afterwards.
        wordList: z
          .object({ words: Profile.shape.words.unwrap(), sources: z.array(Source).max(5) })
          .optional(),
      }),
    })
    .nullable(),
  rejectedAt: at.nullable(),
  analysis: PackageId.nullable(),
})
export type Company = z.infer<typeof Overview>
export type CompanyProposal = NonNullable<Company['proposal']>
export type CompanyDecision =
  | {
      decision: 'accept'
      proposalId: string
      documentId: DocumentId
      version: number | null
      title: string
      profile: Profile
      goal: { documentId: DocumentId; version: number | null; title: string; content: string } | null
    }
  | { decision: 'reject'; proposalId: string; note: string | null }

// The text of the setup. Null while the server cannot offer it.
const Paid = z
  .object({ cents: z.int().nonnegative(), exact: z.boolean(), open: z.boolean().optional() })
  .nullable()
  .optional()
export type BriefPaid = z.infer<typeof Paid>
const Brief = z.object({
  text: text(4000).nullable(),
  paid: Paid,
  offer: z
    .object({
      connect: TextPreview.optional(),
      ...textPayer,
      google: GoogleInvoice.optional(),
      maximumCents: z.int().nonnegative(),
      stored: z.boolean(),
      automatic: z.boolean(),
      balance: z.enum(['enough', 'short']).nullable(),
      address: z.boolean(),
    })
    .nullable(),
})
export type BriefOffer = NonNullable<z.infer<typeof Brief>['offer']>
const BriefText = z.union([
  z.object({ status: z.literal('ready'), text: text(4000), paid: Paid }),
  z.object({ status: z.enum(['open', 'little', 'unreachable', 'failed', 'model_price']), paid: Paid }),
])
export type BriefText = z.infer<typeof BriefText>

export function useCompanyRoute() {
  const { data, site } = usePage()
  const { send } = actionClient(data.identity.session, site, undefined, () => Promise.resolve())
  return (rest = '', options?: Parameters<typeof send>[1]) =>
    send('/workspaces/' + site.workspaceId + '/company' + rest, options)
}

// Null while the server does not know the route or the knowledge area is off.
export function useCompany() {
  const { site } = usePage()
  const send = useCompanyRoute()
  return useSiteQuery(
    ['company'],
    async (signal) => {
      const company = await optional(read(send('', { signal }), Overview))
      if (company && company.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      return { company }
    },
    site.modules?.includes('knowledge') === true,
  )
}

// Reads what is stored and, when the server allows it, lets it write the text
// once. The server answers a repeated automatic call without a second payment.
export function useCompanyBrief(
  enabled: boolean,
  selection: WriteCompanyBrief['selection'] | null,
  // From the balance, although an own AI is chosen.
  payWith?: 'wallet',
) {
  const { data, site, locale } = usePage()
  const send = useCompanyRoute()
  const language = locale === 'de' ? 'de' : 'en'
  const write = (
    input: Pick<
      WriteCompanyBrief,
      'automatic' | 'maximumCents' | 'request' | 'source' | 'connect' | 'way' | 'planStamp' | 'payWith'
    >,
    signal?: AbortSignal,
  ) =>
    read(
      send('/brief/text', {
        method: 'POST',
        body: {
          ...input,
          selection:
            selection ?? (input.connect || input.planStamp || input.payWith ? { policy: 'auto' } : null),
          language,
        },
        ...(signal && { signal }),
      }),
      BriefText,
    )
  const view = useSiteQuery(
    ['company-brief', selection, payWith ?? null],
    async (signal) => ({
      brief: await optional(
        read(
          send('/brief', { method: 'POST', body: { selection, ...(payWith && { payWith }) }, signal }),
          Brief,
        ),
      ),
    }),
    enabled,
    ({ brief }) => brief?.paid?.open === true,
  )
  const offer = view.data?.brief?.offer ?? undefined
  const automatic = enabled && view.data?.brief?.text === null && offer?.automatic === true && !payWith
  // Not one of the shared site queries. Saving the team refreshes those and would
  // wait for this slow call.
  const reading = useQuery({
    queryKey: ['company-brief-text', data.identity.session, site.workspaceId, language],
    queryFn: ({ signal }) => {
      const { maximumCents } = offer!
      const source = { kind: 'stored' } as const
      const request = crypto.randomUUID()
      return write({ automatic: true, maximumCents, request, source }, signal)
    },
    enabled: automatic,
    staleTime: Infinity,
    retry: false,
  })
  const written = reading.data?.status === 'ready' ? reading.data.text : undefined
  return {
    write,
    refresh: view.refetch,
    error: view.error,
    offer,
    text: view.data?.brief?.text ?? written,
    paid: (reading.dataUpdatedAt > view.dataUpdatedAt ? reading.data : view.data?.brief)?.paid,
    loading: enabled && (view.isLoading || (automatic && reading.isLoading)),
    // It looked at the website and found too little.
    tried: !!reading.data || reading.isError,
  }
}

export function useCompanyCommands() {
  const cache = useQueryClient()
  const send = useCompanyRoute()
  async function tell<T>(path: string, body: unknown, schema: z.ZodType<T>) {
    const value = await optional(read(send(path, { method: 'POST', body }), schema))
    // The proposal is gone or the server is older. Never reload the session for it.
    if (value === null) throw new Missing()
    return value
  }
  async function post<T>(path: string, body: unknown, schema: z.ZodType<T>) {
    const value = await tell(path, body, schema)
    await cache.invalidateQueries({ queryKey: ['feature'] })
    return value
  }
  return {
    // Free. The person starts the task afterwards with the usual price preview.
    analyse: async () => (await post('/analysis', {}, z.object({ packageId: PackageId }))).packageId,
    confirm: (documentId: string, text: string) =>
      post('/profile', { documentId, text }, z.object({ profileVersion: version })),
    // The caller reads again once it has told the person.
    decide: (body: CompanyDecision) =>
      tell('/decision', body, z.object({ status: z.enum(['accepted', 'rejected', 'same']) })),
  }
}
