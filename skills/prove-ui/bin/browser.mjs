#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

class HarnessError extends Error {
  constructor(code, message, help = []) {
    super(message)
    this.code = code
    this.help = help
  }
}

const fail = (code, message, help = []) => {
  throw new HarnessError(code, message, help)
}

const report = (e) => {
  const known = e instanceof HarnessError
  const lines = [`error: ${e.message}`, `code: ${known ? e.code : 'UNEXPECTED'}`]
  ;(known ? e.help : []).forEach((h, i) => lines.push(`help[${i + 1}]: ${h}`))
  console.error(lines.join('\n'))
  process.exitCode = known && e.code === 'USAGE' ? 2 : 1
}

const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' })
  if (r.error) fail('GIT_SPAWN_FAILED', `git could not be executed: ${r.error.message}`)
  if (r.status !== 0) fail('GIT_FAILED', `git ${args.join(' ')} exited ${r.status}: ${r.stderr.trim()}`)
  return r.stdout.trim()
}

const resolveIdentity = (cwd) => {
  const topLevel = git(cwd, 'rev-parse', '--path-format=absolute', '--show-toplevel')
  const branch = git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD')
  if (branch === 'HEAD') fail('BRANCH_IDENTITY_UNRESOLVED', 'refusing to key a run on a detached HEAD', ['check out a branch; the dev-server port is derived from its name'])
  return { topLevel, slug: createHash('sha256').update(branch, 'utf8').digest('hex') }
}

/** macOS `/tmp` is a symlink to `/private/tmp` and git reports resolved paths, so compare real paths. */
const samePath = (a, b) => {
  if (a === b) return true
  try {
    return fs.realpathSync(a) === fs.realpathSync(b)
  } catch {
    return false
  }
}

const devServerPort = (slug) => 4100 + (parseInt(slug.slice(0, 4), 16) % 800)
const userTmp = () => path.join('/tmp', `claude-${process.getuid()}`)
/** vite-node serves over a unix socket in TMPDIR, so the path stays short; Nitro moves to TCP via NITRO_NO_UNIX_SOCKET. */
const devServerTmp = (slug) => path.join(userTmp(), `dv-${slug.slice(0, 8)}`)

const USAGE = `usage: browser run <script.mjs> [--serve] [--timeout <seconds>]

  Runs the script's default export against headless Chromium, Firefox or WebKit (the check's
  \`browser\` export) from the checkout root. The export receives { page, context, shot, baseUrl };
  shot(name, { fullPage }) saves <run>/<name>.png under .distro/browser/: the viewport, or the
  whole page when fullPage is true. --serve starts npm run dev on the branch's port first and
  always stops it; it refuses a port another run holds or that a server it did not start answers.
  Default timeout 180 s, check loading and dev-server start included.`

const flagValue = (argv, name) => {
  const i = argv.indexOf(`--${name}`)
  if (i === -1) return undefined
  const v = argv[i + 1]
  if (v === undefined || v.startsWith('--')) fail('USAGE', `flag --${name} needs a value\n${USAGE}`)
  return v
}

const LIB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib')
const PRELOADS = ['dev-server-proxy.mjs', 'dev-server-listen.mjs'].map((f) => `--import ${pathToFileURL(path.join(LIB, f)).href}`).join(' ')
const runtimePath = () => path.join(os.homedir(), '.dev-browser', 'node_modules', 'playwright', 'index.mjs')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const portOpen = (port) =>
  new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1')
    s.once('connect', () => {
      s.destroy()
      resolve(true)
    })
    s.once('error', () => resolve(false))
  })

/** Chromium ignores HTTPS_PROXY and cannot take credentials in --proxy-server, so the sandbox proxy is handed to Playwright split. */
const proxyFromEnv = () => {
  const raw = process.env.HTTPS_PROXY ?? process.env.https_proxy
  if (!raw) return undefined
  const u = new URL(raw)
  return { server: `${u.protocol}//${u.host}`, ...(u.username ? { username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) } : {}) }
}

/** Engines a check may name with `export const browser`; a check without the export runs 'chromium'. */
const BROWSERS = ['chromium', 'firefox', 'webkit']

/** Startup cap in ms for launch + first page + readiness probe; env PROVE_UI_START_TIMEOUT_MS overrides it (tests); a value that is not a positive finite number falls back to 30000. */
const startTimeoutMs = () => {
  const ms = Number(process.env.PROVE_UI_START_TIMEOUT_MS)
  return Number.isFinite(ms) && ms > 0 ? ms : 30000
}

/** How long teardown waits for an owned launch that has not settled, and for each `context.close()`: min(10000, 2 * startTimeoutMs()) ms. */
const graceMs = () => Math.min(10000, 2 * startTimeoutMs())

/** Resolves the promise's value, or undefined when it rejects or `ms` pass first. */
const within = (promise, ms) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    promise.then(resolve, () => resolve()).finally(() => clearTimeout(timer))
  })

/** The check module's `browser` export, or 'chromium' when it is undefined; throws HarnessError BROWSER_INVALID for any value outside BROWSERS. */
const browserOf = (mod, scriptPath) => {
  const name = mod.browser === undefined ? 'chromium' : mod.browser
  if (!BROWSERS.includes(name)) fail('BROWSER_INVALID', `${scriptPath} exports browser ${JSON.stringify(mod.browser)}; expected one of ${BROWSERS.join(', ')}`, ["set `export const browser` to a literal 'webkit' or 'firefox', or remove it for chromium"])
  return name
}

/**
 * Launches `playwright[name]` with a persistent profile, takes `pages()[0] ?? newPage()` and awaits `page.evaluate(() => 1)`,
 * all within min(startTimeoutMs(), deadline - now). Resolves { context, page }.
 * Rejects HarnessError BROWSER_START_FAILED when launch rejects or the cap is hit first (sandbox hint for firefox and webkit),
 * BROWSER_TIMEOUT when the run deadline is hit first. Calls `own(launchPromise)` before awaiting it, so teardown can close a late context.
 * Playwright's own launch timeout is budget + graceMs(), a backstop only; a deadline-limited launch that times out is BROWSER_TIMEOUT.
 */
const startBrowser = async ({ playwright, name, profile, proxy, deadline, own }) => {
  const cap = startTimeoutMs()
  const left = deadline - Date.now()
  const budget = Math.max(0, Math.min(cap, left))
  const hint = name === 'chromium' ? 'rerun once; run the doctor preflight if it repeats' : 'WebKit and Firefox do not start inside the Claude Code sandbox; rerun this command with the sandbox off'
  const failed = (why) => new HarnessError('BROWSER_START_FAILED', `${name} did not start: ${why}`, [hint])
  const deadlineLimited = left <= cap
  const timedOut = () => new HarnessError('BROWSER_TIMEOUT', `${name} did not start within the run timeout`, name === 'chromium' ? [] : [hint])
  const launch = new Promise((resolve) => resolve(playwright[name].launchPersistentContext(profile, { headless: true, ...(name === 'chromium' ? { args: ['--single-process'] } : {}), timeout: budget + graceMs(), ...(proxy ? { proxy } : {}) })))
  own(launch)
  const started = (async () => {
    const context = await launch
    const page = context.pages()[0] ?? (await context.newPage())
    await page.evaluate(() => 1)
    return { context, page }
  })()
  let timer
  const capped = new Promise((_, reject) => {
    timer = setTimeout(() => reject(deadlineLimited ? timedOut() : failed(`no page within ${cap} ms`)), budget)
  })
  try {
    const mapped = started.catch((e) => {
      if (e instanceof HarnessError) throw e
      if (deadlineLimited && (Date.now() >= deadline || e?.name === 'TimeoutError')) throw timedOut()
      throw failed(e?.message ?? e)
    })
    return await Promise.race([mapped, capped])
  } finally {
    clearTimeout(timer)
    started.catch(() => {})
  }
}

/** EPERM counts as alive: inside the Claude Code sandbox a live process this command did not start answers EPERM, a missing one ESRCH. */
const alive = (target) => {
  try {
    process.kill(target, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}

const groupAlive = (pid) => alive(-pid)

/**
 * Claims `port` for this process across every worktree of this user: writes `<userTmp>/prove-ui-ports/<port>/<pid>`,
 * removes entries of dead pids, and throws BROWSER_PORT_BUSY (after removing its own entry) when another live pid has one.
 * Two runs that claim at the same instant both refuse, never both proceed. Returns the release function.
 */
const claimPort = (port) => {
  const dir = path.join(userTmp(), 'prove-ui-ports', String(port))
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const own = path.join(dir, String(process.pid))
  fs.writeFileSync(own, '')
  const release = () => fs.rmSync(own, { force: true })
  const holders = []
  for (const name of fs.readdirSync(dir)) {
    const pid = Number(name)
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue
    if (alive(pid)) holders.push(pid)
    else fs.rmSync(path.join(dir, name), { force: true })
  }
  if (holders.length > 0) {
    release()
    fail('BROWSER_PORT_BUSY', `another prove-ui run (pid ${holders.join(', ')}) holds port ${port}`, ['two branches map to this port; wait until that run ends, then rerun', `if no prove-ui run is active, the pid was reused: remove ${dir}/${holders[0]}`])
  }
  return release
}

/** Bind addresses that answer on 127.0.0.1; `::` assumes the default dual-stack socket, and `::1` answers only over IPv6. */
const IPV4_LOOPBACK_BINDS = ['127.0.0.1', '0.0.0.0', '::', '::ffff:127.0.0.1']

const STRANGER_MS = 5000

const serve = ({ worktree, port, log, tmpdir }) => {
  const out = fs.openSync(log, 'a')
  const listenLog = path.join(path.dirname(log), 'dev-listen.log')
  const child = spawn('npm', ['run', 'dev', '--', '--host', '127.0.0.1', '--port', String(port)], { cwd: worktree, detached: true, stdio: ['ignore', out, out], env: { ...process.env, NODE_USE_ENV_PROXY: process.env.NODE_USE_ENV_PROXY ?? '1', TMPDIR: tmpdir, NITRO_NO_UNIX_SOCKET: '1', NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} ${PRELOADS}`.trim(), BROWSER_PROXY_LOG: path.join(path.dirname(log), 'dev-proxy.log'), BROWSER_LISTEN_LOG: listenLog } })
  /** `<address> <port>` of each socket whose last record is a listen, not a close, by a process still alive; `any` is false when nothing was recorded. */
  const listening = () => {
    let lines = []
    try {
      lines = fs.readFileSync(listenLog, 'utf8').split('\n').filter(Boolean)
    } catch {}
    const last = new Map()
    for (const line of lines) {
      const [event, address, port, pid] = line.split(' ')
      last.set(`${address} ${port}`, { event, pid: Number(pid) })
    }
    return { any: lines.length > 0, held: [...last].filter(([, r]) => r.event === 'listen' && alive(r.pid)).map(([socket]) => socket) }
  }
  let exited = null
  child.on('exit', (code, signal) => {
    exited = signal ?? code ?? 'exit'
  })
  child.on('error', (e) => {
    exited = e.code ?? e.message
  })
  const stop = async () => {
    if (child.pid === undefined) return
    for (const signal of ['SIGTERM', 'SIGKILL']) {
      try {
        process.kill(-child.pid, signal)
      } catch {}
      for (let i = 0; i < 20 && groupAlive(child.pid); i++) await sleep(250)
      if (!groupAlive(child.pid)) return
    }
    fail('BROWSER_SERVER_LEFT_RUNNING', `the dev server's process group ${child.pid} survived SIGKILL`, [`log: ${log}`])
  }
  /**
   * Resolves once port answers and this run's server holds a socket that answers on 127.0.0.1:port. A port that keeps
   * answering without one for STRANGER_MS is BROWSER_PORT_BUSY: a server records its socket only once its event loop
   * runs again after the bind, which a busy start can delay.
   */
  const ready = async (deadline) => {
    let strangerSince = null
    for (;;) {
      const open = await portOpen(port)
      const { any, held } = listening()
      if (open && IPV4_LOOPBACK_BINDS.some((a) => held.includes(`${a} ${port}`))) return
      if (!open) strangerSince = null
      else strangerSince ??= Date.now()
      if (open && Date.now() - strangerSince >= STRANGER_MS) {
        const why = !any ? 'its Node processes recorded no listening socket: the dev script replaces NODE_OPTIONS, or the server is not a Node process' : held.length === 0 ? 'it closed every socket it listened on, or the process that held it exited' : `it listens on ${held.join(', ')} instead`
        fail('BROWSER_PORT_BUSY', `port ${port} answers, but this run's dev server did not bind it (${why})`, ['another server took the port while this one started: run the doctor preflight, and rerun once the port is free', 'if the dev server never binds 127.0.0.1, 0.0.0.0 or :: on --port itself, --serve cannot prove it: stop and report', `log: ${log}`])
      }
      if (exited !== null && !open) fail('BROWSER_SERVER_FAILED', `npm run dev exited (${exited}) before port ${port} opened`, [`log: ${log}`])
      if (Date.now() > deadline) fail('BROWSER_TIMEOUT', `the dev server did not open port ${port} within the timeout`, [`log: ${log}`])
      await sleep(500)
    }
  }
  return { stop, ready }
}

/** " (at file:line:col)" for the error's first stack frame in the check file, else its first frame outside node internals; '' when there is none. */
const frameIn = (e, scriptPath) => {
  const frames = String(e?.stack ?? '').split('\n').flatMap((line) => {
    const m = /^\s+at (?:async )?(?:.*\()?(.+?):(\d+):(\d+)\)?$/.exec(line)
    if (!m) return []
    let file = m[1]
    try {
      if (file.startsWith('file:')) file = fileURLToPath(file)
    } catch {}
    return [{ file, at: `${file}:${m[2]}:${m[3]}` }]
  })
  const frame = frames.find((f) => samePath(f.file, scriptPath)) ?? frames.find((f) => !f.file.startsWith('node:'))
  return frame ? ` (at ${frame.at})` : ''
}

/** Imports the check (its top-level code runs here, so TMPDIR must already be the run's tmp), calls onCheckLoaded, then imports the runtime; validates the export and the engine executable. */
const loadCheck = async (scriptPath, runtime, onCheckLoaded) => {
  const mod = await import(pathToFileURL(scriptPath).href).catch((e) => {
    const at = frameIn(e, scriptPath)
    fail('BROWSER_SCRIPT_FAILED', `${path.basename(scriptPath)} could not be loaded: ${e?.message ?? e}${at}`, e instanceof SyntaxError && !at ? [`node --check ${JSON.stringify(scriptPath)} shows the line`] : [])
  })
  onCheckLoaded()
  if (typeof mod.default !== 'function') fail('BROWSER_SCRIPT_INVALID', `${scriptPath} has no default-exported function`)
  const engine = browserOf(mod, scriptPath)
  const playwright = await import(pathToFileURL(runtime).href)
  if (engine !== 'chromium') {
    let executable
    try {
      executable = playwright[engine].executablePath()
    } catch (e) {
      fail('BROWSER_RUNTIME_MISSING', `no ${engine} executable for this host: ${e?.message ?? e}`, [`${engine} does not run on this platform: update the Playwright runtime, or report the fix as not verified in ${engine}`])
    }
    if (!fs.existsSync(executable)) {
      fail('BROWSER_RUNTIME_MISSING', `no ${engine} executable at ${executable}`, [`node ~/.dev-browser/node_modules/playwright/cli.js install ${engine}`])
    }
  }
  return { mod, engine, playwright }
}

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']
let runDir = null

const runCmd = async (argv) => {
  const script = argv[1]
  if (!script || script.startsWith('--')) fail('USAGE', USAGE)
  const timeout = Number(flagValue(argv, 'timeout') ?? 180)
  if (!Number.isFinite(timeout) || timeout <= 0) fail('USAGE', `--timeout must be a positive number of seconds\n${USAGE}`)
  const id = resolveIdentity(process.cwd())
  if (!samePath(id.topLevel, process.cwd())) fail('CWD_NOT_WORKTREE_ROOT', `run browser from the worktree root (${id.topLevel})`)
  const scriptPath = path.resolve(script)
  if (!fs.existsSync(scriptPath)) fail('BROWSER_SCRIPT_MISSING', `${scriptPath} does not exist`)
  const runtime = runtimePath()
  if (!fs.existsSync(runtime)) {
    fail('BROWSER_RUNTIME_MISSING', `no Playwright runtime at ${runtime}`, ['npm i -g dev-browser@0.2.9, then dev-browser install (see the dev-browser skill)'])
  }
  const root = path.join(id.topLevel, '.distro', 'browser')
  fs.mkdirSync(root, { recursive: true })
  const run = fs.mkdtempSync(path.join(root, `run-${new Date().toISOString().replace(/[:.]/g, '-')}-`))
  const tmp = path.join(run, 'tmp')
  const profile = path.join(run, 'profile')
  fs.mkdirSync(tmp)
  process.env.TMPDIR = tmp
  runDir = run
  const deadline = Date.now() + timeout * 1000
  let phase = 'check'
  const timedOut = () =>
    phase === 'check'
      ? new HarnessError('BROWSER_TIMEOUT', `${path.basename(scriptPath)} top-level code did not finish within ${timeout} s`, ['move the wait from the top level into default()'])
      : new HarnessError('BROWSER_TIMEOUT', phase === 'runtime' ? `the Playwright runtime did not load within ${timeout} s` : `the script did not finish within ${timeout} s`)
  let timer
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => reject(timedOut()), Math.max(0, deadline - Date.now()))
    timer.unref()
  })
  expired.catch(() => {})
  let label = null
  Object.defineProperty(globalThis, Symbol.for('prove-ui.browser'), { get: () => label })
  const abandon = () => {
    fs.rmSync(run, { recursive: true, force: true })
    process.exit(130)
  }
  for (const signal of SIGNALS) process.on(signal, abandon)
  const { mod, engine, playwright } = await Promise.race([
    loadCheck(scriptPath, runtime, () => {
      phase = 'runtime'
      timer.ref()
    }),
    expired
  ])
    .catch((e) => {
      fs.rmSync(run, { recursive: true, force: true })
      throw e
    })
    .finally(() => {
      for (const signal of SIGNALS) process.off(signal, abandon)
    })
  phase = 'run'

  const port = devServerPort(id.slug)

  let server = null
  let releasePort = null
  let context = null
  let launch = null
  let settled = false
  let cleaning = null
  const cleanup = () => (cleaning ??= teardown())
  const teardown = async () => {
    settled = true
    const c = context ?? (launch ? await within(launch, graceMs()) : undefined)
    if (!c && launch) launch.then((late) => late.close()).catch(() => {})
    context = null
    if (c) await within(c.close(), graceMs())
    const s = server
    server = null
    try {
      if (s) await s.stop()
    } finally {
      releasePort?.()
      releasePort = null
      fs.rmSync(profile, { recursive: true, force: true })
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }
  let stopping = false
  const onSignal = () => {
    if (stopping) return
    stopping = true
    cleanup().finally(() => process.exit(130))
  }
  for (const signal of SIGNALS) process.on(signal, onSignal)
  for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {})

  try {
    if (argv.includes('--serve')) {
      releasePort = claimPort(port)
      if (await portOpen(port)) fail('BROWSER_PORT_BUSY', `port ${port} already accepts connections`, ['a dev server for this branch, or for another branch that maps to this port, is still running; rerun once it has stopped'])
      const serverTmp = devServerTmp(id.slug)
      fs.mkdirSync(serverTmp, { recursive: true, mode: 0o700 })
      server = serve({ worktree: id.topLevel, port, log: path.join(run, 'dev-server.log'), tmpdir: serverTmp })
      await server.ready(deadline)
    }
    const started = await startBrowser({ playwright, name: engine, profile, proxy: proxyFromEnv(), deadline, own: (p) => (launch = p) })
    if (settled) return 130
    context = started.context
    const { page } = started
    const shots = []
    const shot = async (name, { fullPage = false } = {}) => {
      if (!/^[\w.-]+$/.test(name)) fail('BROWSER_SHOT_NAME', `screenshot name ${JSON.stringify(name)} must match [A-Za-z0-9_.-]+`)
      const p = path.join(run, `${name}.png`)
      await page.screenshot({ path: p, fullPage })
      shots.push(p)
      return p
    }
    process.env.PROVE_UI_BROWSER = engine
    label = engine

    const crashed = new Promise((_, reject) => {
      context.once('close', () => {
        if (!settled) reject(new HarnessError('BROWSER_CRASHED', `${engine} closed while the script was running`, [engine === 'chromium' ? 'a --single-process browser can crash under load; re-run once before treating it as a finding' : 're-run once before treating it as a finding']))
      })
    })
    const body = Promise.resolve()
      .then(() => mod.default({ page, context, shot, baseUrl: `http://127.0.0.1:${port}` }))
      .catch((e) => {
        if (e instanceof HarnessError) throw e
        throw new HarnessError('BROWSER_SCRIPT_FAILED', `${path.basename(scriptPath)} threw: ${e?.message ?? e}`, [`run directory: ${run}`])
      })
    try {
      await Promise.race([body, expired, crashed])
    } finally {
      clearTimeout(timer)
      settled = true
      for (const p of [body, expired, crashed]) p.catch(() => {})
    }
    process.stdout.write(`browser: ${path.relative(id.topLevel, run)}\n${shots.map((s) => `shot: ${path.relative(id.topLevel, s)}\n`).join('')}`)
    return 0
  } finally {
    await cleanup()
  }
}

const cmd = process.argv[2]
if (cmd !== 'run') {
  report(new HarnessError('USAGE', cmd ? `unknown command ${cmd}\n${USAGE}` : USAGE))
} else {
  /** The event loop drained while runCmd was pending: the check awaits something no handle can settle, and Node would exit 0. */
  const stalled = () => {
    if (runDir) fs.rmSync(runDir, { recursive: true, force: true })
    report(new HarnessError('BROWSER_SCRIPT_STALLED', 'the check never finished: it awaits a promise that nothing can settle (no timer, socket or process is left)', ['make every await in the check settle, then rerun both phases']))
  }
  process.once('beforeExit', stalled)
  runCmd(process.argv.slice(2))
    .then(
      (code) => {
        process.exitCode = code
      },
      report
    )
    .finally(() => {
      process.off('beforeExit', stalled)
      process.stdout.write('', () => process.stderr.write('', () => process.exit()))
    })
}
