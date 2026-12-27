import { instant } from '@crawlfoundry/contracts/agent/common'
import {
  AddList,
  AddTag,
  AddView,
  ChangeList,
  ChangeTag,
  ChangeView,
  ListRows,
  NoInput,
  PreviewRules,
  RenameTopic,
  RulesPreview,
  sample,
  SavedKeywords,
  SavedList,
  SavedTag,
  SavedViewRow,
  SaveStages,
  Stages,
  TagRows,
  TopicRows,
  ViewRows,
  type ListRow,
} from '@crawlfoundry/contracts/agent/keywords'
import {
  SaveViewInput,
  type KeywordList,
  type KeywordTag,
  type ListFigures,
  type SavedView,
} from '@crawlfoundry/contracts/keywords'
import {
  addresses,
  createKeywordTag,
  keywordStages,
  keywordTags,
  library,
  modifyKeywords,
  previewKeywordList,
  saveKeywordStages,
  updateKeywordTag,
} from '../index.ts'
import { programInput } from './transport.ts'
import { wrong } from './execute.ts'
import { slice } from './paging.ts'
import { capability, tool } from './registry.ts'

// Lists, tags, topics, workflow columns and saved views of the keyword table.
const link = addresses.sitePaths.keywords
const stored = { source: 'entered', link } as const
// Without a single known volume the sum is unknown, not 0.
const figures = ({ withVolume, volume, difficulty, topTen }: ListFigures) => ({
  withVolume,
  volume: withVolume ? volume : null,
  difficulty,
  top10: topTen,
})
const listRow = (list: KeywordList): ListRow => ({
  id: list.id,
  name: list.name,
  mode: list.mode,
  rules: list.rules,
  color: list.color,
  icon: list.icon,
  count: list.count,
  ...figures(list.figures),
  updatedAt: instant(list.updatedAt),
})
const tagRow = ({ id, name, color, count }: KeywordTag) => ({ id, name, color, count })
const viewRow = ({ id, name, state, updatedAt }: SavedView) => ({
  id,
  name,
  state,
  updatedAt: instant(updatedAt),
})

const lists = capability({
  id: 'keywords.lists',
  own: ['strategist', 'content_maker'],
  right: 'read',
  paged: true,
  brief: ['name', 'mode', 'count', 'volume', 'difficulty', 'top10'],
  title: { de: 'Keyword-Listen', en: 'Keyword lists' },
  text: {
    de: 'Listen mit Anzahl, Suchvolumen, Schwierigkeit und Top 10. Listen mit Regeln füllen sich selbst.',
    en: 'Lists with their count, search volume, difficulty and top 10. Lists with rules fill themselves.',
  },
  input: NoInput,
  output: ListRows,
  rest: { method: 'GET', path: '/keywords/lists' },
  untrusted: ['items.name', 'items.rules'],
  example: {},
  async run({ db, actor, site, page }) {
    const { lists } = await library(db, actor, site.id, { kind: 'lists' })
    const { items, ...rest } = slice(page, lists)
    return { ...rest, ...stored, source: 'mixed', data: { items: items.map(listRow) } }
  },
})
const tags = capability({
  id: 'keywords.tags',
  own: ['strategist', 'content_maker'],
  right: 'read',
  paged: true,
  title: { de: 'Tags der Keywords', en: 'Keyword tags' },
  text: { de: 'Tags mit Farbe und Anzahl.', en: 'Tags with color and count.' },
  input: NoInput,
  output: TagRows,
  rest: { method: 'GET', path: '/keywords/tags' },
  untrusted: ['items.name'],
  example: {},
  async run({ db, actor, site, page }) {
    const { tags } = await keywordTags(db, actor, site.id)
    const { items, ...rest } = slice(page, tags)
    return { ...rest, ...stored, data: { items: items.map(tagRow) } }
  },
})
const topics = capability({
  id: 'keywords.topics',
  own: ['strategist', 'content_maker'],
  right: 'read',
  paged: true,
  title: { de: 'Themen der Keywords', en: 'Keyword topics' },
  text: {
    de: 'Die 200 größten Themen mit Anzahl und Suchvolumen.',
    en: 'The 200 largest topics with count and search volume.',
  },
  input: NoInput,
  output: TopicRows,
  rest: { method: 'GET', path: '/keywords/topics' },
  untrusted: ['items.topic'],
  example: {},
  async run({ db, actor, site, page }) {
    const { rows } = await library(db, actor, site.id, {
      kind: 'matrix',
      input: { filter: {}, axis: 'intent' },
    })
    const named = rows.flatMap(({ topic, total, volume }) =>
      topic === null ? [] : [{ topic, count: total, volume: volume || null }],
    )
    const { items, ...rest } = slice(page, named)
    return { ...rest, ...stored, source: 'mixed', data: { items } }
  },
})
const stages = capability({
  id: 'keywords.stages',
  own: ['strategist', 'content_maker'],
  right: 'read',
  title: { de: 'Status der Keywords', en: 'Keyword stages' },
  text: {
    de: 'Die Spalten des Arbeitsablaufs mit Anzahl. key ist der Wert für status.',
    en: 'The columns of the workflow with their count. key is the value of status.',
  },
  input: NoInput,
  output: Stages,
  rest: { method: 'GET', path: '/keywords/stages' },
  untrusted: ['stages.name'],
  example: {},
  async run({ db, actor, site }) {
    const { stages } = await keywordStages(db, actor, site.id)
    return { ...stored, data: { stages } }
  },
})
const views = capability({
  id: 'keywords.views',
  own: ['strategist', 'content_maker'],
  right: 'read',
  paged: true,
  title: { de: 'Gespeicherte Ansichten', en: 'Saved views' },
  text: {
    de: 'Gespeicherte Filter und Sortierungen der Keyword-Tabelle.',
    en: 'Saved filters and orders of the keyword table.',
  },
  input: NoInput,
  output: ViewRows,
  rest: { method: 'GET', path: '/keywords/views' },
  untrusted: ['items.name', 'items.state'],
  example: {},
  async run({ db, actor, site, page }) {
    const { views } = await library(db, actor, site.id, { kind: 'views' })
    const { items, ...rest } = slice(page, views)
    return { ...rest, ...stored, data: { items: items.map(viewRow) } }
  },
})
const preview = capability({
  id: 'keywords.list_preview',
  own: ['strategist', 'content_maker'],
  right: 'read',
  title: { de: 'Listenregeln prüfen', en: 'Check list rules' },
  text: {
    de: 'Zeigt Anzahl, Summen und erste Treffer von Regeln, bevor daraus eine Liste wird. Speichert nichts.',
    en: 'Shows count, totals and first matches of rules before they become a list. It stores nothing.',
  },
  input: PreviewRules,
  output: RulesPreview,
  rest: { method: 'POST', path: '/keywords/lists/preview' },
  untrusted: ['first.phrase'],
  example: {
    rules: { match: 'all', conditions: [{ field: 'volume', operator: 'gte', value: 100 }] },
  },
  async run({ db, actor, site }, { rules }) {
    const { count, items, ...found } = await previewKeywordList(db, actor, site.id, { rules })
    return { ...stored, source: 'mixed', data: { count, ...figures(found.figures), first: items } }
  },
})

const listAdd = capability({
  id: 'keywords.list_add',
  right: 'write',
  additive: true,
  title: { de: 'Liste anlegen', en: 'Add a list' },
  text: {
    de: 'Legt eine Liste an. Mit rules füllt sie sich selbst.',
    en: 'Adds a list. With rules it fills itself.',
  },
  input: AddList,
  output: SavedList,
  rest: { method: 'POST', path: '/keywords/lists' },
  untrusted: ['list.name', 'list.rules'],
  example: { name: 'Ratgeber', color: 'blue' },
  async run({ db, actor, site }, { name, rules, color, icon }) {
    const look = { ...(color && { color }), ...(icon && { icon }) }
    const { list } = await modifyKeywords(db, actor, site.id, {
      kind: 'createList',
      input: rules ? { mode: 'smart', name, rules, ...look } : { mode: 'manual', name, ...look },
    })
    return { ...stored, data: { list: listRow(list) } }
  },
})
const listChange = capability({
  id: 'keywords.list_change',
  right: 'write',
  idempotent: true,
  title: { de: 'Liste ändern', en: 'Change a list' },
  text: {
    de: 'Ändert Namen, Regeln, Farbe oder Symbol einer Liste.',
    en: 'Changes name, rules, color or icon of a list.',
  },
  input: ChangeList,
  output: SavedList,
  rest: { method: 'PATCH', path: '/keywords/lists/{listId}' },
  untrusted: ['list.name', 'list.rules'],
  example: { listId: sample.list, color: 'green' },
  async run({ db, actor, site }, { listId, ...fields }) {
    if (!Object.keys(fields).length) throw wrong('name', 'required')
    const { list } = await modifyKeywords(db, actor, site.id, {
      kind: 'updateList',
      id: listId,
      input: fields,
    })
    return { ...stored, data: { list: listRow(list) } }
  },
})
const tagAdd = capability({
  id: 'keywords.tag_add',
  right: 'write',
  additive: true,
  title: { de: 'Tag anlegen', en: 'Add a tag' },
  text: {
    de: 'Legt einen leeren Tag mit Farbe an, an keinem Keyword. Keywords bekommen Tags mit keywords_save.',
    en: 'Creates an empty tag with a color, on no keyword yet. Keywords get tags with keywords_save.',
  },
  input: AddTag,
  output: SavedTag,
  rest: { method: 'POST', path: '/keywords/tags' },
  untrusted: ['tag.name'],
  example: { name: 'saison', color: 'amber' },
  async run({ db, actor, site }, { name, color = 'slate' }) {
    const { tag } = await createKeywordTag(db, actor, site.id, { name, color })
    return { ...stored, data: { tag: tagRow(tag) } }
  },
})
const tagChange = capability({
  id: 'keywords.tag_change',
  right: 'write',
  idempotent: true,
  title: { de: 'Tag ändern', en: 'Change a tag' },
  text: {
    de: 'Ändert Farbe oder Namen eines Tags. Ein neuer Name gilt für alle Keywords mit diesem Tag.',
    en: 'Changes color or name of a tag. A new name applies to every keyword with this tag.',
  },
  input: ChangeTag,
  output: SavedTag,
  rest: { method: 'PATCH', path: '/keywords/tags/{tagId}' },
  untrusted: ['tag.name'],
  example: { tagId: sample.tag, color: 'blue' },
  async run({ db, actor, site }, { tagId, ...fields }) {
    if (!Object.keys(fields).length) throw wrong('name', 'required')
    const { tag } = await updateKeywordTag(db, actor, site.id, tagId, fields)
    return { ...stored, data: { tag: tagRow(tag) } }
  },
})
const topicRename = capability({
  id: 'keywords.topic_rename',
  right: 'write',
  idempotent: true,
  title: { de: 'Thema umbenennen', en: 'Rename a topic' },
  text: {
    de: 'Benennt ein Thema um. Gibt es das neue schon, werden beide zusammengelegt.',
    en: 'Renames a topic. If the new one exists, both are joined.',
  },
  input: RenameTopic,
  output: SavedKeywords,
  rest: { method: 'PATCH', path: '/keywords/topics' },
  example: { topic: 'Altes Thema', to: 'Neues Thema' },
  async run({ db, actor, site }, { topic, to }) {
    const { ids, changed } = await modifyKeywords(db, actor, site.id, {
      kind: 'bulk',
      input: { selection: { kind: 'filter', filter: { topic } }, change: { type: 'topic', topic: to } },
    })
    return { ...stored, data: { ids, changed, refused: [] } }
  },
})
const stagesSave = capability({
  id: 'keywords.stages_save',
  right: 'write',
  title: { de: 'Status festlegen', en: 'Set the stages' },
  text: {
    de: 'Ersetzt die Spalten des Arbeitsablaufs in ihrer Reihenfolge. Keywords einer weggelassenen Spalte wandern in das Ziel aus moves, sonst in backlog.',
    en: 'Replaces the columns of the workflow in their order. Keywords of a column left out move to the target in moves, otherwise to backlog.',
  },
  input: SaveStages,
  output: Stages,
  rest: { method: 'PUT', path: '/keywords/stages' },
  untrusted: ['stages.name'],
  example: {
    stages: [
      { key: 'backlog', name: null, color: 'slate' },
      { key: 'researched', name: null, color: 'blue' },
      { key: 'in_progress', name: 'In Arbeit', color: 'amber' },
      { key: 'published', name: null, color: 'green' },
      { key: 'archived', name: null, color: 'slate' },
    ],
  },
  async run({ db, actor, site }, change) {
    const { stages } = await saveKeywordStages(db, actor, site.id, change)
    return { ...stored, data: { stages } }
  },
})
const viewAdd = capability({
  id: 'keywords.view_add',
  right: 'write',
  additive: true,
  title: { de: 'Ansicht speichern', en: 'Save a view' },
  text: {
    de: 'Speichert Filter und Sortierung der Keyword-Tabelle unter einem Namen.',
    en: 'Saves filter and order of the keyword table under a name.',
  },
  input: AddView,
  output: SavedViewRow,
  rest: { method: 'POST', path: '/keywords/views' },
  untrusted: ['view.name', 'view.state'],
  example: {
    name: 'Leichte Chancen',
    state: { volumeMin: 100, difficultyMax: 30, order: 'volume', desc: true, columns: 'standard' },
  },
  async run({ db, actor, site }, view) {
    const saved = await modifyKeywords(db, actor, site.id, {
      kind: 'createView',
      input: programInput(SaveViewInput, view),
    })
    return { ...stored, data: { view: viewRow(saved.view) } }
  },
})
const viewChange = capability({
  id: 'keywords.view_change',
  right: 'write',
  idempotent: true,
  title: { de: 'Ansicht ändern', en: 'Change a view' },
  text: {
    de: 'Ersetzt Namen, Filter und Sortierung einer gespeicherten Ansicht.',
    en: 'Replaces name, filter and order of a saved view.',
  },
  input: ChangeView,
  output: SavedViewRow,
  rest: { method: 'PATCH', path: '/keywords/views/{viewId}' },
  untrusted: ['view.name', 'view.state'],
  example: {
    viewId: sample.view,
    name: 'Top 10',
    state: { positionMax: 10, order: 'position', desc: false, columns: 'ranking' },
  },
  async run({ db, actor, site }, { viewId, ...view }) {
    const saved = await modifyKeywords(db, actor, site.id, {
      kind: 'updateView',
      id: viewId,
      input: programInput(SaveViewInput, view),
    })
    return { ...stored, data: { view: viewRow(saved.view) } }
  },
})

export const groupTools = [
  tool(
    {
      name: 'keyword_groups_list',
      title: { de: 'Keyword-Gruppen lesen', en: 'Read keyword groups' },
      text: {
        de: 'Listen, Tags, Themen, Status oder gespeicherte Ansichten der Keywords. preview prüft Regeln für eine Liste.',
        en: 'Lists, tags, topics, stages or saved views of the keywords. preview checks rules for a list.',
      },
    },
    { view: { lists, tags, topics, stages, views, preview } },
  ),
  tool(
    {
      name: 'keyword_groups_save',
      title: { de: 'Keyword-Gruppen anlegen und ändern', en: 'Add and change keyword groups' },
      text: {
        de: 'Legt Listen, Tags und Ansichten an, ändert sie, benennt Themen um oder setzt die Status. Keywords bleiben erhalten.',
        en: 'Adds and changes lists, tags and views, renames topics or sets the stages. Keywords are kept.',
      },
    },
    {
      action: {
        list_add: listAdd,
        list_change: listChange,
        tag_add: tagAdd,
        tag_change: tagChange,
        topic_rename: topicRename,
        stages_save: stagesSave,
        view_add: viewAdd,
        view_change: viewChange,
      },
    },
  ),
]
