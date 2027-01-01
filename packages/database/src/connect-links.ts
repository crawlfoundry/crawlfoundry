import type { ConnectAgentReceipt } from '@crawlfoundry/contracts/connect'
import type { CreditTariff } from '@crawlfoundry/contracts/supplier-contract'
import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import type { Organization } from '@crawlfoundry/contracts/organization'
import {
  ConnectedInstallations,
  InstallationOrigin,
  LinkOutcome,
  PairOutcome,
  PairRequest,
  StopReason,
  type ConnectMail,
  type ConnectMailReply,
  type DataRight,
  type DataUse,
  type LinkChange,
  type LinkStatus,
  type PairDecision,
} from '@crawlfoundry/contracts/connect-link'
import { sqlState, StorageError, type Database, type Tx } from './connection.ts'

export type Caller = { link: string; installation: string; key: string; epoch: string }
export type LinkState = 'active' | 'copied' | 'paused' | 'restored' | 'ended'
export type SaleView = {
  saleId: string
  operation: string
  state: 'sent' | 'completed' | 'failed' | 'unresolved'
  product: string
  offer: {
    priceVersion?: number
    ranking?: CreditTariff
    agentHash?: string
    externalUsd: string
    eurPerUsd: string
    maximumCents: number
    supplier: 'dataforseo' | 'openrouter' | 'seranking'
  }
  maximumCents: number
  chargedCents: number | null
  agentAccount?: string
  agent?: ConnectAgentReceipt
  receipt: { chargedUsd: string } | null
  parts: {
    n: number
    state: 'sent' | 'answered' | 'failed' | 'lost'
    requestHash?: string
    served: boolean
    maximumCredits?: number
    usedCredits?: number
    costUsd: string | null
    maximumUsd: string
  }[]
}
export type PartView = {
  priceChanged?: boolean
  state: 'sent' | 'answered' | 'failed' | 'lost' | 'unknown'
  saleId: string
  tags: string[]
  answer: string | null
  costUsd: string | null
}

// One line of the supplier's invoice. Without an ID the charge stays unproven.
export type Receipt = { credits?: number; id: string | null; usd: string; base: string | null }
export type Part = {
  saleId: string
  n: number
  path: string
  tags: string[]
  sentAt: number
  supplier: 'dataforseo' | 'openrouter' | 'seranking'
  maximumUsd: string
}

// The balance and limits of one link. The relay adds the address and signatures.
type LinkRow = Omit<
  LinkStatus,
  'state' | 'fundsUrl' | 'rights' | 'nextRelayKey' | 'tariff' | 'sellableCents'
> & {
  slug: string
  // What the operator's purchase limit leaves this month, at supplier cost.
  supplyCents: number
  rights: DataRight[]
}

export class Denied extends Error {}
export class Changed extends Error {}

// Every rule about money and identity lives in these functions of the database.
export function relayStore(db: Database) {
  async function call<T>(query: SQL): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        const { rows } = await db.entry((tx) => tx.execute(sql`SELECT ${query} AS value`))
        return rows[0]?.value as T
      } catch (error) {
        const state = sqlState(error)
        if (state === '42501' || (error instanceof StorageError && error.code === 'forbidden'))
          throw new Denied()
        if (state === '23505') throw new Changed()
        if (attempt >= 3 || !(state === '40001' || state === '40P01')) throw error
        await new Promise((done) => setTimeout(done, 10 * 2 ** attempt + Math.random() * 15))
      }
    }
  }
  const json = (value: unknown) => sql`${JSON.stringify(value)}::jsonb`
  const list = (values: readonly string[]) => sql`${sql.param([...values])}::text[]`
  const by = (c: Caller) => sql`${c.link}::uuid,${c.installation}::uuid,${c.key}::text`
  return {
    ranking: (account: string, fingerprint: string) =>
      call<CreditTariff | null>(sql`billing.ranking_relay(${account},${fingerprint})`),
    pairOpen: (pair: object) =>
      call<'open' | 'busy' | 'unknown'>(sql`billing.connect_pair_open(${json(pair)})`),
    pairCollect: (id: string, verifier: string, key: string) =>
      call<Record<string, unknown>>(sql`billing.connect_pair_collect(${id}::uuid,${verifier},${key})`),
    signer: (c: Caller) => call<string | null>(sql`billing.connect_signer(${by(c)})`),
    seen: (c: Caller, confirmed: boolean) =>
      call<LinkState>(
        sql`billing.connect_link_seen(${c.link}::uuid,${c.key},${c.epoch}::uuid,${confirmed})`,
      ),
    rotate: (c: Caller, key: string, publicKey: string) =>
      call<string>(sql`billing.connect_link_rotate(${c.link}::uuid,${c.key},${key},${publicKey})`),
    leave: (c: Caller) => call<string>(sql`billing.connect_link_leave(${c.link}::uuid,${c.key})`),
    mailReady: (c: Caller) => call<boolean>(sql`billing.connect_mail_ready(${by(c)},${c.epoch}::uuid)`),
    mailOpen: (c: Caller, notice: ConnectMail, tokenHash: string) =>
      call<ConnectMailReply | { state: 'sending'; recipient: string }>(
        sql`billing.connect_mail_open(${by(c)},${c.epoch}::uuid,${notice.event}::uuid,
          ${notice.template}::integer,${notice.language},${tokenHash})`,
      ),
    mailFinish: (
      c: Caller,
      event: string,
      outcome: 'sent' | 'failed' | 'retry' | 'exhausted',
      receipt: string | null,
    ) =>
      call<'sent' | 'sent_warn' | 'failed' | 'retry' | 'exhausted' | null>(
        sql`billing.connect_mail_finish(${by(c)},${event}::uuid,${outcome},${receipt})`,
      ),
    mailPreference: (tokenHash: string, resume: boolean) =>
      call<boolean>(sql`billing.connect_mail_preference(${tokenHash},${resume})`),
    status: (c: Caller, offers: object[]) =>
      call<LinkRow>(sql`billing.connect_link_status(${by(c)},${json(offers)})`),
    uses: (c: Caller, offers: object[]) =>
      call<DataUse[]>(sql`billing.connect_link_uses(${by(c)},${json(offers)})`),
    open: (
      c: Caller,
      o: {
        operation: string
        hash: string
        product: string
        supplier: string
        account: string
        offer: object
        price: number
        supply: number
      },
    ) =>
      call<{
        state: 'open' | 'repeat' | 'refused'
        reason?: string
      }>(sql`billing.connect_sale_open(${by(c)},${o.operation}::uuid,${o.hash},
        ${o.product},${o.supplier},${o.account},${json(o.offer)},${o.price}::integer,${o.supply}::integer)`),
    sale: (c: Caller, operation: string) =>
      call<SaleView | null>(sql`billing.connect_sale_state(${by(c)},${operation}::uuid)`),
    partOpen: (
      c: Caller,
      p: {
        operation: string
        n: number
        hash: string
        path: string
        tags: string[]
        maximumUsd: string
      },
    ) =>
      call<{
        state: 'send' | 'repeat' | 'closed' | 'refused' | 'budget' | 'unknown'
        saleId?: string
      }>(sql`billing.connect_part_open(${by(c)},
        ${p.operation}::uuid,${p.n}::integer,${p.hash},${p.path},${list(p.tags)},${p.maximumUsd}::numeric)`),
    ready: (saleId: string) => call<boolean>(sql`billing.connect_sale_ready(${saleId}::uuid)`),
    partClose: (
      saleId: string,
      n: number,
      state: 'answered' | 'failed' | 'lost',
      costUsd: string | null,
      receipts: Receipt[],
      answer: string | null,
      tokens?: { inputTokens: number; outputTokens: number },
      reason?: 'model_price',
    ) =>
      call<boolean>(
        reason === 'model_price' &&
          state === 'failed' &&
          costUsd === '0' &&
          answer === null &&
          !receipts.length
          ? sql`billing.connect_price_refusal(${saleId}::uuid,${n}::integer)`
          : tokens
            ? sql`billing.connect_agent_part_close(${saleId}::uuid,${n}::integer,${costUsd}::numeric,${json(receipts)},${answer}::text,${tokens.inputTokens}::integer,${tokens.outputTokens}::integer)`
            : sql`billing.connect_part_close(${saleId}::uuid,${n}::integer,${state},${costUsd}::numeric,${json(receipts)},${answer}::text)`,
      ),
    confirmQuestion: (c: Caller, operation: string) =>
      call<boolean>(sql`billing.confirm_question(${by(c)},${operation}::uuid)`),
    partRead: (c: Caller, operation: string, n: number) =>
      call<PartView>(sql`billing.connect_part_read(${by(c)},${operation}::uuid,${n}::integer)`),
    partTask: (c: Caller, operation: string, n: number, task: string) =>
      call<{ saleId: string; path: string; tags: string[] } | null>(
        sql`billing.connect_part_task(${by(c)},${operation}::uuid,${n}::integer,${task})`,
      ),
    close: (
      saleId: string,
      state: 'completed' | 'failed' | 'unresolved',
      charge: number,
      cost: number | null,
      chargedUsd: string,
      expired: boolean,
      proof: object,
    ) =>
      call<
        boolean | null
      >(sql`billing.connect_sale_close(${saleId}::uuid,${state},${charge}::integer,${cost}::integer,${chargedUsd}::numeric,
        ${expired},${json(proof)})`),
    partsDue: () => call<Part[]>(sql`billing.connect_parts_due()`),
    salesDue: () => call<SaleView[]>(sql`billing.connect_sales_due()`),
    alive: () => call<boolean>(sql`app.ready()`),
  }
}
export type RelayStore = ReturnType<typeof relayStore>

// Decisions of the payer in the browser. The database checks person, role and
// organization again in every function.
export const cloudLinks = {
  request: (tx: Tx, id: string) =>
    read(tx, PairRequest.nullable(), sql`billing.connect_pair_view(${id}::uuid)`),
  decide: (tx: Tx, org: Organization, id: string, decision: PairDecision) =>
    read(
      tx,
      PairOutcome.shape.state.or(z.literal('limit_reached')),
      decision.approve
        ? sql`billing.connect_pair_decide(${stamped(org)},${id}::uuid,true,${decision.monthlyLimit}::integer,
            ${decision.dailyLimit}::integer,${decision.label})`
        : sql`billing.connect_pair_decide(${stamped(org)},${id}::uuid,false,NULL,NULL,NULL)`,
    ),
  list: (tx: Tx, organizationId: string) =>
    read(tx, ConnectedInstallations.shape.items, sql`billing.connect_links(${organizationId}::uuid)`),
  stopped: (tx: Tx, organizationId: string) =>
    read(tx, StopReason.nullable(), sql`billing.connect_links_stop(${organizationId}::uuid)`),
  origin: (tx: Tx, organizationId: string, link: string) =>
    read(
      tx,
      InstallationOrigin.shape.origin,
      sql`billing.connect_origin(${organizationId}::uuid,${link}::uuid)`,
    ),
  change: (tx: Tx, org: Organization, link: string, change: LinkChange) =>
    read(
      tx,
      LinkOutcome.shape.state,
      // Zero removes the optional daily limit.
      change.action === 'limits'
        ? sql`billing.connect_link_change(${stamped(org)},${link}::uuid,'limits',${change.monthlyLimit}::integer,
            ${change.dailyLimit ?? 0}::integer,${change.label})`
        : sql`billing.connect_link_change(${stamped(org)},${link}::uuid,${change.action})`,
    ),
  ticket: (tx: Tx, org: Organization, codeHash: string, monthlyLimit: number) =>
    read(
      tx,
      z.coerce.number().int().positive().nullable(),
      sql`billing.connect_ticket_create(${stamped(org)},${codeHash},${monthlyLimit}::integer)`,
    ),
}
const stamped = (org: Organization) =>
  sql`${org.organizationId}::uuid,${org.accessRevision},${org.revision}::integer`
async function read<S extends z.ZodType>(tx: Tx, schema: S, query: SQL): Promise<z.output<S>> {
  return schema.parse((await tx.execute(sql`SELECT ${query} AS value`)).rows[0]?.value)
}
