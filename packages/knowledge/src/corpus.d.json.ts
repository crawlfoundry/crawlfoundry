/** Shape of corpus.json, written by tools/sync-seo-evidence.mjs. */
declare const corpus: {
  readonly repository: string
  readonly commit: string
  readonly upstreamVersion: string
  readonly version: string
  readonly license: string
  /** Texts of content/, keyed by their path below content/, for example knowledge/cannibalization.md. */
  readonly files: Readonly<Record<string, string>>
}
export = corpus
