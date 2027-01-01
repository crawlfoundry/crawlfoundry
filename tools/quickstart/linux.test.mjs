import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const bash =
  process.platform === 'win32' ? join(process.env.ProgramFiles, 'Git', 'bin', 'bash.exe') : '/bin/bash'
const script = readFileSync(new URL('./linux.sh', import.meta.url), 'utf8')
const code = '0123456789ABCDEF0123456789ABCDEF'
const image =
  'ghcr.io/crawlfoundry/crawlfoundry@sha256:cd9599bb0abfc3176921694bd862f58320f330ec3f101d215ae3091e1e34bffd'

// No real binaries on PATH, no shell startup files. Keep simulated commands on fd 3.
const fakes = String.raw`
PATH=/nonexistent
exec 3>&2
OSTYPE=$TEST_OS
opened=no
sleep() {
  if [[ $1 == 10 ]]; then
    [[ $BAD == slow && $elapsed == 0 ]] || return 1
  fi
  return 0
}
mac_brew() { [[ $BAD != nobrew ]] && echo brew; }
brew() { echo "brew $*" >&3; MISSING=no; }
mac_app() { [[ $MISSING == no ]] && echo /Applications/Docker.app; }
mac_cli() {
  if [[ $3 == version && $BAD == stopped && $opened == no ]]; then return 1; fi
  fake_docker "$@"
}
open() { echo "open $*" >&3; opened=yes; }
lsof() { [[ $BAD == macport && $2 == -iTCP:3100 ]]; }
docker_target() { echo 'ubuntu noble amd64'; }
curl() { echo fixture; }
sha256sum() {
  read -r payload
  if [[ $BAD == key ]]; then echo wrong; else echo '1500c1f56fa9e26b9b8f42452a553675796ade0807cdce11975eb98170b3a570  -'; fi
}
ss() { if [[ $BAD == full || ( $BAD == port && $3 == 'sport = :3100' ) ]]; then echo busy; fi; }
fake_docker() {
  echo "$*" >&3
  if [[ $1 == context ]]; then echo "$ENDPOINT"; return; fi
  [[ $1 == --host && $3 != "$BAD" ]] || return 1
  case $3 in
    version) echo "$PLATFORM" ;;
    volume) if [[ $BAD == race && $port != 3100 ]]; then echo "$name"; else echo "$VOLUMES"; fi ;;
    ps) if [[ $BAD == malformed ]]; then echo 'bad-id'; else echo 123456abcdef; fi ;;
    inspect) echo 3101 ;;
    pull) echo private-log ;;
    run)
      if [[ $BAD == resume ]]; then return 2; fi
      echo private-log >&2
      echo private-log
      echo 'Starting isolated database'
      echo 'Installing schema'
      echo 'Starting services'
      echo 'JavaScript rendering: available'
      local address='http://127.0.0.1:3100'
      if [[ $* == *' --origin '* && $BAD != stale ]]; then for address in "$@"; do :; done; fi
      if [[ $BAD != wrong ]]; then echo "Open $address and enter the one-time setup code (15 minutes)."; fi
      if [[ $BAD == duplicate ]]; then echo "$CODE"; fi
      if [[ $BAD != empty ]]; then echo "$CODE"; fi ;;
    *) return 1 ;;
  esac
}
if [[ $MISSING == no ]]; then docker() { fake_docker "$@"; }; fi
sudo() {
  if [[ $1 == /usr/bin/docker ]]; then shift; fake_docker "$@"; return; fi
  echo "sudo $*" >&3
  [[ $1 != "$BAD" ]] || return 1
  if [[ $1 == dd ]]; then while read -r line; do echo "$line" >&3; done; fi
}
if [[ $BAD == slow ]]; then show_elapsed; else install_crawl_foundry <<< "$INPUT"; fi`

function run(env = {}, input = 'j\n', status = 0) {
  const result = spawnSync(bash, ['--noprofile', '--norc', '-s'], {
    encoding: 'utf8',
    input: (env.UPDATE ? script.replace('updates=no', 'updates=yes') : script) + '\n' + fakes,
    timeout: 10000,
    env: {
      SystemRoot: process.env.SystemRoot,
      TEST_OS: 'linux-gnu',
      BASH_COMPAT: '3.2',
      INPUT: input,
      LANG: 'de_DE.UTF-8',
      HOME: '/home/user',
      CODE: code,
      MISSING: 'no',
      BAD: '',
      VOLUMES: '',
      PLATFORM: 'linux/amd64',
      ENDPOINT: 'unix:///home/user/.docker/desktop/docker.sock',
      ...env,
    },
  })
  assert.ifError(result.error)
  assert.equal(result.status, status, result.stdout + result.stderr)
  assert.doesNotMatch(result.stdout + result.stderr, /private-log/)
  if (status) assert.ok(!result.stdout.includes(code))
  return result
}

test('asks before Docker access and accepts cancellation by default', () => {
  for (const input of ['n\n', '\n', '']) assert.equal(run({}, input).stderr, '')
  assert.equal(run({ MISSING: 'yes' }, 'n\n').stderr, '')
})

test('pulls and runs only the pinned release, then shows the setup details', () => {
  const { stdout, stderr } = run()
  assert.ok(stderr.includes('pull --quiet ' + image))
  assert.ok(
    stderr.includes(
      'run --rm --pull=never --mount type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock ' +
        image +
        ' install',
    ),
  )
  assert.match(
    stderr,
    /Datenbank starten.*Datenbank einrichten.*Lokale Dienste starten.*Einrichtungscode anfordern/s,
  )
  assert.ok(!stderr.includes(code))
  assert.match(stdout, /Öffne http:\/\/127\.0\.0\.1:3100/)
  assert.ok(stdout.includes(code))
  assert.doesNotMatch(stderr, /sudo/)
  assert.match(run({ PLATFORM: 'linux/arm64', LANG: 'en_US.UTF-8' }, 'yes\n').stdout, /Open http/)
})

test('refuses remote hosts, unsupported architectures and unverifiable storage', () => {
  for (const env of [
    { ENDPOINT: 'ssh://remote' },
    { DOCKER_HOST: 'tcp://remote' },
    { PLATFORM: 'linux/386' },
    { VOLUMES: 'crawlfoundry', BAD: 'malformed' },
    { BAD: 'full' },
    { BAD: 'volume' },
    { BAD: 'version' },
  ]) {
    assert.doesNotMatch(run(env, 'j\n', 1).stderr, / pull | run /)
  }
})

test('failed downloads, startup or missing code never claim success', () => {
  for (const BAD of ['pull', 'run', 'empty', 'wrong', 'duplicate']) {
    assert.doesNotMatch(run({ BAD }, 'j\n', 1).stdout, /Öffne http/)
  }
})

test('optional Docker setup uses signed packages and asks again before app installation', () => {
  const env = { MISSING: 'yes' }
  const declined = run(env, 'j\nn\n')
  assert.match(declined.stderr, /sudo systemctl start docker/)
  assert.doesNotMatch(declined.stderr, / pull | run /)
  const { stderr, stdout } = run(env, 'j\nj\n')
  assert.match(stderr, /URIs: https:\/\/download.docker.com\/linux\/ubuntu\nSuites: noble/)
  assert.match(stderr, /Signed-By: \/etc\/apt\/keyrings\/docker.asc/)
  assert.equal(stderr.match(/sudo dd conv=excl /g)?.length, 2)
  assert.match(stderr, /--no-remove --no-upgrade docker-ce /)
  assert.doesNotMatch(stderr, /usermod|groupadd|apt-get remove/)
  assert.match(stderr, /--host unix:\/\/\/var\/run\/docker.sock run /)
  assert.ok(stdout.includes(code))
})

test('failed checks stop before the repository is added', () => {
  for (const BAD of ['key', 'apt-get']) {
    const { stderr } = run({ MISSING: 'yes', BAD }, 'j\nj\n', 1)
    assert.doesNotMatch(stderr, /sudo dd| pull | run /)
  }
})

test('a concurrent repository setup stops installation without overwriting it', () => {
  const { stderr } = run({ MISSING: 'yes', BAD: 'dd' }, 'j\nj\n', 1)
  assert.match(stderr, /sudo dd conv=excl /)
  assert.doesNotMatch(stderr, /sudo chmod|docker-ce | pull | run /)
})

const mac = { TEST_OS: 'darwin23', ENDPOINT: 'unix:///home/user/.docker/run/docker.sock' }

test('updating requires an explicit listed name and confirmation, with no install fallback', () => {
  for (const os of [{}, mac]) {
    const env = { ...os, VOLUMES: 'crawlfoundry\nsite-2', UPDATE: 'yes' }
    assert.doesNotMatch(run(env, 'j\nsite-2\nn\n').stderr, / pull | run /)
    assert.doesNotMatch(run(env, 'j\nsite-3\nj\n', 1).stderr, / pull | run /)
    const input = 'j\nsite-2\nj\n'
    const result = run(env, input)
    assert.ok(result.stderr.includes(image + ' update --name site-2 --lang de'))
    assert.ok(!result.stdout.includes(code))
    assert.doesNotMatch(run({ ...env, BAD: 'run' }, input, 1).stderr, / install /)
    assert.match(run({ ...env, BAD: 'resume' }, input, 2).stderr, /Update offen/)
  }
})

test('additional installations keep existing data and avoid stopped ports on both systems', () => {
  for (const env of [{}, mac]) {
    const current = { ...env, VOLUMES: 'crawlfoundry\ncrawlfoundry-2' }
    assert.doesNotMatch(run(current, 'j\nn\n').stderr, / pull | run /)
    const { stdout, stderr } = run(current, 'j\nj\n')
    assert.match(stderr, /install --name crawlfoundry-3 --origin http:\/\/127\.0\.0\.1:3102/)
    assert.match(stdout, /Öffne http:\/\/127\.0\.0\.1:3102/)
    assert.ok(stdout.includes(code))
    run({ ...current, BAD: 'stale' }, 'j\nj\n', 1)
    assert.doesNotMatch(run({ ...current, BAD: 'race' }, 'j\nj\n', 1).stderr, / run /)
  }
})

test('an occupied default port offers a separate installation and cancellation is safe', () => {
  for (const env of [{ BAD: 'port' }, { ...mac, BAD: 'macport' }]) {
    assert.doesNotMatch(run(env, 'j\n').stderr, / pull | run |open /)
    assert.match(
      run(env, 'j\nj\n').stderr,
      /install --name crawlfoundry-2 --origin http:\/\/127\.0\.0\.1:3102/,
    )
  }
})

test('macOS uses Docker Desktop directly without sudo, even with no default socket symlink', () => {
  const { stdout, stderr } = run({
    ...mac,
    ENDPOINT: 'unix:///var/run/docker.sock',
    PLATFORM: 'linux/arm64',
  })
  assert.ok(stdout.includes(code))
  assert.ok(stderr.includes('--host ' + mac.ENDPOINT + ' pull --quiet ' + image))
  assert.doesNotMatch(stderr, /sudo|brew |open /)
  assert.doesNotMatch(
    run({ ...mac, ENDPOINT: 'ssh://other-machine' }, 'j\n', 1).stderr,
    / pull | run |open /,
  )
})

test('macOS asks before installing Desktop, opening it and accessing Docker', () => {
  const missing = { ...mac, MISSING: 'yes', BAD: 'stopped' }
  assert.equal(run(missing, 'n\n').stderr, '')
  assert.doesNotMatch(run(missing, 'j\nn\n').stderr, /open | pull /)
  assert.doesNotMatch(run(missing, 'j\nj\nn\n').stderr, /open | pull /)
  const { stdout, stderr } = run(missing, 'j\nj\nj\n')
  assert.match(stderr, /brew install --cask docker-desktop/)
  assert.match(stderr, /open \/Applications\/Docker.app/)
  assert.ok(stdout.includes(code))
  assert.doesNotMatch(stderr, /sudo/)
})

test('macOS gives the official instructions without installing Homebrew', () => {
  const missing = { ...mac, MISSING: 'yes', BAD: 'nobrew' }
  assert.equal(run(missing, 'n\n').stderr, '')
  const { stderr } = run(missing, 'j\n', 1)
  assert.equal(stderr.trim(), 'open https://docs.docker.com/desktop/setup/install/mac-install/')
})

test('waiting users get elapsed time without raw installer logs', () => {
  assert.match(run({ BAD: 'slow' }).stderr, /Läuft noch … 10 s/)
  assert.match(run({ ...mac, BAD: 'slow', LANG: 'en_US.UTF-8' }).stderr, /Still working … 10 s/)
})

test('macOS stops with restart guidance when Docker Desktop remains unavailable', () => {
  const { stdout, stderr } = run({ ...mac, BAD: 'version' }, 'j\nj\n', 1)
  assert.match(stdout, /Warte auf Docker Desktop … 10 s/)
  assert.match(stderr, /Starte diese Datei erneut/)
  assert.doesNotMatch(stderr, / pull | run /)
})
