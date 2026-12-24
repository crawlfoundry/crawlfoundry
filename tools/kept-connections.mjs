// Every new server process reads the catalogs and compiles the SQL functions again, which
// takes longer than most tests. A connection that ends cleanly is therefore reset and
// answers the next request with the same address, account and settings. This is the session
// mode of a connection pool, for one process and the shared test server only.
import { Socket } from 'node:net'
import { Client, Connection } from 'pg'

// DISCARD ALL would also drop the prepared plans of all functions. The first statement
// reports the changed rows at once, see tools/shared-postgres.ts. Services recognize each
// other by the name of their connections, so an unused one has none.
const reset = `SELECT pg_stat_force_next_flush(); CLOSE ALL; SET SESSION AUTHORIZATION DEFAULT; RESET ALL; DEALLOCATE ALL; UNLISTEN *;
  SELECT pg_advisory_unlock_all(); DISCARD TEMP; DISCARD SEQUENCES; SET application_name=''`
// Each one holds about 15 MB on the server.
const most = 40

const ports = new Set()
// A link is one connection to the server. Its owner is the driver object that uses it.
const links = new Set()
const free = []
const used = new WeakMap()
const waiting = new WeakMap()
const passwords = new WeakMap()

const wire = Connection.prototype
const { connect, startup, end, _send: send, attachListeners } = wire
const { getStartupConf } = Client.prototype

// Runs a statement of this module. Its answers never reach a driver object.
function run(link, statement, done) {
  link.done = done
  wire.query.call({ _send: (data) => link.socket.write(data) }, statement)
}

function receive(link, name, message) {
  if (name === 'backendKeyData') link.hello = message
  if (!link.done) {
    // No statement is running and no transaction is open.
    if (name === 'readyForQuery') link.idle = message.status === 'I'
    if (link.owner) link.owner.emit(name, message)
    else if (name === 'errorMessage') link.socket.destroy()
  } else if (name === 'errorMessage') link.socket.destroy()
  else if (name === 'readyForQuery') {
    const { done } = link
    link.done = undefined
    done()
  }
}

function open(connection, { port, host }, settings, key) {
  const socket = connection.stream
  const link = { socket, key, database: settings.database, owner: connection, idle: false }
  links.add(link)
  used.set(connection, link)
  socket.setNoDelay(true)
  socket.connect(port, host)
  socket.once('connect', () => startup.call(connection, settings))
  socket.on('error', (error) => {
    if (link.owner?._ending && ['ECONNRESET', 'EPIPE'].includes(error.code)) return
    link.owner?.emit('error', error)
  })
  socket.on('close', () => {
    links.delete(link)
    if (free.includes(link)) free.splice(free.indexOf(link), 1)
    link.next?.fail()
    link.owner?.emit('end')
  })
  attachListeners.call({ emit: (name, message) => receive(link, name, message) }, socket)
}

// Hands an unused link to a driver object, under the name it asked for.
function give(link, connection) {
  connection.stream.destroy()
  connection.stream = link.socket
  link.owner = connection
  used.set(connection, link)
  link.socket.ref()
  run(link, 'RESET application_name', () => {
    link.idle = true
    connection.emit('backendKeyData', link.hello)
    connection.emit('readyForQuery', { name: 'readyForQuery', status: 'I' })
  })
}

function release(link) {
  const next = link.next?.connection
  link.next = undefined
  if (next) return give(link, next)
  free.push(link)
  if (free.length > most) free.shift().socket.destroy()
}

function patch() {
  Client.prototype.getStartupConf = function () {
    passwords.set(this.connection, this.password)
    return getStartupConf.call(this)
  }
  wire.connect = function (port, host) {
    if (!ports.has(Number(port)) || this.ssl) return connect.call(this, port, host)
    this._connecting = true
    waiting.set(this, { port, host })
    // The settings arrive with the next step. Only then it is known whether a link fits.
    process.nextTick(() => waiting.has(this) && this.emit('connect'))
  }
  wire.startup = function (settings) {
    const target = waiting.get(this)
    if (!target) return startup.call(this, settings)
    waiting.delete(this)
    const key = JSON.stringify([target.port, passwords.get(this), settings])
    const index = free.findLastIndex((link) => link.key === key && !link.socket.destroyed)
    if (index >= 0) return give(free.splice(index, 1)[0], this)
    // Resetting takes less than a millisecond, a new server process many of them.
    const link = [...links].find((item) => item.done && !item.owner && !item.next && item.key === key)
    if (!link || link.socket.destroyed) return open(this, target, settings, key)
    link.socket.ref()
    link.next = { connection: this, fail: () => open(this, target, settings, key) }
  }
  wire._send = function (data) {
    const link = used.get(this)
    if (link) link.idle = false
    return send.call(this, data)
  }
  wire.end = function () {
    const asked = [...links].find(({ next }) => next?.connection === this)
    if (asked) {
      asked.next = undefined
      // Nobody waits for it any more, so it no longer keeps the process open.
      asked.socket.unref()
    }
    if (asked || waiting.delete(this)) {
      process.nextTick(() => this.emit('end'))
      return
    }
    const link = used.get(this)
    if (!link?.idle || link.socket.destroyed) return end.call(this)
    this._ending = true
    used.delete(this)
    link.owner = undefined
    link.idle = false
    this.stream = new Socket().destroy()
    process.nextTick(() => this.emit('end'))
    // A process may end although it still holds such links.
    link.socket.unref()
    run(link, reset, () => release(link))
  }
}

export function keepConnections(port) {
  if (!ports.size) patch()
  ports.add(port)
}

const unused = (database) => [...links].filter((link) => !link.owner && link.database === database)
// Links that are still being reset do not count yet.
export const keptConnections = (database) =>
  unused(database).filter((link) => free.includes(link)).length

// Copying, renaming or removing a database needs all its connections closed.
export async function closeKept(database) {
  await Promise.all(
    unused(database).map(({ socket }) => {
      const closed = new Promise((done) => socket.ref().once('close', done))
      socket.destroy()
      return closed
    }),
  )
}
