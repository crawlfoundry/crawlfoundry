// Only the trusted host controller imports this file. No child process, shell,
// image pull, build, exec or caller-supplied Docker options.
import { z } from 'zod'

export const runtime = '/run/cf-sandboxd'
export const state = '/var/lib/cf-sandboxd'
export const root = '/opt/cf-sandbox'
export const label = 'org.crawlfoundry.offline-v1'
export const nameOf = (run: string) => 'cf-offline-' + z.uuid().parse(run).toLowerCase()
export type Profile = { image: string; seccomp: string; kvmGroup: number }
export function container(profile: Profile, run: string, job: string) {
  const memory = 1536 * 1024 ** 2
  return {
    Image: profile.image,
    User: '1000:1000',
    NetworkDisabled: true,
    Entrypoint: ['/usr/local/bin/node', '/opt/cf-vm/main.mjs'],
    Cmd: [],
    Env: ['CF_SANDBOX_JOB=' + job],
    Labels: { [label]: job },
    HostConfig: {
      NetworkMode: 'none',
      IpcMode: 'none',
      CgroupnsMode: 'private',
      ReadonlyRootfs: true,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges=true', 'seccomp=' + profile.seccomp],
      Memory: memory,
      MemorySwap: memory,
      NanoCpus: 2_000_000_000,
      PidsLimit: 64,
      RestartPolicy: { Name: 'no' },
      GroupAdd: [String(profile.kvmGroup)],
      Devices: [{ PathOnHost: '/dev/kvm', PathInContainer: '/dev/kvm', CgroupPermissions: 'rw' }],
      Tmpfs: { '/tmp': 'rw,noexec,nosuid,nodev,size=16m,mode=1777' },
      Mounts: [
        { Type: 'bind', Source: root + '/vm', Target: '/opt/cf-vm', ReadOnly: true },
        { Type: 'bind', Source: runtime + '/' + nameOf(run), Target: '/run/cf-sandboxd' },
      ],
      LogConfig: { Type: 'none' },
    },
  }
}

function api(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown) {
  const payload = body ? Buffer.from(JSON.stringify(body)) : undefined
  return new Promise<unknown>((resolve, reject) => {
    // Most commands never reach the sandbox and start faster without the network stack.
    const req = process.getBuiltinModule('node:http').request(
      {
        socketPath: '/var/run/docker.sock',
        agent: false,
        method,
        path: '/v1.47/containers/' + path,
        signal: AbortSignal.timeout(6000),
        headers: { 'content-type': 'application/json', 'content-length': payload?.length ?? 0 },
      },
      (res) => {
        const chunks: Buffer[] = []
        let bytes = 0
        res.on('error', reject)
        res.on('data', (part: Buffer) => {
          bytes += part.length
          if (bytes > 2 ** 20) res.destroy(new Error('Unexpected engine reply'))
          else chunks.push(part)
        })
        res.once('end', () => {
          if (!res.complete || ![200, 201, 204].includes(res.statusCode ?? 0))
            return reject(new Error('Sandbox engine unavailable'))
          try {
            resolve(bytes ? JSON.parse(Buffer.concat(chunks).toString()) : null)
          } catch {
            reject(new Error('Invalid engine reply'))
          }
        })
      },
    )
    req.once('error', reject)
    req.end(payload)
  })
}
const ContainerId = z.string().regex(/^[0-9a-f]{64}$/)
export async function provision(profile: Profile, run: string, job: string, signal: AbortSignal) {
  // Docker may complete a mutation after its client disconnects. Check cancellation
  // between requests so cleanup waits for each acknowledgement before listing jobs.
  signal.throwIfAborted()
  const reply = await api('POST', 'create?name=' + nameOf(run), container(profile, run, job))
  const { Id } = z
    .object({ Id: ContainerId, Warnings: z.array(z.string()).max(0).nullish() })
    .parse(reply)
  signal.throwIfAborted()
  await api('POST', Id + '/start')
  return Id
}

const Owned = z.object({
  Id: ContainerId,
  Names: z.array(z.string()).length(1),
  Labels: z.record(z.string(), z.string()),
})
export async function inventory() {
  const filters = encodeURIComponent(JSON.stringify({ label: [label] }))
  return z.array(Owned).parse(await api('GET', 'json?all=true&filters=' + filters))
}
export async function destroy(id: string) {
  await api('DELETE', ContainerId.parse(id) + '?force=1&v=1')
}
