// Types of the browser import boundary for TypeScript callers.
export declare function assertBrowserModule(id: string): void
export declare function browserBoundary(): {
  name: string
  enforce: 'pre'
  moduleParsed(info: {
    id: string
    importedIds: readonly string[]
    dynamicallyImportedIds: readonly string[]
  }): void
  generateBundle(
    options: unknown,
    bundle: Record<string, { type: string; modules?: Record<string, unknown> }>,
  ): void
}
