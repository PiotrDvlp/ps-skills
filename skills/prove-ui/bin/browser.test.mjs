import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeRepo } from '../lib/test-repo.mjs'

const CLI = fileURLToPath(new URL('./browser.mjs', import.meta.url))
const REAL_RUNTIME = path.join(os.homedir(), '.dev-browser', 'node_modules', 'playwright', 'index.mjs')

/** Per-engine behaviour comes from fake.json next to this file: launch ('reject' | 'hang'), timeoutMs, launchDelayMs, executable (a path, or 'throw' for Playwright's unsupported-platform error), pages ('none'), newPage, evaluate and close ('hang'). Like real Playwright, a hanging launch rejects with a TimeoutError after options.timeout ms (timeoutMs overrides that clock). */
const FAKE_PLAYWRIGHT = `import fs from 'node:fs'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
const at = (name) => new URL('./' + name, import.meta.url)
const append = (name, entry) => fs.appendFileSync(at(name), JSON.stringify(entry) + '\\n')
const config = (name) => (fs.existsSync(at('fake.json')) ? JSON.parse(fs.readFileSync(at('fake.json'), 'utf8'))[name] : undefined) ?? {}
const never = () => new Promise(() => {})
const engine = (name) => ({
  executablePath: () => {
    if (config(name).executable === 'throw') throw new Error('Browser is not supported on current platform')
    return config(name).executable ?? fileURLToPath(import.meta.url)
  },
  launchPersistentContext: async (profile, options) => {
    const c = config(name)
    append('launches.jsonl', { name, args: options.args ?? [] })
    fs.writeFileSync(at('launched'), name)
    if (c.launch === 'reject') throw new Error('fake ' + name + ' launch failed')
    if (c.launch === 'hang') {
      const ms = c.timeoutMs ?? options.timeout
      await new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('Timeout ' + ms + 'ms exceeded.'), { name: 'TimeoutError' })), ms))
    }
    if (c.launchDelayMs) await new Promise((r) => setTimeout(r, c.launchDelayMs))
    const context = new EventEmitter()
    const page = {
      evaluate: async (fn) => (c.evaluate === 'hang' ? never() : fn()),
      screenshot: async (options) => {
        append('screenshots.jsonl', options)
        fs.writeFileSync(options.path, Buffer.from([0]))
      }
    }
    context.pages = () => (c.pages === 'none' ? [] : [page])
    context.newPage = async () => (c.newPage === 'hang' ? never() : page)
    context.close = async () => {
      append('closes.jsonl', { name })
      if (c.close === 'hang') return never()
      context.emit('close')
    }
    return context
  }
})
export const chromium = engine('chromium')
export const firefox = engine('firefox')
export const webkit = engine('webkit')
`

const fakeDir = (home) => path.join(home, '.dev-browser', 'node_modules', 'playwright')

const tempHome = (withRuntime = true, fake = undefined) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'prove ui home-'))
  if (withRuntime) {
    fs.mkdirSync(fakeDir(home), { recursive: true })
    fs.writeFileSync(path.join(fakeDir(home), 'index.mjs'), FAKE_PLAYWRIGHT)
    if (fake) fs.writeFileSync(path.join(fakeDir(home), 'fake.json'), JSON.stringify(fake))
  }
  return home
}

const jsonl = (home, name) => {
  const p = path.join(fakeDir(home), name)
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []
}

const recorded = (home) => jsonl(home, 'screenshots.jsonl')

const cli = (args, { cwd, home, env = {}, onChild }) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, HOME: home, ...env } })
    onChild?.(child)
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.on('close', (status) => resolve({ status, stdout, stderr }))
  })

const repoWithScript = (body) => {
  const r = makeRepo()
  fs.writeFileSync(path.join(r.root, 'check.mjs'), body)
  return r
}

test('no command: USAGE, exit 2', async () => {
  const r = await cli([], { cwd: os.tmpdir(), home: tempHome() })
  assert.equal(r.status, 2)
  assert.match(r.stderr, /code: USAGE/)
})

test('run from a subfolder: CWD_NOT_WORKTREE_ROOT', async () => {
  const r = repoWithScript('export default async () => {}\n')
  const out = await cli(['run', '../check.mjs'], { cwd: path.join(r.root, '.claude'), home: tempHome() })
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: CWD_NOT_WORKTREE_ROOT/)
})

test('no Playwright runtime under HOME: BROWSER_RUNTIME_MISSING', async () => {
  const r = repoWithScript('export default async () => {}\n')
  const out = await cli(['run', 'check.mjs'], { cwd: r.root, home: tempHome(false) })
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: BROWSER_RUNTIME_MISSING/)
})

test('missing script: BROWSER_SCRIPT_MISSING', async () => {
  const r = makeRepo()
  const out = await cli(['run', 'nope.mjs'], { cwd: r.root, home: tempHome() })
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: BROWSER_SCRIPT_MISSING/)
})

test('script without a default export: BROWSER_SCRIPT_INVALID', async () => {
  const r = repoWithScript('export const x = 1\n')
  const out = await cli(['run', 'check.mjs'], { cwd: r.root, home: tempHome() })
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: BROWSER_SCRIPT_INVALID/)
})

test('script that throws: BROWSER_SCRIPT_FAILED', async () => {
  const r = repoWithScript("export default async () => { throw new Error('boom') }\n")
  const out = await cli(['run', 'check.mjs'], { cwd: r.root, home: tempHome() })
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: BROWSER_SCRIPT_FAILED/)
  assert.match(out.stderr, /check\.mjs threw: boom/)
})

test('script slower than --timeout: BROWSER_TIMEOUT', async () => {
  const r = repoWithScript('export default () => new Promise((resolve) => setTimeout(resolve, 5000))\n')
  const out = await cli(['run', 'check.mjs', '--timeout', '1'], { cwd: r.root, home: tempHome() })
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: BROWSER_TIMEOUT/)
})

test('--serve while the branch port is taken: BROWSER_PORT_BUSY', async (t) => {
  const r = repoWithScript('export default async () => {}\n')
  const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: r.root, encoding: 'utf8' }).trim()
  const port = 4100 + (parseInt(createHash('sha256').update(branch).digest('hex').slice(0, 4), 16) % 800)
  const server = net.createServer()
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve))
  t.after(() => server.close())
  const out = await cli(['run', 'check.mjs', '--serve'], { cwd: r.root, home: tempHome() })
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: BROWSER_PORT_BUSY/)
  assert.match(out.stderr, new RegExp(`port ${port} `))
})

test('shot saves the viewport by default and the page with fullPage: true', async () => {
  const r = repoWithScript("export default async ({ shot }) => { await shot('view'); await shot('full', { fullPage: true }) }\n")
  const home = tempHome()
  const out = await cli(['run', 'check.mjs'], { cwd: r.root, home })
  assert.equal(out.status, 0, out.stderr)
  assert.match(out.stdout, /^shot: \.distro\/browser\/run-[^/]+\/view\.png$/m)
  assert.match(out.stdout, /^shot: \.distro\/browser\/run-[^/]+\/full\.png$/m)
  assert.deepEqual(recorded(home).map((o) => [path.basename(o.path), o.fullPage]), [['view.png', false], ['full.png', true]])
})

test('real Chromium: viewport 800 x 600, full page 800 x 3016', { skip: !fs.existsSync(REAL_RUNTIME) && `no Playwright runtime at ${REAL_RUNTIME}` }, async () => {
  const r = repoWithScript(`export default async ({ page, shot }) => {
  await page.setViewportSize({ width: 800, height: 600 })
  await page.setContent('<div style="height:3000px;background:linear-gradient(red,blue)"></div>')
  await shot('view')
  await shot('full', { fullPage: true })
}
`)
  const out = await cli(['run', 'check.mjs', '--timeout', '60'], { cwd: r.root, home: os.homedir() })
  assert.equal(out.status, 0, out.stderr)
  const size = (name) => {
    const rel = out.stdout.match(new RegExp(`^shot: (.+/${name}\\.png)$`, 'm'))[1]
    const png = fs.readFileSync(path.join(r.root, rel))
    return [png.readUInt32BE(16), png.readUInt32BE(20)]
  }
  assert.deepEqual(size('view'), [800, 600])
  assert.deepEqual(size('full'), [800, 3016])
})

const branchPort = (root) => {
  const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
  return 4100 + (parseInt(createHash('sha256').update(branch).digest('hex').slice(0, 4), 16) % 800)
}

const withDevScript = (r, dev) => {
  fs.writeFileSync(path.join(r.root, 'package.json'), JSON.stringify({ name: 'demo', private: true, scripts: { dev } }))
  return r
}

const LISTEN_ON_PORT = `import net from 'node:net'
const port = Number(process.argv[process.argv.indexOf('--port') + 1])
net.createServer((s) => s.end()).listen(port, '127.0.0.1')
`

const START_500 = { PROVE_UI_START_TIMEOUT_MS: '500' }

test('browser export: a check without the export launches chromium with --single-process', async () => {
  const r = repoWithScript('export default async () => {}\n')
  const home = tempHome()
  const out = await cli(['run', 'check.mjs'], { cwd: r.root, home })
  assert.equal(out.status, 0, out.stderr)
  const launches = jsonl(home, 'launches.jsonl')
  assert.deepEqual(launches.map((l) => l.name), ['chromium'])
  assert.ok(launches[0].args.includes('--single-process'))
})

test('browser export: webkit launches webkit without --single-process', async () => {
  const r = repoWithScript("export const browser = 'webkit'\nexport default async () => {}\n")
  const home = tempHome()
  const out = await cli(['run', 'check.mjs'], { cwd: r.root, home })
  assert.equal(out.status, 0, out.stderr)
  const launches = jsonl(home, 'launches.jsonl')
  assert.deepEqual(launches.map((l) => l.name), ['webkit'])
  assert.ok(!launches[0].args.includes('--single-process'))
})

test('browser export: firefox launches firefox without --single-process', async () => {
  const r = repoWithScript("export const browser = 'firefox'\nexport default async () => {}\n")
  const home = tempHome()
  const out = await cli(['run', 'check.mjs'], { cwd: r.root, home })
  assert.equal(out.status, 0, out.stderr)
  const launches = jsonl(home, 'launches.jsonl')
  assert.deepEqual(launches.map((l) => l.name), ['firefox'])
  assert.ok(!launches[0].args.includes('--single-process'))
})

test('browser export: the check sees PROVE_UI_BROWSER=webkit', async () => {
  const r = makeRepo()
  const seen = path.join(r.root, 'seen.txt')
  fs.writeFileSync(path.join(r.root, 'check.mjs'), `import fs from 'node:fs'
export const browser = 'webkit'
export default async () => fs.writeFileSync(${JSON.stringify(seen)}, String(process.env.PROVE_UI_BROWSER))
`)
  const out = await cli(['run', 'check.mjs'], { cwd: r.root, home: tempHome() })
  assert.equal(out.status, 0, out.stderr)
  assert.equal(fs.readFileSync(seen, 'utf8'), 'webkit')
})

test('browser export: a check without the export sees PROVE_UI_BROWSER=chromium', async () => {
  const r = makeRepo()
  const seen = path.join(r.root, 'seen.txt')
  fs.writeFileSync(path.join(r.root, 'check.mjs'), `import fs from 'node:fs'
export default async () => fs.writeFileSync(${JSON.stringify(seen)}, String(process.env.PROVE_UI_BROWSER))
`)
  const out = await cli(['run', 'check.mjs'], { cwd: r.root, home: tempHome() })
  assert.equal(out.status, 0, out.stderr)
  assert.equal(fs.readFileSync(seen, 'utf8'), 'chromium')
})

test('F002: a check that assigns PROVE_UI_BROWSER cannot change the recorded browser', async () => {
  const r = repoWithScript(`import { createProof } from ${JSON.stringify(new URL('../lib/proof.mjs', import.meta.url).href)}
export default async ({ shot }) => {
  process.env.PROVE_UI_BROWSER = 'webkit'
  const p = createProof({ id: 'check', feature: 'f', route: '/', interaction: 'i', baseUrl: '', file: import.meta.url, shot })
  await p.precondition('ready', true)
  await p.observe('v', 'old', { baseline: 'old', candidate: 'new' })
  await p.finish()
}
`)
  const out = await cli(['run', 'check.mjs'], { cwd: r.root, home: tempHome(), env: { PROVE_UI_PHASE: 'baseline' } })
  assert.equal(out.status, 0, out.stderr)
  const manifest = JSON.parse(fs.readFileSync(path.join(r.root, '.distro', 'browser', 'prove-ui', 'check', 'baseline.json'), 'utf8'))
  assert.equal(manifest.browser, 'chromium')
})

test('R1: a check that assigns the browser label at top level and in default() still records the harness engine', async () => {
  const r = repoWithScript(`import { createProof } from ${JSON.stringify(new URL('../lib/proof.mjs', import.meta.url).href)}
const label = Symbol.for('prove-ui.browser')
try { globalThis[label] = 'webkit' } catch {}
export default async ({ shot }) => {
  try { globalThis[label] = 'webkit' } catch {}
  const p = createProof({ id: 'check', feature: 'f', route: '/', interaction: 'i', baseUrl: '', file: import.meta.url, shot })
  await p.precondition('ready', true)
  await p.observe('v', 'old', { baseline: 'old', candidate: 'new' })
  await p.finish()
}
`)
  const out = await cli(['run', 'check.mjs'], { cwd: r.root, home: tempHome(), env: { PROVE_UI_PHASE: 'baseline' } })
  assert.equal(out.status, 0, out.stderr)
  const manifest = JSON.parse(fs.readFileSync(path.join(r.root, '.distro', 'browser', 'prove-ui', 'check', 'baseline.json'), 'utf8'))
  assert.equal(manifest.browser, 'chromium')
})

test('R2: a signal while the check top-level code awaits exits 130 and leaves no run dir', async () => {
  for (const signal of ['SIGTERM', 'SIGINT']) {
    const r = makeRepo()
    const loading = path.join(r.root, 'loading')
    fs.writeFileSync(path.join(r.root, 'check.mjs'), `import fs from 'node:fs'
fs.writeFileSync(${JSON.stringify(loading)}, '')
await new Promise(() => setInterval(() => {}, 1000))
export default async () => {}
`)
    const out = await cli(['run', 'check.mjs'], {
      cwd: r.root,
      home: tempHome(),
      onChild: (child) => {
        const poll = setInterval(() => {
          if (!fs.existsSync(loading)) return
          clearInterval(poll)
          child.kill(signal)
        }, 10)
        child.once('close', () => clearInterval(poll))
      }
    })
    assert.equal(out.status, 130, `${signal}: ${out.stderr}`)
    const runs = path.join(r.root, '.distro', 'browser')
    assert.deepEqual(fs.existsSync(runs) ? fs.readdirSync(runs) : [], [], `${signal} left a run dir`)
  }
})

const runDirs = (r) => {
  const runs = path.join(r.root, '.distro', 'browser')
  return fs.existsSync(runs) ? fs.readdirSync(runs) : []
}

for (const [name, body, location] of [
  ['a syntax error', 'export default async () => { const = 1 }\n', null],
  ['a missing import', "import './nope.mjs'\nexport default async () => {}\n", null],
  ['a top-level throw', "const x = 1\nif (x) throw new Error('top boom')\nexport default async () => {}\n", /could not be loaded: top boom \(at [^)]*\/check\.mjs:2:\d+\)$/m],
  ['a rejected top-level await', "import fs from 'node:fs'\nawait fs.promises.readFile('/prove-ui-no-such-file')\nexport default async () => {}\n", /could not be loaded: ENOENT(?:(?! \(at )[^\n])*(?: \(at \/[^)]*\/check\.mjs:2:\d+\))?$/m]
]) {
  test(`F014: a check with ${name} is BROWSER_SCRIPT_FAILED and leaves no run dir`, async () => {
    const r = repoWithScript(body)
    const home = tempHome()
    const out = await cli(['run', 'check.mjs'], { cwd: r.root, home })
    assert.equal(out.status, 1, out.stderr)
    assert.match(out.stderr, /code: BROWSER_SCRIPT_FAILED/)
    assert.match(out.stderr, /^error: check\.mjs could not be loaded: \S/m)
    if (location) assert.match(out.stderr, location)
    else assert.doesNotMatch(out.stderr, /could not be loaded: .*\(at /)
    if (name === 'a syntax error') assert.match(out.stderr, /node --check "[^"]*\/check\.mjs" shows the line/)
    assert.deepEqual(runDirs(r), [])
    assert.deepEqual(jsonl(home, 'launches.jsonl'), [])
  })
}

test('F014: an executablePath that throws (unsupported platform) is BROWSER_RUNTIME_MISSING and leaves no run dir', async () => {
  const r = repoWithScript("export const browser = 'webkit'\nexport default async () => {}\n")
  const home = tempHome(true, { webkit: { executable: 'throw' } })
  const out = await cli(['run', 'check.mjs'], { cwd: r.root, home })
  assert.equal(out.status, 1, out.stderr)
  assert.match(out.stderr, /code: BROWSER_RUNTIME_MISSING/)
  assert.match(out.stderr, /Browser is not supported on current platform/)
  assert.match(out.stderr, /help\[1\]: .*update the Playwright runtime.*not verified in webkit/)
  assert.deepEqual(runDirs(r), [])
  assert.deepEqual(jsonl(home, 'launches.jsonl'), [])
})

test('F015: a top-level await longer than --timeout is BROWSER_TIMEOUT within the timeout and leaves no run dir', async () => {
  const r = repoWithScript('await new Promise((resolve) => setTimeout(resolve, 8000))\nexport default async () => {}\n')
  const home = tempHome()
  const started = Date.now()
  const out = await cli(['run', 'check.mjs', '--timeout', '1'], { cwd: r.root, home })
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`)
  assert.equal(out.status, 1, out.stderr)
  assert.match(out.stderr, /code: BROWSER_TIMEOUT/)
  assert.match(out.stderr, /^error: check\.mjs top-level code did not finish within 1 s/m)
  assert.deepEqual(runDirs(r), [])
  assert.deepEqual(jsonl(home, 'launches.jsonl'), [])
})

test('F015: a top-level await that never settles exits non-zero with BROWSER_SCRIPT_STALLED and leaves no run dir', async () => {
  const r = repoWithScript('await new Promise(() => {})\nexport default async () => {}\n')
  const out = await cli(['run', 'check.mjs'], { cwd: r.root, home: tempHome() })
  assert.equal(out.status, 1, `status ${out.status}, stderr: ${JSON.stringify(out.stderr)}`)
  assert.match(out.stderr, /code: BROWSER_SCRIPT_STALLED/)
  assert.deepEqual(runDirs(r), [])
})

test('F015: a slow Playwright runtime load is BROWSER_TIMEOUT that does not blame the check top-level code', async () => {
  const r = repoWithScript('export default async () => {}\n')
  const home = tempHome()
  const index = path.join(fakeDir(home), 'index.mjs')
  fs.writeFileSync(index, `await new Promise((resolve) => setTimeout(resolve, 8000))\n${fs.readFileSync(index, 'utf8')}`)
  const out = await cli(['run', 'check.mjs', '--timeout', '1'], { cwd: r.root, home })
  assert.equal(out.status, 1, out.stderr)
  assert.match(out.stderr, /code: BROWSER_TIMEOUT/)
  assert.match(out.stderr, /^error: the Playwright runtime did not load within 1 s/m)
  assert.doesNotMatch(out.stderr, /top-level code|move the wait/)
  assert.deepEqual(runDirs(r), [])
})

test('F015: a default() that awaits a promise nothing settles is BROWSER_TIMEOUT with normal teardown, not BROWSER_SCRIPT_STALLED', async () => {
  const r = repoWithScript('export default () => new Promise(() => {})\n')
  const home = tempHome()
  const out = await cli(['run', 'check.mjs', '--timeout', '2'], { cwd: r.root, home })
  assert.equal(out.status, 1, out.stderr)
  assert.match(out.stderr, /code: BROWSER_TIMEOUT/)
  assert.match(out.stderr, /^error: the script did not finish within 2 s/m)
  assert.equal(jsonl(home, 'closes.jsonl').length, 1, 'teardown did not close the context')
  const runs = path.join(r.root, '.distro', 'browser')
  assert.deepEqual(runDirs(r).filter((d) => fs.existsSync(path.join(runs, d, 'tmp')) || fs.existsSync(path.join(runs, d, 'profile'))), [], 'teardown left tmp or profile')
})

test('F004: top-level temp files of a check stay in the run tmp and are removed, on success, BROWSER_INVALID and BROWSER_RUNTIME_MISSING', async () => {
  const cases = [['', null, undefined], ["export const browser = 'safari'\n", 'BROWSER_INVALID', undefined], ["export const browser = 'webkit'\n", 'BROWSER_RUNTIME_MISSING', { webkit: { executable: '/nonexistent/webkit' } }]]
  for (const [exportLine, code, fake] of cases) {
    const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'prove ui outer-'))
    const r = repoWithScript(`import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
fs.writeFileSync(path.join(os.tmpdir(), 'top-level.txt'), 'x')
${exportLine}export default async () => {}
`)
    const out = await cli(['run', 'check.mjs'], { cwd: r.root, home: tempHome(true, fake), env: { TMPDIR: outer } })
    assert.equal(out.status, code ? 1 : 0, out.stderr)
    if (code) assert.match(out.stderr, new RegExp(`code: ${code}`))
    assert.deepEqual(fs.readdirSync(outer), [], 'the check wrote into the caller TMPDIR')
    const runs = path.join(r.root, '.distro', 'browser')
    const leftovers = fs.existsSync(runs) ? fs.readdirSync(runs).filter((d) => fs.existsSync(path.join(runs, d, 'tmp'))) : []
    assert.deepEqual(leftovers, [], 'a run tmp folder survived')
  }
})

test("browser export: 'safari' is BROWSER_INVALID before the dev server starts", async () => {
  const r = withDevScript(repoWithScript("export const browser = 'safari'\nexport default async () => {}\n"), 'touch served')
  const out = await cli(['run', 'check.mjs', '--serve'], { cwd: r.root, home: tempHome() })
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: BROWSER_INVALID/)
  assert.ok(!fs.existsSync(path.join(r.root, 'served')), 'the dev server ran')
})

test('browser export: null is BROWSER_INVALID, not chromium', async () => {
  const r = repoWithScript('export const browser = null\nexport default async () => {}\n')
  const home = tempHome()
  const out = await cli(['run', 'check.mjs'], { cwd: r.root, home })
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: BROWSER_INVALID/)
  assert.deepEqual(jsonl(home, 'launches.jsonl'), [])
})

test('browser export: BROWSER_CRASHED names webkit without the single-process hint', async () => {
  const r = repoWithScript("export const browser = 'webkit'\nexport default async ({ context }) => { context.emit('close'); await new Promise((r) => setTimeout(r, 2000)) }\n")
  const out = await cli(['run', 'check.mjs'], { cwd: r.root, home: tempHome() })
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: BROWSER_CRASHED/)
  assert.match(out.stderr, /^error: .*webkit/im)
  assert.doesNotMatch(out.stderr, /help\[\d+\]:.*--single-process/)
})

test('browser start: a missing webkit executable is BROWSER_RUNTIME_MISSING', async () => {
  const r = repoWithScript("export const browser = 'webkit'\nexport default async () => {}\n")
  const home = tempHome(true, { webkit: { executable: path.join(os.tmpdir(), 'no-such-webkit', 'pw_run.sh') } })
  const out = await cli(['run', 'check.mjs'], { cwd: r.root, home })
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: BROWSER_RUNTIME_MISSING/)
  assert.match(out.stderr, /cli\.js install webkit/)
  assert.deepEqual(jsonl(home, 'launches.jsonl'), [])
})

test('browser start: a missing chromium executablePath does not block a chromium check', async () => {
  const r = repoWithScript('export default async () => {}\n')
  const home = tempHome(true, { chromium: { executable: path.join(os.tmpdir(), 'no-such-chromium', 'chrome') } })
  const out = await cli(['run', 'check.mjs'], { cwd: r.root, home })
  assert.equal(out.status, 0, out.stderr)
  assert.equal(jsonl(home, 'launches.jsonl').length, 1)
  assert.equal(jsonl(home, 'launches.jsonl')[0].name, 'chromium')
})

test('browser start: a launch that rejects is BROWSER_START_FAILED with the sandbox hint', async () => {
  const r = repoWithScript("export const browser = 'webkit'\nexport default async () => {}\n")
  const out = await cli(['run', 'check.mjs'], { cwd: r.root, home: tempHome(true, { webkit: { launch: 'reject' } }) })
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: BROWSER_START_FAILED/)
  assert.match(out.stderr, /help\[\d+\]: .*rerun this command with the sandbox off/)
})

test('browser start: a newPage that never resolves is BROWSER_START_FAILED', async () => {
  const r = repoWithScript('export default async () => {}\n')
  const out = await cli(['run', 'check.mjs'], { cwd: r.root, home: tempHome(true, { chromium: { pages: 'none', newPage: 'hang' } }), env: START_500 })
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: BROWSER_START_FAILED/)
})

test('browser start: an existing page whose evaluate never resolves is BROWSER_START_FAILED', async () => {
  const r = repoWithScript('export default async () => {}\n')
  const out = await cli(['run', 'check.mjs'], { cwd: r.root, home: tempHome(true, { chromium: { evaluate: 'hang' } }), env: START_500 })
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: BROWSER_START_FAILED/)
})

test('browser start: a launch that resolves after the budget is closed by teardown', async () => {
  const r = repoWithScript('export default async () => {}\n')
  const home = tempHome(true, { chromium: { launchDelayMs: 700 } })
  const out = await cli(['run', 'check.mjs'], { cwd: r.root, home, env: START_500 })
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: BROWSER_START_FAILED/)
  assert.deepEqual(jsonl(home, 'closes.jsonl'), [{ name: 'chromium' }])
})

test('browser start: an invalid PROVE_UI_START_TIMEOUT_MS falls back to the default', async () => {
  const r = repoWithScript("export const browser = 'webkit'\nexport default async () => {}\n")
  const home = tempHome(true, { webkit: { launchDelayMs: 300 } })
  const out = await cli(['run', 'check.mjs'], { cwd: r.root, home, env: { PROVE_UI_START_TIMEOUT_MS: 'abc' } })
  assert.equal(out.status, 0, out.stderr)
})

test('browser start: a launch that never settles still lets the CLI exit', async () => {
  const r = repoWithScript('export default async () => {}\n')
  const started = Date.now()
  const out = await cli(['run', 'check.mjs'], { cwd: r.root, home: tempHome(true, { chromium: { launch: 'hang' } }), env: START_500 })
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`)
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: BROWSER_START_FAILED/)
})

test('browser start: a close that hangs still lets the CLI exit and stops the dev server', async () => {
  const r = withDevScript(repoWithScript("export const browser = 'webkit'\nexport default async () => {}\n"), 'node server.mjs')
  fs.writeFileSync(path.join(r.root, 'server.mjs'), LISTEN_ON_PORT)
  const port = branchPort(r.root)
  const home = tempHome(true, { webkit: { evaluate: 'hang', close: 'hang' } })
  const started = Date.now()
  const out = await cli(['run', 'check.mjs', '--serve'], { cwd: r.root, home, env: START_500 })
  assert.ok(Date.now() - started < 10000, `took ${Date.now() - started} ms`)
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: BROWSER_START_FAILED/)
  assert.deepEqual(jsonl(home, 'closes.jsonl'), [{ name: 'webkit' }])
  assert.equal(await new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1')
    s.once('connect', () => (s.destroy(), resolve(true)))
    s.once('error', () => resolve(false))
  }), false, `port ${port} still accepts connections`)
})

const portLockDir = (port) => path.join('/tmp', `claude-${process.getuid()}`, 'prove-ui-ports', String(port))

/** Like the Nuxt CLI: after delayMs binds --port on host, or any free port when --port is taken; each connection receives the server's cwd. */
const NUXT_LIKE = (delayMs, host = '127.0.0.1') => `import fs from 'node:fs'
import net from 'node:net'
const port = Number(process.argv[process.argv.indexOf('--port') + 1])
fs.writeFileSync('.distro/server-started', '')
await new Promise((r) => setTimeout(r, ${delayMs}))
const listen = (p) => new Promise((resolve, reject) => {
  const s = net.createServer((c) => c.on('error', () => {}).end(process.cwd()))
  s.once('error', reject).listen(p, '${host}', resolve)
})
await listen(port).catch(() => listen(0))
`

/** Listens on --port, closes it again (as a port probe does), marks .distro/server-closed and stays alive without a socket. */
const LISTEN_THEN_CLOSE = `import fs from 'node:fs'
import net from 'node:net'
const port = Number(process.argv[process.argv.indexOf('--port') + 1])
const s = net.createServer()
await new Promise((resolve, reject) => s.once('error', reject).listen(port, '127.0.0.1', resolve))
await new Promise((resolve) => s.close(resolve))
fs.writeFileSync('.distro/server-closed', '')
setInterval(() => {}, 1000)
`

/** A child process listens on --port and exits without close(), as a crash does; the parent stays alive and marks .distro/server-crashed. */
const CHILD_LISTENS_THEN_DIES = `import { spawn } from 'node:child_process'
import fs from 'node:fs'
const port = Number(process.argv[process.argv.indexOf('--port') + 1])
const child = spawn(process.execPath, ['-e', 'require("node:net").createServer().listen(' + port + ', "127.0.0.1", () => process.exit(0))'], { stdio: 'inherit' })
child.on('exit', () => fs.writeFileSync('.distro/server-crashed', ''))
setInterval(() => {}, 1000)
`

/** Binds --port with no host (bound at once), then blocks its event loop for 1500 ms before 'listening' can fire. */
const BUSY_AFTER_BIND = `import net from 'node:net'
const port = Number(process.argv[process.argv.indexOf('--port') + 1])
net.createServer((c) => c.on('error', () => {}).end(process.cwd())).listen(port)
const end = Date.now() + 1500
while (Date.now() < end) {}
`

const WHOSE_SERVER = (holdMs) => `import net from 'node:net'
export default async ({ baseUrl }) => {
  const who = await new Promise((resolve, reject) => {
    let data = ''
    net.connect(Number(new URL(baseUrl).port), '127.0.0.1').on('data', (d) => (data += d)).on('end', () => resolve(data)).on('error', reject)
  })
  if (who !== process.cwd()) throw new Error('drove the server of ' + who)
  await new Promise((r) => setTimeout(r, ${holdMs}))
}
`

/** Off the default branch, so a concurrent suite's dev servers on that branch's port cannot answer these runs. */
const F012_BRANCH = `f012-${process.pid}`

const servingRepo = (delayMs, holdMs = 0, server = NUXT_LIKE(delayMs)) => {
  const r = withDevScript(repoWithScript(WHOSE_SERVER(holdMs)), 'node server.mjs')
  fs.writeFileSync(path.join(r.root, 'server.mjs'), server)
  execFileSync('git', ['checkout', '-q', '-b', F012_BRANCH], { cwd: r.root })
  return r
}

const serveRun = (r, opts = {}) => cli(['run', 'check.mjs', '--serve', '--timeout', '30'], { cwd: r.root, home: tempHome(), ...opts })

const waitForFile = async (file, what, ms = 10000) => {
  const end = Date.now() + ms
  while (!fs.existsSync(file)) {
    if (Date.now() > end) assert.fail(`${what} did not appear within ${ms} ms: ${file}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}

/** A server that answers 'foreign'; its listen error is kept for the test to report instead of crashing the file. */
const foreignServer = (t) => {
  const server = net.createServer((c) => c.on('error', () => {}).end('foreign'))
  let error = null
  server.on('error', (e) => (error = e))
  t.after(() => server.close())
  return { server, assertListened: (port) => error && assert.fail(`the test's foreign server could not listen on port ${port}: ${error.message}`) }
}

/** Binds the dev server's port from the test once `marker` exists in the repo. */
const takePortAfter = (r, marker, foreign, port) => (child) => {
  const poll = setInterval(() => {
    if (!fs.existsSync(path.join(r.root, '.distro', marker))) return
    clearInterval(poll)
    foreign.server.listen(port, '127.0.0.1')
  }, 10)
  child.once('close', () => clearInterval(poll))
}

test("F012: two overlapping --serve runs on one port: neither check drives the other run's server", async () => {
  const a = servingRepo(3000, 3000)
  const b = servingRepo(1000, 3000)
  assert.equal(branchPort(a.root), branchPort(b.root))
  let pidA
  const first = serveRun(a, { onChild: (child) => (pidA = child.pid) })
  await waitForFile(path.join(portLockDir(branchPort(a.root)), String(pidA)), "the first run's port lock")
  const [outA, outB] = await Promise.all([first, serveRun(b)])
  for (const out of [outA, outB]) assert.doesNotMatch(out.stderr, /drove the server of/)
  assert.equal(outA.status, 0, outA.stderr)
  assert.equal(outB.status, 1)
  assert.match(outB.stderr, /code: BROWSER_PORT_BUSY/)
  assert.match(outB.stderr, new RegExp(`another prove-ui run \\(pid \\d+\\) holds port ${branchPort(a.root)}`))
  assert.ok(!fs.existsSync(path.join(b.root, '.distro', 'server-started')), "the second run started its dev server")
})

test('F012: a server another process binds while the dev server starts is refused, and the dev server is stopped', async (t) => {
  const r = servingRepo(1500)
  const port = branchPort(r.root)
  const foreign = foreignServer(t)
  const out = await serveRun(r, { onChild: takePortAfter(r, 'server-started', foreign, port) })
  foreign.assertListened(port)
  assert.doesNotMatch(out.stderr, /drove the server of/)
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: BROWSER_PORT_BUSY/)
  assert.match(out.stderr, new RegExp(`port ${port} answers, but this run's dev server did not bind it`))
  assert.deepEqual(fs.existsSync(portLockDir(port)) ? fs.readdirSync(portLockDir(port)) : [], [], 'the port lock survived the run')
})

test('F012: a dev server that binds 0.0.0.0 on the port is this run\'s server', async () => {
  const out = await serveRun(servingRepo(0, 0, NUXT_LIKE(0, '0.0.0.0')))
  assert.equal(out.status, 0, out.stderr)
})

test('F012: a dev server that binds :: on the port is this run\'s server', async (t) => {
  const ipv6 = await new Promise((resolve) => {
    const s = net.createServer().once('error', () => resolve(false))
    s.listen(0, '::', () => s.close(() => resolve(true)))
  })
  if (!ipv6) return t.skip('this host cannot listen on ::')
  const out = await serveRun(servingRepo(0, 0, NUXT_LIKE(0, '::')))
  assert.equal(out.status, 0, out.stderr)
})

test('F012: a dev server that listened on the port and closed it does not own the port another server then takes', async (t) => {
  const r = servingRepo(0, 0, LISTEN_THEN_CLOSE)
  const port = branchPort(r.root)
  const foreign = foreignServer(t)
  const out = await serveRun(r, { onChild: takePortAfter(r, 'server-closed', foreign, port) })
  foreign.assertListened(port)
  assert.doesNotMatch(out.stderr, /drove the server of/)
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: BROWSER_PORT_BUSY/)
  assert.match(out.stderr, /it closed every socket it listened on/)
})

test('F012: a dev-server process that listened and died without close() does not own the port another server then takes', async (t) => {
  const r = servingRepo(0, 0, CHILD_LISTENS_THEN_DIES)
  const port = branchPort(r.root)
  const foreign = foreignServer(t)
  const out = await serveRun(r, { onChild: takePortAfter(r, 'server-crashed', foreign, port) })
  foreign.assertListened(port)
  assert.doesNotMatch(out.stderr, /drove the server of/)
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: BROWSER_PORT_BUSY/)
})

test('F012: a dev server whose event loop is busy for 1.5 s after it binds the port is still this run\'s server', async () => {
  const out = await serveRun(servingRepo(0, 0, BUSY_AFTER_BIND))
  assert.equal(out.status, 0, out.stderr)
})

test('F012: a single --serve run drives its own server and releases the port lock', async () => {
  const r = servingRepo(0)
  const port = branchPort(r.root)
  const out = await serveRun(r)
  assert.equal(out.status, 0, out.stderr)
  assert.deepEqual(fs.existsSync(portLockDir(port)) ? fs.readdirSync(portLockDir(port)) : [], [], 'the port lock survived the run')
})

test('F012: a port lock left by a dead run is taken over', async (t) => {
  const r = servingRepo(0)
  const port = branchPort(r.root)
  const dead = spawn(process.execPath, ['-e', ''])
  await new Promise((resolve) => dead.once('exit', resolve))
  fs.mkdirSync(portLockDir(port), { recursive: true })
  const stale = path.join(portLockDir(port), String(dead.pid))
  fs.writeFileSync(stale, '')
  t.after(() => fs.rmSync(stale, { force: true }))
  const out = await serveRun(r)
  assert.equal(out.status, 0, out.stderr)
  assert.ok(!fs.existsSync(stale), 'the stale lock is still there')
})

test('F012: a port lock held by a live process is BROWSER_PORT_BUSY and the dev server never starts', async (t) => {
  const r = servingRepo(0)
  const port = branchPort(r.root)
  fs.mkdirSync(portLockDir(port), { recursive: true })
  const held = path.join(portLockDir(port), String(process.pid))
  fs.writeFileSync(held, '')
  t.after(() => fs.rmSync(held, { force: true }))
  const out = await serveRun(r)
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: BROWSER_PORT_BUSY/)
  assert.match(out.stderr, new RegExp(`another prove-ui run \\(pid ${process.pid}\\) holds port ${port}`))
  assert.ok(fs.existsSync(held), "the live run's lock was removed")
  assert.ok(!fs.existsSync(path.join(r.root, '.distro', 'server-started')), 'the dev server started')
})

test('browser start: SIGTERM during launch closes the late context once and skips the check', async () => {
  const r = makeRepo()
  const ran = path.join(r.root, 'ran.txt')
  fs.writeFileSync(path.join(r.root, 'check.mjs'), `import fs from 'node:fs'\nexport default async () => fs.writeFileSync(${JSON.stringify(ran)}, 'ran')\n`)
  const home = tempHome(true, { chromium: { launchDelayMs: 700 } })
  const launched = path.join(fakeDir(home), 'launched')
  const out = await cli(['run', 'check.mjs'], {
    cwd: r.root,
    home,
    onChild: (child) => {
      const poll = setInterval(() => {
        if (!fs.existsSync(launched)) return
        clearInterval(poll)
        child.kill('SIGTERM')
      }, 10)
      child.once('close', () => clearInterval(poll))
    }
  })
  assert.equal(out.status, 130, out.stderr)
  assert.equal(jsonl(home, 'closes.jsonl').length, 1)
  assert.ok(!fs.existsSync(ran), 'the check ran')
})

test('browser start: the run deadline beats the start budget as BROWSER_TIMEOUT', async () => {
  const r = repoWithScript('export default async () => {}\n')
  const out = await cli(['run', 'check.mjs', '--timeout', '1'], { cwd: r.root, home: tempHome(true, { chromium: { launch: 'hang' } }), env: { PROVE_UI_START_TIMEOUT_MS: '2000' } })
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: BROWSER_TIMEOUT/)
  assert.doesNotMatch(out.stderr, /BROWSER_START_FAILED/)
})

test("browser start: a deadline-limited launch that times out on Playwright's own clock is BROWSER_TIMEOUT", async () => {
  const r = repoWithScript("export const browser = 'webkit'\nexport default async () => {}\n")
  const out = await cli(['run', 'check.mjs', '--timeout', '1'], { cwd: r.root, home: tempHome(true, { webkit: { launch: 'hang', timeoutMs: 300 } }), env: { PROVE_UI_START_TIMEOUT_MS: '2000' } })
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: BROWSER_TIMEOUT/)
  assert.match(out.stderr, /help\[\d+\]: .*rerun this command with the sandbox off/)
})

test('browser start: a webkit start that hits the run deadline keeps the sandbox hint', async () => {
  const r = repoWithScript("export const browser = 'webkit'\nexport default async () => {}\n")
  const out = await cli(['run', 'check.mjs', '--timeout', '1'], { cwd: r.root, home: tempHome(true, { webkit: { launch: 'hang' } }), env: { PROVE_UI_START_TIMEOUT_MS: '2000' } })
  assert.equal(out.status, 1)
  assert.match(out.stderr, /code: BROWSER_TIMEOUT/)
  assert.match(out.stderr, /help\[\d+\]: .*rerun this command with the sandbox off/)
})

const ENGINES_SKIP = process.env.PROVE_UI_TEST_ENGINES !== '1' ? 'set PROVE_UI_TEST_ENGINES=1 (sandbox off) to run real WebKit and Firefox' : !fs.existsSync(REAL_RUNTIME) && `no Playwright runtime at ${REAL_RUNTIME}`

const realEngine = async (name) => {
  const r = makeRepo()
  const result = path.join(r.root, 'result.json')
  fs.writeFileSync(path.join(r.root, 'check.mjs'), `import fs from 'node:fs'
export const browser = '${name}'
export default async ({ page, shot }) => {
  await page.setViewportSize({ width: 800, height: 600 })
  await page.setContent('<div id="box" style="width:123px;color:rgb(255, 0, 0)">box</div>')
  const userAgent = await page.evaluate(() => navigator.userAgent)
  const style = await page.$eval('#box', (el) => ({ width: getComputedStyle(el).width, color: getComputedStyle(el).color }))
  fs.writeFileSync(${JSON.stringify(result)}, JSON.stringify({ userAgent, style }))
  await shot('view')
}
`)
  const out = await cli(['run', 'check.mjs', '--timeout', '60'], { cwd: r.root, home: os.homedir() })
  assert.equal(out.status, 0, out.stderr)
  const rel = out.stdout.match(/^shot: (.+\/view\.png)$/m)[1]
  const png = fs.readFileSync(path.join(r.root, rel))
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [800, 600])
  const { userAgent, style } = JSON.parse(fs.readFileSync(result, 'utf8'))
  assert.deepEqual(style, { width: '123px', color: 'rgb(255, 0, 0)' })
  return userAgent
}

test('real WebKit: computed style and an 800 x 600 screenshot', { skip: ENGINES_SKIP }, async () => {
  const userAgent = await realEngine('webkit')
  assert.match(userAgent, /Safari\//)
  assert.doesNotMatch(userAgent, /Chrome\//)
})

test('real Firefox: computed style and an 800 x 600 screenshot', { skip: ENGINES_SKIP }, async () => {
  assert.match(await realEngine('firefox'), /Firefox\//)
})
