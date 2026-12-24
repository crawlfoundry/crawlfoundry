import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { RecoveryReview } from '@crawlfoundry/contracts/recovery'
import { atomicFile, localFile } from './files.ts'

const digest = z.string().regex(/^[0-9a-f]{64}$/)
const id = z.uuid().toLowerCase()
const account = z.string().regex(/^[A-Za-z0-9._-]{1,200}$/)
const snapshot = z
  .strictObject({
    operator: digest,
    owners: z.array(z.strictObject({ organization: id, account: digest, digest })),
    keywordJournal: digest.optional(),
    fingerprint: digest,
  })
  .refine(
    ({ operator, owners, keywordJournal, fingerprint }) =>
      new Set(owners.map((o) => o.organization)).size === owners.length &&
      createHash('sha256')
        .update(JSON.stringify(keywordJournal ? [operator, owners, keywordJournal] : [operator, owners]))
        .digest('hex') === fingerprint,
  )
export const RoleEvidence = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('source'), sourceEpoch: id, roles: snapshot }),
  // Older controllers stored only the mode. Reading it cannot authorize a new release.
  z.strictObject({ mode: z.literal('manual'), review: RecoveryReview.optional() }),
])
export type RoleEvidence = z.infer<typeof RoleEvidence>
type Target = { home: string; id: string; epoch: string }
const path = (i: Target) => join(i.home, 'recovery-roles.json')
const keyPath = (i: Target) => join(i.home, 'secrets', 'recovery-roles')
const maxBytes = 5 * 1024 * 1024

export function privateText(file: string, limit: number) {
  const info = lstatSync(file)
  if (!info.isFile() || info.size > limit || (process.platform !== 'win32' && (info.mode & 0o077) !== 0))
    throw new Error('Review the private recovery record')
  return readFileSync(file, 'utf8')
}

export function readRecoveryReview(
  file: string | undefined,
  info: { source: string; target: string; epoch: string; at: number; fingerprint?: string | undefined },
  approved?: Extract<RoleEvidence, { mode: 'manual' }>,
) {
  if (!file) throw new Error('Supply the independent reconciliation with --recovery-review FILE')
  // Only an already released legacy installation can lack an archive fingerprint.
  if (!info.fingerprint && !approved)
    throw new Error('Restore the original archive again to confirm its fingerprint')
  const raw = privateText(file, maxBytes)
  const review = RecoveryReview.parse(
    JSON.parse(raw, (_key: string, value: unknown, context?: { source?: string }) => {
      if (typeof value === 'number' && String(value) !== context?.source)
        throw new Error('Use plain integer timestamps')
      return value
    }),
  )
  if (!review.erasureReceiptsSha256)
    throw new Error('Supply erasureReceiptsSha256 even for an empty erasure list')
  // The record is flat. Reject repeated names, including escaped duplicates.
  if (
    raw.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length !== Object.keys(review).length + 1 ||
    review.source !== info.source ||
    review.target !== info.target ||
    review.epoch !== info.epoch ||
    review.backupAt !== info.at ||
    (info.fingerprint !== undefined && review.archiveSha256 !== info.fingerprint) ||
    (approved?.review !== undefined && review.archiveSha256 !== approved.review.archiveSha256) ||
    (approved?.review?.erasureReceiptsSha256 !== undefined &&
      review.erasureReceiptsSha256 !== approved.review.erasureReceiptsSha256) ||
    review.reviewedAt > Date.now()
  )
    throw new Error('Check the recovery review against the original archive and this destination')
  return review
}

// Only the local controller reads this per-recovery key. In particular, a
// replacement document cannot change a checked source to manual verification.
function tag(i: Target, source: string, evidence: RoleEvidence) {
  const key = Buffer.from(digest.parse(privateText(keyPath(i), 64)), 'hex')
  return createHmac('sha256', key)
    .update(JSON.stringify([source, i.id, i.epoch, evidence]))
    .digest()
}

// Save the check before retiring the previous operator. Subsequent approvals
// must use the same source, destination and recovery epoch, even after a crash.
export function saveRoles(i: Target, source: string, evidence: RoleEvidence) {
  const checked = RoleEvidence.parse(evidence)
  if (existsSync(path(i))) {
    const previous = readRoles(i, source)
    if (
      previous.mode !== checked.mode ||
      (previous.mode === 'manual' &&
        checked.mode === 'manual' &&
        previous.review?.erasureReceiptsSha256 !== undefined &&
        previous.review.erasureReceiptsSha256 !== checked.review?.erasureReceiptsSha256) ||
      (previous.mode === 'source' &&
        checked.mode === 'source' &&
        previous.sourceEpoch !== checked.sourceEpoch)
    )
      throw new Error('Keep the original recovery evidence')
  }
  if (!existsSync(keyPath(i))) localFile(keyPath(i), randomBytes(32).toString('hex'))
  const record = JSON.stringify({
    source,
    target: i.id,
    epoch: i.epoch,
    evidence: checked,
    tag: tag(i, source, checked).toString('hex'),
  })
  if (Buffer.byteLength(record) > maxBytes) throw new Error('Recovery record too large')
  atomicFile(path(i), record)
}
export function readRoles(i: Target, source: string) {
  const record = z
    .strictObject({
      source: z.literal(source),
      target: z.literal(i.id),
      epoch: z.literal(i.epoch),
      evidence: RoleEvidence,
      tag: digest,
    })
    .parse(JSON.parse(privateText(path(i), maxBytes)))
  if (!timingSafeEqual(Buffer.from(record.tag, 'hex'), tag(i, source, record.evidence)))
    throw new Error('Recovery evidence does not match this installation')
  return record.evidence
}

export function organizationProof(state: RoleEvidence, organization: string, verified?: string) {
  const org = id.parse(organization)
  if (state.mode === 'source') {
    if (verified !== undefined) throw new Error('Use the role verified by the stopped source')
    const match = state.roles.owners.find((o) => o.organization === org)
    if (!match) throw new Error('No confirmed current owner for this organization')
    return match.digest
  }
  if (!verified)
    throw new Error(
      'Verify the current owner independently and supply --verified-owner ORGANIZATION_ID:ACCOUNT_ID',
    )
  const [team, userId] = z.tuple([id, account]).parse(verified.split(':'))
  if (team !== org) throw new Error('Verify the exact organization and owner')
  return { userId, organization: team }
}

export function recoveryProofs(
  state: RoleEvidence,
  organization?: string,
  verifiedOperator?: string,
  verifiedOwner?: string,
) {
  if (state.mode === 'source' && verifiedOperator !== undefined)
    throw new Error('Use the operator verified by the stopped source')
  if (state.mode === 'manual' && !verifiedOperator)
    throw new Error(
      'Verify the installation operator independently and supply --verified-operator ACCOUNT_ID',
    )
  if (!organization && verifiedOwner !== undefined) throw new Error('Select the verified organization')
  const operatorProof =
    state.mode === 'source'
      ? state.roles.operator
      : { userId: account.parse(verifiedOperator), organization: null }
  return {
    operatorProof,
    ...(state.mode === 'manual' && state.review ? { review: state.review } : {}),
    ...(state.mode === 'source' && state.roles.keywordJournal
      ? { keywordJournal: state.roles.keywordJournal }
      : {}),
    ...(organization
      ? { organization, ownerProof: organizationProof(state, organization, verifiedOwner) }
      : {}),
  }
}

export type RecoveryRequest = {
  email: string
  organization?: string | undefined
  verifiedOperator?: string | undefined
  verifiedOwner?: string | undefined
  reviewFile?: string | undefined
}
type Controller = (command: Record<string, unknown>) => unknown

function checkRecovery(run: Controller, cmd: Record<string, unknown>) {
  try {
    return run(cmd)
  } catch (cause) {
    throw new Error(
      'Check current roles and reconcile pending work and keyword bookings. Use a matching backup.',
      { cause },
    )
  }
}

export function preflightRoles(state: RoleEvidence, request: RecoveryRequest, run: Controller) {
  if (state.mode === 'manual' && !state.review) throw new Error('Independent recovery review required')
  const { email, organization, verifiedOperator, verifiedOwner } = request
  const admission = { email, ...recoveryProofs(state, organization, verifiedOperator, verifiedOwner) }
  const result = checkRecovery(run, { action: 'preflight', ...admission })
  const ready = z.strictObject({ ready: z.literal(true) })
  if (state.mode === 'manual') {
    ready.parse(result)
    return admission
  }
  const target = ready.extend({ organizations: z.array(id), accounts: z.array(digest) }).parse(result)
  const available = new Set(target.accounts)
  const owners = new Map(state.roles.owners.map((o) => [o.organization, o.account]))
  for (const team of target.organizations) {
    const account = owners.get(team)
    if (!account || !available.has(account))
      throw new Error(
        'Current owner unavailable in the archive for organization ' + team + '. Use a newer backup.',
      )
  }
  return admission
}

export function requireActiveSource(home: string) {
  if (existsSync(join(home, 'retired'))) throw new Error('This installation has been retired')
}

export function retireSource(
  i: Target,
  old: Target,
  request: RecoveryRequest,
  target: Controller,
  source: Controller,
) {
  const lock = join(old.home, 'retired')
  const retiring = existsSync(lock)
  if (retiring && readFileSync(lock, 'utf8') !== i.id)
    throw new Error('A different recovery was selected')
  const state = retiring
    ? readRoles(i, old.id)
    : RoleEvidence.parse({
        mode: 'source',
        sourceEpoch: old.epoch,
        roles: checkRecovery(source, { action: 'recovery-roles', targetEpoch: i.epoch }),
      })
  if (state.mode !== 'source' || state.sourceEpoch !== old.epoch)
    throw new Error('Recovery evidence does not match the previous installation')
  const admission = preflightRoles(state, request, target)
  if (!retiring) {
    saveRoles(i, old.id, state)
    localFile(lock, i.id)
  }
  const { fingerprint } = state.roles
  const result = z
    .discriminatedUnion('retired', [
      z.strictObject({
        retired: z.literal(true),
        receipts: z.array(digest),
        retiredConnect: z
          .strictObject({ sourceEpoch: z.literal(old.epoch), targetEpoch: z.literal(i.epoch), id })
          .optional(),
      }),
      z.strictObject({
        retired: z.literal(false),
        reason: z.literal('roles_changed'),
        targetEpoch: z.literal(i.epoch),
        fingerprint: z.literal(fingerprint),
      }),
    ])
    .parse(source({ action: 'retire', targetEpoch: i.epoch, fingerprint }))
  if (!result.retired) {
    // Only the transaction's definite refusal can release this target's lock.
    // An interrupted process or an invalid reply always leaves it in place.
    if (readFileSync(lock, 'utf8') === i.id) unlinkSync(lock)
    throw new Error(
      'Current roles changed or keyword orders no longer match. Recheck the stopped source.',
    )
  }
  return {
    receipts: result.receipts,
    admission,
    ...(result.retiredConnect && { retiredConnect: result.retiredConnect }),
  }
}
