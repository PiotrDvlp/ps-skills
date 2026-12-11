/**
 * Preloaded into `browser --serve`'s dev server: appends `<address> <port>` to BROWSER_LISTEN_LOG for every
 * TCP socket its Node processes listen on, so the harness drives the port only when this run's server bound it.
 * Frameworks such as the Nuxt CLI move to another port when the requested one is taken, and another
 * server answering on the requested port must not pass for this run's.
 */
import fs from 'node:fs'
import net from 'node:net'

const LOG = process.env.BROWSER_LISTEN_LOG

if (LOG) {
  const listen = net.Server.prototype.listen
  net.Server.prototype.listen = function recorded(...args) {
    this.once('listening', () => {
      const a = this.address()
      if (a && typeof a === 'object') fs.appendFileSync(LOG, `${a.address} ${a.port}\n`)
    })
    return listen.apply(this, args)
  }
}
