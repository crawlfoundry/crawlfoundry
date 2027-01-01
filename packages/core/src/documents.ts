import {
  Answer,
  DocumentId,
  Kind,
  SaveDocument,
  DeleteDocument,
  Stored,
  Index,
  KnowledgePage,
  KnowledgeSelection,
  Removed,
  Browse,
  ownerOf,
  visibleAnswer,
  type DocumentBody,
} from '@crawlfoundry/contracts/documents'
import {
  SaveCheck,
  Visibility,
  VisibilityQuery,
  answerLinks,
  answerPages,
  countableAnswer,
  evidence,
  ownNames,
} from '@crawlfoundry/contracts/visibility'
import { covers } from '@crawlfoundry/contracts/analytics'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  documents,
  modules,
  settings,
  visibilityBrand,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, digest } from './access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { keywordOfQuestion } from './question-links.ts'
import { withLinkOrigin } from './report-origin.ts'

// Market data is found under both spellings of the domain. A website's own links, visitors
// and local measurements keep its name.
const marketKinds: readonly Kind[] = [
  'domainSnapshot',
  'marketLinks',
  'domainReport',
  'linkReport',
  'targetReport',
  'targetLinkReport',
]

export function browseDocuments(db: Database, actor: Principal, workspace: WorkspaceId, input: Browse) {
  const request = Browse.parse(input)
  const query =
    request.domain && marketKinds.includes(request.kind)
      ? { ...request, domain: marketDomain(request.domain) }
      : request
  return moduleQuery(ownerOf[query.kind], db, actor, workspace, Index, (tx, s) =>
    documents.list(tx, s, query),
  )
}
export function readBriefing(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: KnowledgeSelection,
) {
  const selection = KnowledgeSelection.parse(input)
  return moduleQuery(ownerOf.note, db, actor, workspace, KnowledgePage, async (tx, s) => {
    const page = await documents.briefing(tx, s, selection)
    if (!page) throw new Fault('conflict')
    return page
  })
}
export function readDocument(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  kind: Kind,
  id: DocumentId,
) {
  return moduleQuery(ownerOf[Kind.parse(kind)], db, actor, workspace, Stored, (tx, s) =>
    documents.find(tx, s, kind, DocumentId.parse(id)),
  )
}
function validSource(domain: string, body: DocumentBody) {
  const today = new Date().toISOString().slice(0, 10)
  if ('period' in body && body.period.to > today) return false
  switch (body.kind) {
    case 'traffic':
      return body.domain === domain
    case 'areaMeasurement':
      return body.domain === domain && body.observedAt <= Date.now()
    case 'search':
      return covers(body.property, domain)
    case 'review':
      return new URL(body.url).hostname === domain
    case 'domainSnapshot':
    case 'marketLinks':
      return body.date <= today
    case 'links':
      return (
        body.domain === domain &&
        body.date <= today &&
        body.links.every((row) => {
          const host = new URL(row.to).hostname
          return (
            (host === domain || host.endsWith('.' + domain)) &&
            (!row.lost || row.lost <= body.date) &&
            (!row.first || row.first <= body.date)
          )
        })
      )
    case 'competitor':
      return body.domain !== domain
    case 'answer':
      return body.observedAt <= Date.now()
    case 'report':
      return body.sections.every((p) => p.date <= today)
    case 'profile':
    case 'note':
    case 'prompt':
      return true
    // Only a confirmed purchase can publish a module or the rankings of a Maps grid.
    // Saving can never create one.
    case 'domainReport':
    case 'linkReport':
    case 'mapsMeasurement':
    case 'targetReport':
    case 'targetLinkReport':
      return false
  }
}

export function storeDocument(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: SaveDocument | SaveCheck,
) {
  if ('kind' in input) {
    const check = SaveCheck.parse(input)
    return moduleCommand('visibility', db, actor, workspace, async (tx, s) => {
      const title = Array.from(check.prompt.text.replace(/\s+/gu, ' ')).slice(0, 95).join('')
      const prompt = await store(
        tx,
        s,
        {
          id: check.id,
          version: null,
          title,
          maximumCents: 0,
          body: check.prompt,
        },
        digest(JSON.stringify(check)),
      )
      for (const row of check.results) {
        await store(tx, s, {
          id: row.id,
          version: null,
          title: row.answer.model,
          maximumCents: 0,
          body: { ...row.answer, prompt: prompt.id },
        })
      }
      return prompt
    })
  }
  const saved = SaveDocument.parse(input)
  const { body } = saved
  if (actor.kind !== 'session' && (body.kind === 'profile' || (body.kind === 'note' && body.reviewed)))
    throw new Fault('forbidden')
  return moduleCommand(ownerOf[body.kind], db, actor, workspace, async (tx, s) => {
    if (body.kind === 'report')
      return store(tx, s, { ...saved, body: await withLinkOrigin(tx, s, saved.title, body) })
    if (body.kind !== 'domainSnapshot' && body.kind !== 'marketLinks') return store(tx, s, saved)
    // The website's own data keeps its full name. Every reader takes both names
    // (marketNames, data.market_names).
    const target = marketDomain(body.domain)
    const domain = target === marketDomain(s.domain) ? s.domain : target
    return store(tx, s, { ...saved, body: { ...body, domain } })
  })
}

export async function store(
  tx: Tx,
  s: Scope,
  draft: SaveDocument,
  fingerprint = digest(JSON.stringify(draft)),
) {
  const { body } = draft
  const feature = ownerOf[body.kind]
  if (
    body.kind === 'domainReport' ||
    body.kind === 'linkReport' ||
    body.kind === 'targetReport' ||
    body.kind === 'targetLinkReport' ||
    body.kind === 'mapsMeasurement'
  )
    throw new Fault('forbidden')
  if (!validSource(s.domain, body)) throw new Fault('invalid_request')
  if (
    (body.kind === 'domainSnapshot' || body.kind === 'marketLinks') &&
    (draft.version !== null || body.delivery !== undefined || body.globalLinks !== undefined)
  )
    throw new Fault('conflict')
  if (
    body.kind === 'areaMeasurement' &&
    (draft.version !== null || (await documents.duplicateArea(tx, s, draft.id, body)))
  )
    throw new Fault('conflict')
  if (['search', 'traffic', 'profile'].includes(body.kind) && !(await settings.manages(tx, s)))
    throw new Fault('forbidden')
  if (body.kind === 'answer' && (await documents.duplicateObservation(tx, s, draft.id, body)))
    throw new Fault('conflict')
  const result = await documents.save(tx, s, draft, fingerprint)
  if (result === 'prompt_answered') throw new Fault('conflict', { reason: result })
  if (result === 'not_found' || result === 'conflict') throw new Fault(result)
  await modules.ensure(tx, s, feature)
  const stored =
    body.kind === 'report'
      ? await documents.reportSource(tx, s, draft.id)
      : await documents.find(tx, s, body.kind, draft.id)
  if (!stored) throw new Fault('forbidden')
  return stored
}
export function deleteDocument(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: DeleteDocument,
) {
  const target = DeleteDocument.parse(input)
  return moduleCommand(ownerOf[target.kind], db, actor, workspace, async (tx, s) => {
    if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
    const discard = target.kind === 'note' ? documents.trashNote : documents.remove
    const receipt = await discard(tx, s, target)
    if (receipt === 'not_found' || receipt === 'conflict') throw new Fault(receipt)
    return Removed.parse({ workspaceId: s.site, id: target.id, receipt })
  })
}

export function visibility(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: VisibilityQuery,
) {
  const query = VisibilityQuery.parse(input)
  return moduleQuery('visibility', db, actor, workspace, Visibility, async (tx, s) => {
    const { questions, total, answers, observationsTotal } = await documents.visibility(tx, s, query)
    if (query.prompt && !questions.length) return undefined
    const byId = new Map(questions.map((q) => [q.id, q.body]))
    const spelling = await visibilityBrand.spelling(tx, s)
    let availableBytes = 512 * 1024
    const readable = answers.filter(({ body }) => body.kind !== 'answer' || visibleAnswer(body.response))
    const observations = readable.map(({ id, body, localRun, source, cut }) => {
      if (body.kind !== 'answer') throw new Fault('internal_error')
      const { prompt, model, observedAt } = body
      const question = byId.get(prompt)
      if (!question) throw new Fault('conflict')
      const links = answerLinks(answerPages(body, source))
      const counts = evidence(
        countableAnswer(body, cut),
        ownNames(question.brand, spelling),
        s.domain,
        links,
      )
      const observations = {
        id,
        origin: source,
        ...(localRun && { localRun }),
        prompt,
        model,
        observedAt,
        ...counts,
        ...(counts.mentioned && body.mentionRank ? { mentionRank: body.mentionRank } : {}),
      }
      if (!query.includeSources) return observations
      const size = Buffer.byteLength(JSON.stringify(links))
      if (
        size > availableBytes ||
        !Answer.shape.citations.safeParse(links.citationUrls).success ||
        !Answer.shape.sources.safeParse(links.sourceUrls).success
      )
        return observations
      availableBytes -= size
      return { ...observations, ...links }
    })
    const link =
      query.prompt && questions[0] && actor.kind !== 'own_agent' && actor.kind !== 'chat'
        ? await keywordOfQuestion(tx, s, questions[0].body)
        : undefined
    return {
      workspaceId: s.site,
      questions: link ? questions.map((row) => ({ ...row, ...link })) : questions,
      total,
      observations,
      observationsTotal: observationsTotal - (answers.length - readable.length),
    }
  })
}
