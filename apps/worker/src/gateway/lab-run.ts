// A private UUIDv8 namespace adds restrictions only, without changing the fetch protocol.
const prefix = 'cf1ab000-'
export const labRun = (run: string) => run.startsWith(prefix) && run[14] === '8'
export const labRunId = (id: string) => prefix + id.slice(9, 14) + '8' + id.slice(15)
