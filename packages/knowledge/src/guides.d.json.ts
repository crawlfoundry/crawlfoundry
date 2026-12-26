/** Shape of guides.json, written by tools/pack-guides.mjs: the text of every guide by its name. */
declare const guides: Readonly<{
  version: string
  license: string
  repository: string
  files: Readonly<Record<string, string>>
}>
export = guides
