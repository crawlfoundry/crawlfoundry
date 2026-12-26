import {
  ExportKeywords,
  KeywordNamed,
  KeywordOnly,
  ListOnly,
  sample,
  TagOnly,
  TopicOnly,
  ViewOnly,
} from '@crawlfoundry/contracts/agent/keywords'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import { Deleted, FileReady, Restored } from '@crawlfoundry/contracts/agent/items'
import { addresses, findKeyword } from '@crawlfoundry/core'
import { asFile, fromTrash, toTrash } from './items.ts'
import { chosen } from './keyword-filter.ts'
import { capability } from './registry.ts'

// Deleting, restoring and files over REST. As tools these are items_delete, items_restore
// and exports_create.
const link = addresses.sitePaths.keywords

const remove = capability({
  id: 'keywords.delete',
  right: 'delete',
  title: { de: 'Keyword löschen', en: 'Delete a keyword' },
  text: {
    de: 'Legt ein Keyword mit seinem Verlauf in den Papierkorb. 30 Tage lang lässt es sich zurückholen.',
    en: 'Moves a keyword with its history to the trash. It can be restored for 30 days.',
  },
  input: KeywordNamed,
  output: Deleted,
  rest: { method: 'DELETE', path: '/keywords/{keywordId}' },
  untrusted: ['label'],
  example: { keywordId: sample.spare },
  async run(call, { keywordId }) {
    // Asked again after a lost answer the keyword is in the trash, where only its ID finds it.
    const id = KeywordId.safeParse(keywordId).success
      ? keywordId
      : await findKeyword(call.db, call.actor, call.site.id, keywordId)
    return { data: await toTrash(call, 'keywords.keyword', id), link }
  },
})
const restore = capability({
  id: 'keywords.restore',
  right: 'write',
  title: { de: 'Keyword zurückholen', en: 'Restore a keyword' },
  text: {
    de: 'Holt ein Keyword aus dem Papierkorb. Rankings beobachtet danach erst wieder rankings_track.',
    en: 'Brings a keyword back from the trash. Its rankings are watched again only after rankings_track.',
  },
  input: KeywordOnly,
  output: Restored,
  rest: { method: 'POST', path: '/keywords/{keywordId}/restore' },
  untrusted: ['label'],
  example: { keywordId: sample.deleted },
  run: async (call, { keywordId }) => ({
    data: await fromTrash(call, 'keywords.keyword', keywordId),
    link,
  }),
})
const removeList = capability({
  id: 'keywords.list_delete',
  right: 'delete',
  title: { de: 'Keyword-Liste löschen', en: 'Delete a keyword list' },
  text: {
    de: 'Legt eine Liste in den Papierkorb. Ihre Keywords bleiben.',
    en: 'Moves a list to the trash. Its keywords stay.',
  },
  input: ListOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/keywords/lists/{listId}' },
  untrusted: ['label'],
  example: { listId: sample.spareList },
  run: async (call, { listId }) => ({ data: await toTrash(call, 'keywords.list', listId), link }),
})
const restoreList = capability({
  id: 'keywords.list_restore',
  right: 'write',
  title: { de: 'Keyword-Liste zurückholen', en: 'Restore a keyword list' },
  text: {
    de: 'Holt eine Liste mit ihren Keywords aus dem Papierkorb.',
    en: 'Brings a list with its keywords back from the trash.',
  },
  input: ListOnly,
  output: Restored,
  rest: { method: 'POST', path: '/keywords/lists/{listId}/restore' },
  untrusted: ['label'],
  example: { listId: sample.deletedList },
  run: async (call, { listId }) => ({ data: await fromTrash(call, 'keywords.list', listId), link }),
})
const removeView = capability({
  id: 'keywords.view_delete',
  right: 'delete',
  title: { de: 'Gespeicherte Ansicht löschen', en: 'Delete a saved view' },
  text: {
    de: 'Legt eine gespeicherte Ansicht in den Papierkorb.',
    en: 'Moves a saved view to the trash.',
  },
  input: ViewOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/keywords/views/{viewId}' },
  untrusted: ['label'],
  example: { viewId: sample.spareView },
  run: async (call, { viewId }) => ({ data: await toTrash(call, 'keywords.view', viewId), link }),
})
const restoreView = capability({
  id: 'keywords.view_restore',
  right: 'write',
  title: { de: 'Gespeicherte Ansicht zurückholen', en: 'Restore a saved view' },
  text: {
    de: 'Holt eine gespeicherte Ansicht aus dem Papierkorb.',
    en: 'Brings a saved view back from the trash.',
  },
  input: ViewOnly,
  output: Restored,
  rest: { method: 'POST', path: '/keywords/views/{viewId}/restore' },
  untrusted: ['label'],
  example: { viewId: sample.deletedView },
  run: async (call, { viewId }) => ({ data: await fromTrash(call, 'keywords.view', viewId), link }),
})
const removeTag = capability({
  id: 'keywords.tag_delete',
  right: 'delete',
  title: { de: 'Tag löschen', en: 'Delete a tag' },
  text: {
    de: 'Legt einen Tag in den Papierkorb und nimmt ihn von seinen Keywords. Beim Zurückholen tragen sie ihn wieder.',
    en: 'Moves a tag to the trash and takes it off its keywords. Restoring gives it back to them.',
  },
  input: TagOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/keywords/tags/{tagId}' },
  untrusted: ['label'],
  example: { tagId: sample.spareTag },
  run: async (call, { tagId }) => ({ data: await toTrash(call, 'keywords.tag', tagId), link }),
})
const restoreTag = capability({
  id: 'keywords.tag_restore',
  right: 'write',
  title: { de: 'Tag zurückholen', en: 'Restore a tag' },
  text: {
    de: 'Holt einen Tag aus dem Papierkorb und gibt ihn seinen Keywords wieder.',
    en: 'Brings a tag back from the trash and gives it to its keywords again.',
  },
  input: TagOnly,
  output: Restored,
  rest: { method: 'POST', path: '/keywords/tags/{tagId}/restore' },
  untrusted: ['label'],
  example: { tagId: sample.deletedTag },
  run: async (call, { tagId }) => ({ data: await fromTrash(call, 'keywords.tag', tagId), link }),
})
const removeTopic = capability({
  id: 'keywords.topic_delete',
  right: 'delete',
  title: { de: 'Thema löschen', en: 'Delete a topic' },
  text: {
    de: 'Legt ein Thema in den Papierkorb. Seine Keywords bleiben ohne Thema, bis es zurückkommt.',
    en: 'Moves a topic to the trash. Its keywords stay without a topic until it comes back.',
  },
  input: TopicOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/keywords/topics' },
  untrusted: ['id', 'label'],
  example: { topic: sample.spareTopic },
  run: async (call, { topic }) => ({ data: await toTrash(call, 'keywords.topic', topic), link }),
})
const restoreTopic = capability({
  id: 'keywords.topic_restore',
  right: 'write',
  title: { de: 'Thema zurückholen', en: 'Restore a topic' },
  text: {
    de: 'Holt ein Thema aus dem Papierkorb und gibt es seinen Keywords wieder. Keywords mit einem neuen Thema behalten das neue.',
    en: 'Brings a topic back from the trash and gives it to its keywords again. Those with a new topic keep the new one.',
  },
  input: TopicOnly,
  output: Restored,
  rest: { method: 'POST', path: '/keywords/topics/restore' },
  untrusted: ['id', 'label'],
  example: { topic: sample.deletedTopic },
  // In the trash a topic has a number for each deletion, so its name finds the newest one.
  run: async (call, { topic }) => ({
    data: {
      ...(await fromTrash(call, 'keywords.topic', topic, (entry) => entry.label === topic)),
      id: topic,
    },
    link,
  }),
})
const file = capability({
  id: 'keywords.export',
  right: 'read',
  title: { de: 'Keywords als Datei', en: 'Keywords as a file' },
  text: {
    de: 'Schreibt eine Auswahl der Keywords in eine Datei (CSV, Excel oder JSON) und nennt ihren Link.',
    en: 'Writes a selection of the keywords into a file (CSV, Excel or JSON) and names its link.',
  },
  input: ExportKeywords,
  output: FileReady,
  rest: { method: 'GET', path: '/keywords/export' },
  example: { format: 'csv', filter: { language: 'de' } },
  run: async (call, { format, filter }) => ({
    data: await asFile(call, 'keywords.list', format, chosen(filter)),
    link,
  }),
})
export const trashAndFiles = [
  file,
  ...[restore, restoreList, restoreTag, restoreTopic, restoreView],
  ...[remove, removeList, removeTag, removeTopic, removeView],
]
