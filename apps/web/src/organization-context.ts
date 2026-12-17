import type {
  OrganizationChange,
  OrganizationResult,
  OrgView,
} from '@crawlfoundry/contracts/organization'
import type { Page } from './context.ts'
export type OrganizationPage<T extends OrgView = OrgView> = Pick<
  Page,
  | 't'
  | 'locale'
  | 'data'
  | 'feed'
  | 'generation'
  | 'go'
  | 'openSite'
  | 'href'
  | 'search'
  | 'path'
  | 'connected'
  | 'sample'
> & {
  view: T
  change: (command: OrganizationChange) => Promise<OrganizationResult>
}
