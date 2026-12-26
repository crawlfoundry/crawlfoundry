import {
  FileList,
  FileListInput,
  FileText,
  FileTextInput,
} from '@crawlfoundry/contracts/agent/actions-files'
import { sample } from '@crawlfoundry/contracts/agent/actions'
import { Fault } from '@crawlfoundry/core'
import { projectReader, readTaskFiles } from '@crawlfoundry/core/repository-change'
import { capability, type Call } from './registry.ts'
import { taskOf } from './task-rows.ts'

// The files of the connected project, only for a task this connection holds.
// Writing stays with the broker: actions_work with submit hands in whole new contents.
async function read(call: Call, taskId: string, selected: { base?: string; paths?: string[] } = {}) {
  // Only who may claim a task holds one.
  const actor = call.as('actions', 'write')
  if (!actor) throw new Fault('forbidden')
  const reader = projectReader(call.db)
  if (!reader)
    throw new Fault('not_configured', { fields: [{ path: 'repository', issue: 'not_connected' }] })
  const { packageId } = await taskOf(call, taskId)
  return readTaskFiles(call.db, actor, call.site.id, reader, packageId, selected)
}

export const files = capability({
  id: 'actions.files',
  right: 'read',
  title: { de: 'Änderbare Dateien', en: 'Files to change' },
  text: {
    de: 'Die Dateien des Projekts, die du für eine angenommene Aufgabe ändern darfst.',
    en: 'The files of the project you may change for a claimed task.',
  },
  input: FileListInput,
  output: FileList,
  rest: { method: 'GET', path: '/tasks/{taskId}/files' },
  example: { taskId: sample.claimed },
  async run(call, { taskId, folder, search }) {
    const listed = await read(call, taskId)
    const wanted = search?.toLowerCase()
    const paths = listed.paths.filter(
      (path) => (!folder || path.startsWith(folder)) && (!wanted || path.toLowerCase().includes(wanted)),
    )
    return {
      data: {
        base: listed.base,
        paths: paths.slice(0, 200),
        more: listed.truncated || paths.length > 200,
        total: paths.length,
      },
      source: 'entered',
    }
  },
})

export const contents = capability({
  id: 'actions.contents',
  right: 'read',
  title: { de: 'Dateien lesen', en: 'Read files' },
  text: {
    de: 'Der Inhalt von bis zu 16 Dateien in genau der Version aus base.',
    en: 'The content of up to 16 files in exactly the version of base.',
  },
  input: FileTextInput,
  output: FileText,
  rest: { method: 'GET', path: '/tasks/{taskId}/files/content' },
  example: { taskId: sample.claimed, base: 'a'.repeat(40), paths: ['web/index.html'] },
  untrusted: ['files.content'],
  async run(call, { taskId, base, paths }) {
    const { files } = await read(call, taskId, { base, paths })
    return { data: { base, files }, source: 'entered' }
  },
})
