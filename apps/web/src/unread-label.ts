import type { LinkCheckReason } from '@crawlfoundry/contracts/link-checks'
import type { Label } from './messages.ts'

// Why the own crawler could not read a page of another website, in two or three words.
export const unreadLabel = (reason: LinkCheckReason | null): Label =>
  reason === 'robots'
    ? 'srpUnreadRobots'
    : reason === 'denied' || reason === 'status'
      ? 'srpUnreadRefused'
      : reason === 'address'
        ? 'srpUnreadCut'
        : 'srpUnreadOther'
