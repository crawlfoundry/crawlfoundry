import { z } from 'zod'
import type { agents } from '@crawlfoundry/database'

// Run only inside the disposable guest. Every approved file is read even
// after the first negative finding. I/O failures must not produce a verdict.
export const canonicalProgram = String.raw`
import os
from html.parser import HTMLParser
from urllib.parse import urlsplit

class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.head = False
        self.skipped = []
        self.links = []

    def handle_starttag(self, tag, attrs):
        if tag in ('template', 'noscript', 'title', 'textarea'):
            self.skipped.append(tag)
        if self.skipped:
            return
        if tag == 'head':
            self.head = True
        if tag == 'body':
            self.head = False
        if tag != 'link':
            return
        rels = [(value or '').lower().split() for name, value in attrs if name == 'rel']
        if any('canonical' in rel for rel in rels):
            targets = [value for name, value in attrs if name == 'href']
            self.links.append(self.head and len(rels) == 1 and len(targets) == 1 and valid(targets[0]))

    def handle_endtag(self, tag):
        if self.skipped:
            if self.skipped[-1] == tag:
                self.skipped.pop()
        elif tag == 'head':
            self.head = False

def valid(value):
    if not value or any(c.isspace() or c in '\\<>"' for c in value):
        return False
    try:
        url = urlsplit(value)
        return bool(url.scheme in ('http', 'https') and url.hostname and
                    url.username is None and url.port != 0)
    except ValueError:
        return False

def abort(error):
    raise error

checks = []
for directory, _, names in os.walk('/source', onerror=abort):
    for name in names:
        page = Page()
        with open(os.path.join(directory, name), encoding='utf-8') as file:
            page.feed(file.read())
        page.close()
        checks.append(page.links == [True])
if not checks:
    raise ValueError()
print('pass' if all(checks) else 'fail')
`

export const SandboxProgram = z
  .string()
  .min(1)
  .max(16_384)
  .refine((value) => !value.includes('\0') && Buffer.byteLength(value) <= 16_384)
export const SandboxResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('ok'),
    output: z
      .string()
      .max(8192)
      .refine((s) => Buffer.byteLength(s) <= 8192),
  }),
  z.strictObject({ status: z.enum(['failed', 'limit', 'timeout']) }),
])
export type SandboxResult = z.infer<typeof SandboxResult>
export type AgentSandbox = {
  authorize(lease: agents.Lease): Promise<boolean>
  execute(
    lease: agents.Lease,
    program: string,
    signal: AbortSignal,
    check?: 'html_canonical',
  ): Promise<SandboxResult>
}
export class SandboxStopped extends Error {}

// One ephemeral, offline check per manually started task. The guest has no
// model, credential, tool gateway or billable action. SQL owns consent and scope.
export async function sandboxFor(
  sandbox: AgentSandbox | undefined,
  lease: agents.Lease,
  agenda: agents.Agenda,
  remaining: () => number,
  shutdown?: AbortSignal,
) {
  const { agent, run } = agenda
  if (
    !sandbox ||
    agent.role !== 'maker' ||
    !run.packageId ||
    !run.wakeId ||
    run.maximumCents <= 0 ||
    !run.priceVersion ||
    !(await sandbox.authorize(lease))
  )
    return
  let used = false
  return async (program: string) => {
    if (used || shutdown?.aborted || !(await sandbox.authorize(lease))) throw new SandboxStopped()
    used = true
    const ms = Math.min(20_000, remaining())
    if (ms <= 0) throw new SandboxStopped()
    const revoked = new AbortController()
    const signal = AbortSignal.any([
      revoked.signal,
      AbortSignal.timeout(ms),
      ...(shutdown ? [shutdown] : []),
    ])
    let checking: Promise<void> | undefined
    const monitor = setInterval(() => {
      checking ??= sandbox
        .authorize(lease)
        .then((ok) => {
          if (!ok) revoked.abort()
        })
        .catch(() => revoked.abort())
        .finally(() => {
          checking = undefined
        })
    }, 500)
    let result: SandboxResult
    try {
      result = await sandbox.execute(lease, SandboxProgram.parse(program), signal, run.repositoryCheck)
    } catch (error) {
      if (signal.aborted) throw new SandboxStopped()
      throw error
    } finally {
      clearInterval(monitor)
      await checking
    }
    if (signal.aborted || !(await sandbox.authorize(lease))) throw new SandboxStopped()
    return SandboxResult.parse(result)
  }
}
