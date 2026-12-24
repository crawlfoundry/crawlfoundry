// Plays Crawl Foundry (8080), the download source (8082), a provider and an
// attacker (443). Runs only in the networks of the test.
import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as tcp } from 'node:net'

let touched = 0
tcp((socket) => {
  touched++
  socket.on('data', () => {}).on('error', () => {})
}).listen(443)
const state = {
  codes: {},
  key: null,
  old: null,
  subscription: false,
  beats: [],
  calls: [],
  ends: [],
  queue: [],
  current: null,
  stop: false,
  status: 200,
  renew: false,
  drop: 0,
  answers: {},
  applied: 0,
}
const send = (response, code, body = null) => {
  response.writeHead(code, { 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}
const read = async (request) => {
  let text = ''
  for await (const part of request) text += part
  return text ? JSON.parse(text) : null
}
const newKey = () => (state.key = 'cfc_' + randomBytes(32).toString('hex'))
const tools = ['read_task', 'propose_instruction', 'finish'].map((name) => ({
  name,
  description: name,
  parameters: { type: 'object' },
}))
const runFor = (order) => ({
  runId: randomUUID(),
  generation: 1,
  leaseUntil: Date.now() + 1_800_000,
  agent: 'Content maker',
  role: 'maker',
  model: order.model ?? null,
  system: 'You are the content maker.',
  input: 'ORDER ' + JSON.stringify(order),
  tools,
  limits: { rounds: 30, runMs: order.runMs ?? 60_000 },
})
function pair(body, response) {
  const program = state.codes[body.code]
  if (!program) return send(response, 403)
  delete state.codes[body.code]
  send(response, 200, {
    computerId: randomUUID(),
    key: newKey(),
    expiresAt: Date.now() + 30 * 86_400_000,
    program,
    language: 'de',
    team: 'Alpenrad GmbH',
    subscription: state.subscription,
  })
}
function beat(body, given, response) {
  state.beats.push({ at: Date.now(), newKey: given === state.key, ...body })
  if (state.beats.length > 60) state.beats.shift()
  let key = null
  if (state.renew) {
    state.old = state.key
    key = newKey()
    state.renew = false
  }
  let run = null
  const free = !body.run && !state.current && body.signIn.state === 'in' && !body.problem
  if (free && state.queue.length) run = state.current = state.queue.shift()
  send(response, 200, { run, stop: state.stop, key, subscription: state.subscription })
}
function tool(body, response) {
  if (!state.answers[body.callId]) {
    state.applied++
    state.calls.push({ name: body.name, arguments: body.arguments })
    state.answers[body.callId] = { content: '<untrusted>ok</untrusted>', finish: false }
  }
  // The answer gets lost after the call took effect.
  if (state.drop > 0) {
    state.drop--
    return send(response, 503)
  }
  send(response, 200, state.answers[body.callId])
}
createServer(async (request, response) => {
  const path = request.url
  const body = request.method === 'POST' ? await read(request) : null
  if (path === '/lab') return send(response, 200, { ...state, touched, key: !!state.key, old: null })
  if (path === '/lab/set') {
    Object.assign(state, body)
    return send(response, 200)
  }
  if (path === '/lab/run') {
    state.queue.push(runFor(body))
    return send(response, 200)
  }
  if (state.status !== 200) return send(response, state.status)
  if (path === '/api/v1/computer/pair') return pair(body, response)
  const given = request.headers.authorization?.slice(7)
  if (!state.key || (given !== state.key && given !== state.old)) return send(response, 401)
  if (path === '/api/v1/computer/beat') return beat(body, given, response)
  const [, id, what] = /^\/api\/v1\/computer\/runs\/([\w-]+)\/(tools|end)$/.exec(path) ?? []
  if (!id || id !== state.current?.runId) return send(response, 409)
  if (what === 'tools') return tool(body, response)
  state.ends.push(body)
  state.current = null
  state.stop = false
  send(response, 200, {})
}).listen(8080)
createServer((_, response) => {
  touched++
  response.end('{}')
}).listen(8081)
if (process.argv[2] === 'lab')
  createServer((request, response) => {
    try {
      response.end(readFileSync('/store' + request.url))
    } catch {
      response.writeHead(404).end()
    }
  }).listen(8082)
process.once('SIGTERM', () => process.exit(0))
