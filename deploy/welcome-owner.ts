import { z } from 'zod'
import {
  WelcomeOwner,
  WelcomePeer,
  type WelcomePeerCheck,
  WelcomeReview,
} from '@crawlfoundry/contracts/welcome-owner'
import { approvalHash } from './supplier-contract.ts'
import { lockInstallation } from './lock.ts'

const path = z.string().min(1)
const review = z.strictObject({
  home: path,
  'relay-home': path,
  'local-home': path,
  email: WelcomeOwner.shape.email,
  organization: WelcomeOwner.shape.organization,
  grant: WelcomePeer.shape.grant,
})
const record = review.extend({
  receipt: z.tuple([path]),
  binding: WelcomeReview.shape.binding,
  confirm: z.literal(true),
})

// Keep the controller's existing Cloud lock and collect both observations
// locally on every invocation. No caller-supplied peer data or remote URL.
export async function reviewWelcomeOwner(
  options: unknown,
  control: (
    home: string,
    command: Omit<z.infer<typeof WelcomePeerCheck>, 'organization'> | z.infer<typeof WelcomeOwner>,
  ) => unknown,
) {
  const v = z.union([review, record]).parse(options)
  const approval =
    'confirm' in v
      ? { binding: v.binding, evidenceHash: approvalHash(v.receipt[0]), confirmed: v.confirm }
      : undefined
  await using relayLock = await lockInstallation(v['relay-home'])
  await using localLock = await lockInstallation(v['local-home'])
  void relayLock
  void localLock
  const read = async (side: 'cloud' | 'local', home: string) => {
    const peer = WelcomePeer.parse(await control(home, { action: 'welcome-peer', side, grant: v.grant }))
    if (peer.side !== side || peer.grant !== v.grant)
      throw new Error('Review the selected Connect grant')
    return peer
  }
  const relay = await read('cloud', v['relay-home'])
  const local = await read('local', v['local-home'])
  return WelcomeReview.parse(
    await control(v.home, {
      action: 'welcome-owner',
      email: v.email,
      organization: v.organization,
      relay,
      local,
      approval,
    }),
  )
}
