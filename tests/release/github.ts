import assert from 'node:assert/strict'
import { call, docker } from './commands.ts'

const marker = '/var/lib/cf-github/marker'

// Uses the real controller and containers, but never contacts GitHub. The marker
// stands for the keys, which only exist once somebody registers an app there.
export function githubService(home: string, id: string) {
  const service = id + '-github-1'
  const command = (controller: string, ...args: string[]) =>
    call(process.execPath, [controller, 'github', '--home', home, ...args])
  const inside = (code: string) => docker('exec', service, 'node', '-e', code)
  const kept = () => {
    assert.equal(inside(`process.stdout.write(require('node:fs').readFileSync('${marker}'))`), id)
    assert.equal(docker('inspect', '--format', '{{.State.Health.Status}}', service), 'healthy')
  }
  return {
    kept,
    enable(controller: string) {
      command(controller)
      const format = '{{.Config.User}} {{.HostConfig.ReadonlyRootfs}} {{.HostConfig.Privileged}}'
      assert.equal(docker('inspect', '--format', format, service), '10001:10001 true false')
      const mounts = '{{range .Mounts}}{{println .Destination .RW}}{{end}}'
      const app = docker('inspect', '--format', mounts, id + '-app-1').split('\n')
      assert.ok(app.includes('/run/cf-github false'))
      assert.ok(!app.some((line) => line.startsWith('/var/lib/cf-github')))
      inside(`require('node:fs').writeFileSync('${marker}','${id}',{mode:0o600})`)
      kept()
    },
    // Switching off removes the container and keeps the keys for the next time.
    finish(controller: string) {
      command(controller, '--disable')
      assert.equal(docker('ps', '-aq', '--filter', 'name=^/' + service + '$'), '')
      command(controller)
      kept()
      command(controller, '--disable')
      // The final Compose teardown no longer includes this disposable profile.
      docker('volume', 'rm', id + '_github-store', id + '_github-socket')
      docker('network', 'rm', id + '_github-outbound')
    },
  }
}
