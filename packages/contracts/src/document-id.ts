import { z } from 'zod'

// On its own, so that the results a document leads to can name it.
export const DocumentId = z.uuid().toLowerCase().brand<'Document'>()
export type DocumentId = z.infer<typeof DocumentId>
