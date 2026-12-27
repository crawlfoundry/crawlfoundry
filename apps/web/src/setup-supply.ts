import type { SetupSources } from '@crawlfoundry/contracts/provider-settings'
import type { ConnectView } from '@crawlfoundry/contracts/connect-installation'
import { supplierNames, type DataSupplier } from '@crawlfoundry/contracts/data-suppliers'
import type { SetupProgress } from '@crawlfoundry/contracts/session'
import type { SignupRequests } from '@crawlfoundry/contracts/signup'
import type { Feature } from '@crawlfoundry/contracts/modules'
import type { SymbolName } from '@crawlfoundry/ui'
import type { z } from 'zod'
import type { Label } from './messages.ts'

// Where SEO data, AI and emails come from: from Connect, from own accesses or not at all yet.
type Sources = z.infer<typeof SetupSources>
export type SourcePart = 'seo' | 'ai' | 'mail'
export type ConnectPart = keyof Sources['offers']
export type Provider = Sources['providers'][number]['provider']
export type Way = 'connect' | 'own'
const sourceParts: readonly SourcePart[] = ['seo', 'ai', 'mail']
export const sourceIcons = { seo: 'trend', ai: 'bot', mail: 'mail' } as const satisfies Record<
  SourcePart,
  SymbolName
>
export const sourceNames = { seo: 'fsSeo', ai: 'fsAi', mail: 'fsMail' } as const satisfies Record<
  SourcePart,
  Label
>

export const liveOf = (view: ConnectView | undefined) =>
  view?.link && view.link.state !== 'ended' ? view.link : undefined

// Through Connect the second supplier only sells figures of keywords.
const supplies = { dataforseo: 'fsSeoWhat', seranking: 'fsSeoFigures' } as const satisfies Record<
  DataSupplier,
  Label
>
// One supplier needs no name, two are told apart by it.
export const suppliersOf = ({ offersSuppliers }: Sources) =>
  offersSuppliers.length > 1
    ? offersSuppliers.map((id) => ({ name: supplierNames[id], text: supplies[id] }))
    : []

const connectParts: readonly ConnectPart[] = ['seo', 'answers', 'texts', 'agents', 'mail']
// What somebody chose on the page and the server does not know yet.
export type Wish = { own?: boolean | undefined; ways?: Partial<Record<SourcePart, Way>> | undefined }
export type Supply = ReturnType<typeof supplyOf>
export function supplyOf(sources: Sources, view: ConnectView | undefined, wish: Wish = {}) {
  // Only what the server offers ever shows, also before anything is connected.
  const offer = connectParts.filter((part) => sources.available && sources.offers[part])
  const link = liveOf(view)
  const linked = !!link && offer.length > 0
  const chosen = view?.sources
  const { uses } = sources
  const mixed = linked && (chosen?.data.source === 'own_key' || chosen?.answers.source === 'own_key')
  const already = !linked && (uses.seo === 'own' || uses.answers === 'own')
  // Connect is chosen until somebody prefers own accesses or has them.
  const open = !offer.length || mixed || (wish.own ?? already)
  const wayOf = (part: SourcePart): Way => {
    if (!offer.length || (part === 'mail' && !offer.includes('mail'))) return 'own'
    if (!open) return 'connect'
    if (part === 'mail')
      return linked && uses.mail === 'connect' ? 'connect' : (wish.ways?.mail ?? 'own')
    if (linked)
      return chosen?.[part === 'seo' ? 'data' : 'answers'].source === 'connect' ? 'connect' : 'own'
    return wish.ways?.[part] ?? 'own'
  }
  const ways = { seo: wayOf('seo'), ai: wayOf('ai'), mail: wayOf('mail') }
  // The link counts from the moment it is confirmed, also while its balance is still empty.
  const connected = link?.state === 'active'
  const readyOf = (part: SourcePart) =>
    ways[part] === 'connect' ? connected : uses[part === 'ai' ? 'answers' : part] === 'own'
  // Emails belong to this page only where they are chosen here.
  const parts = sourceParts.filter((part) => part !== 'mail' || open || offer.includes('mail'))
  return {
    offer,
    linked,
    connected,
    open,
    ways,
    ready: { seo: readyOf('seo'), ai: readyOf('ai'), mail: readyOf('mail') },
    parts,
    all: !open || parts.every((part) => ways[part] === 'connect'),
  }
}
// The name says what the page decides: emails only where they are chosen here.
export const sourcesName = ({ parts }: Supply) => (parts.includes('mail') ? 'fsSources' : 'fsSourcesFew')
export const configured = ({ providers }: Sources, ...wanted: Provider[]) =>
  providers.some((entry) => entry.configured && wanted.includes(entry.provider))

export type MailRole = 'own' | 'codes' | 'extra'
// The own mail server stands in one place only: on the page of the sources with own accesses,
// otherwise among the connections. own: Connect sends nothing. codes: new accounts wait for their
// code. extra: invitations and passwords also work as a link.
export const mailRole = (
  { open, ways, offer }: Supply,
  registration: SignupRequests['way'] | undefined,
): MailRole | undefined =>
  open && ways.mail === 'own'
    ? undefined
    : !offer.includes('mail')
      ? 'own'
      : registration === 'code'
        ? 'codes'
        : 'extra'
// Agents and texts need a key of their own while Connect only answers questions.
export const wantsModels = (supply: Supply, modules: readonly Feature[]) =>
  supply.ways.ai === 'connect' &&
  ((modules.includes('agents') && !supply.offer.includes('agents')) ||
    (modules.includes('content') && !supply.offer.includes('texts')))

// Only a platform needs payments. Whoever takes them already finds them here as well.
export const takesPayments = (mode: SetupProgress['mode'], payer: unknown) =>
  mode === 'platform' || !!payer
