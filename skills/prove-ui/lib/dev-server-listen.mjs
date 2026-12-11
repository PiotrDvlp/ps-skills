/**
 * Preloaded into `browser --serve`'s dev server: appends `listen <address> <port> <pid>` to BROWSER_LISTEN_LOG for every
 * TCP socket its Node processes listen on, and `close <address> <port> <pid>` when such a server closes, so the harness
 * drives the port only while this run's server holds it. The pid lets the harness drop the sockets of a process
 * that exited without close(). Frameworks such as the Nuxt CLI move to another port
 * when the requested one is taken, and probe ports by listening and closing again; another server answering on
 * the requested port must not pass for this run's. The close is recorded when close() is called, because the
 * port is free from then on while the 'close' event waits for open connections.
 */
import fs from 'node:fs'
import net from 'node:net'

const LOG = process.env.BROWSER_LISTEN_LOG

if (LOG) {
  const record = (event, a) => {
    if (a && typeof a === 'object') fs.appendFileSync(LOG, `${event} ${a.address} ${a.port} ${process.pid}\n`)
  }
  const { listen, close } = net.Server.prototype
  net.Server.prototype.listen = function recorded(...args) {
    this.once('listening', () => record('listen', this.address()))
    return listen.apply(this, args)
  }
  net.Server.prototype.close = function recorded(...args) {
    if (this.listening) record('close', this.address())
    return close.apply(this, args)
  }
}
