import { z } from 'zod'
import { searchTerm } from './common.ts'
import { TaskOnly } from './actions.ts'
import { RepositoryPath, RepositoryPaths, RepositorySelection } from '../repository-selection.ts'

// Files of the connected project, read for a claimed task. New contents go back
// through actions_work, action submit, with the same base.
const base = RepositorySelection.shape.commit.describe('The version the files were read at.')
const word = z.string().trim().min(1).max(200)
export const FileListInput = TaskOnly.extend({
  folder: word.optional().describe('Only files below this folder, like src/pages/.'),
  search: searchTerm(200).optional().describe('Only paths with this text.'),
})
export const FileList = z.strictObject({
  base,
  paths: z.array(RepositoryPath).max(200),
  // Narrow it down with folder or search.
  more: z.boolean(),
  total: z.int().min(0),
})
export const FileTextInput = TaskOnly.extend({ base, paths: RepositoryPaths })
export const FileText = z.strictObject({
  base,
  files: z.array(z.strictObject({ path: RepositoryPath, content: z.string() })).max(16),
})
