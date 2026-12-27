// Regression tests for the optional cc-safety-net engine manager:
// - no dependency and no network at startup; engine switch defaults off; built-in rules still work;
// - download / update from a mocked npm registry with sha1/sha512 integrity verification;
// - tar extraction is restricted to package/ and rejects traversal/symlinks;
// - enabling/disabling the switch toggles engine usage live; enabled+loaded engine denials stack with built-in rules.
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import assert from 'node:assert/strict'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const TEST_HOME = join(HERE, 'test-home-engine')
rmSync(TEST_HOME, { recursive: true, force: true })
mkdirSync(TEST_HOME, { recursive: true })
const WORK_DIR = join(TEST_HOME, 'work')
mkdirSync(WORK_DIR, { recursive: true })
process.env.DSH_HOME = TEST_HOME
process.env.DSH_PROFILE = 'desktop'
process.env.DSH_PROFILE_DIR = join(TEST_HOME, 'profiles', 'desktop')
mkdirSync(process.env.DSH_PROFILE_DIR, { recursive: true })
writeFileSync(join(process.env.DSH_PROFILE_DIR, 'cordis.patch.yml'), '[]\n', 'utf8')

const plugin = (await import(new URL('../src/index.mjs', import.meta.url).href)).default
const DATA = join(TEST_HOME, 'auto-approve')
const allowPath = join(DATA, 'allowlist.json')
const manifestPath = join(DATA, 'engines', 'cc-safety-net', 'manifest.json')
const readAllow = () => JSON.parse(readFileSync(allowPath, 'utf8'))

// ── minimal tar.gz writer for mock package tarballs ──
function tarHeader(name, size) {
  const buf = Buffer.alloc(512)
  buf.write(name, 0, 100, 'utf8')
  buf.write('0000644\0', 100, 8, 'ascii')
  buf.write('0000000\0', 108, 8, 'ascii')
  buf.write('0000000\0', 116, 8, 'ascii')
  buf.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii')
  buf.write('00000000000\0', 136, 12, 'ascii')
  buf.write('        ', 148, 8, 'ascii')
  buf[156] = '0'.charCodeAt(0)
  buf.write('ustar\0', 257, 6, 'ascii')
  buf.write('00', 263, 2, 'ascii')
  let sum = 0
  for (const b of buf) sum += b
  buf.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
  return buf
}
function tarGzFromFiles(files) {
  const chunks = []
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, 'utf8')
    chunks.push(tarHeader(name, data.length), data)
    const pad = (512 - (data.length % 512)) % 512
    if (pad) chunks.push(Buffer.alloc(pad))
  }
  chunks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(chunks))
}
function engineTar(version, apiSource) {
  return tarGzFromFiles({
    'package/package.json': JSON.stringify({ name: 'cc-safety-net', version, type: 'module' }),
    'package/dist/api.js': apiSource,
  })
}

// ── fake npm registry via global fetch ──
const realFetch = globalThis.fetch
let release = null
const fetchLog = []
globalThis.fetch = async (url, options) => {
  const u = String(url)
  fetchLog.push(u)
  if (u === 'https://registry.npmjs.org/cc-safety-net/latest') {
    if (!release) return new Response('not found', { status: 404 })
    return new Response(JSON.stringify(release.meta), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  if (release && u === release.meta.dist.tarball) {
    return new Response(new Uint8Array(release.tar), { status: 200 })
  }
  return new Response('not found', { status: 404 })
}
function setRelease(version, apiSource, tamper) {
  const tar = tamper && tamper.tar ? tamper.tar : engineTar(version, apiSource)
  const shasum = createHash('sha1').update(tar).digest('hex')
  const integrity = 'sha512-' + createHash('sha512').update(tar).digest('base64')
  release = {
    tar,
    meta: {
      name: 'cc-safety-net',
      version,
      dist: {
        tarball: `https://registry.npmjs.org/cc-safety-net/-/cc-safety-net-${version}.tgz`,
        shasum: tamper && tamper.shasum ? tamper.shasum : shasum,
        integrity: tamper && tamper.integrity ? tamper.integrity : integrity,
      },
    },
  }
}

let capturedCleanup = null
const ctx = {
  permissionPresets: { current() { return 'workspace-write' }, catalog() { return { options: [{ value: 'auto-approve' }] } } },
  llm: { stream() { return (async function* () {})() } },
  get(name) {
    if (name === 'tools') return tools
    if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'workbuddy', model: 'deepseek-v4.1-flash' }) }
    return undefined
  },
  timeout(ms) { return new Promise((resolve) => { const t = setTimeout(() => resolve('timeout'), ms); t.unref?.() }) },
  webServer: { register(route) { routes.set(route.path, route); return () => {} } },
  effect(fn) {
    const disposer = fn()
    if (typeof disposer === 'function') capturedCleanup = disposer
    return disposer
  },
  on() { return () => {} },
}
const routes = new Map()
let guardHandler = null
const tools = { guard(fn) { guardHandler = fn; return () => {} } }
plugin.apply(ctx)
assert.equal(typeof guardHandler, 'function')
{
  const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(client, /高级命令解析引擎（可选）/, 'settings must show the optional engine card')
  assert.match(client, /下载引擎/, 'settings must offer engine download')
  assert.match(client, /更新引擎/, 'settings must offer engine update')
  assert.match(client, /卸载引擎/, 'settings must offer engine uninstall')
  assert.match(client, /确认卸载并关闭引擎/, 'uninstall must confirm it closes the engine')
  assert.match(client, /引擎已启用/, 'download on an enabled engine must report already enabled')
  assert.match(client, /引擎已经是最新版/, 'update on latest must report already latest')
  assert.match(client, /引擎已卸载，并已自动关闭引擎开关/, 'uninstall feedback must be shown near engine card')
  assert.match(client, /\/api\/auto-approve\/engine/, 'client must call the engine API')
  assert.match(client, /engineEnabled/, 'settings must bind the engine switch')
}
const guard = (name, args) => guardHandler({ name, arguments: args, agent: { session: { header: { cwd: WORK_DIR } } }, signal: new AbortController().signal })
const isDenied = (v) => typeof v === 'string' && v.length > 0

async function callRoute(route, { method = 'GET', url, body, headers = {} } = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')])
  req.method = method; req.url = url || route.path; req.headers = headers
  const res = { code: 0, raw: '', writeHead(c) { this.code = c }, end(s) { this.raw += s || '' } }
  await route.handler(req, res)
  let json = null
  try { json = JSON.parse(res.raw) } catch { /* not json */ }
  return { code: res.code, json, raw: res.raw }
}
const rulesRoute = routes.get('/api/auto-approve/rules')
const engineRoute = routes.get('/api/auto-approve/engine')
assert.ok(rulesRoute && engineRoute, 'rules and engine routes registered')
const postRules = (body) => callRoute(rulesRoute, { method: 'POST', body })
const getEngine = () => callRoute(engineRoute)
const postEngine = (body) => callRoute(engineRoute, { method: 'POST', body })

try {
  // ── 1. default: disabled, not installed, built-in guard works without engine ──
  {
    let st = await getEngine()
    assert.equal(st.code, 200); assert.equal(st.json.ok, true)
    assert.equal(st.json.enabled, false); assert.equal(st.json.installed, false); assert.equal(st.json.loaded, false)
    assert.equal(st.json.version, null)
    let r = await postRules({ op: 'set', kind: 'engineEnabled', value: 'yes' })
    assert.equal(r.code, 400); assert.equal(r.json.ok, false)
    r = await postRules({ op: 'set', kind: 'engineEnabled', value: true })
    assert.equal(r.code, 200); assert.equal(readAllow().engineEnabled, true)
    st = await getEngine()
    assert.equal(st.json.enabled, true); assert.equal(st.json.installed, false); assert.equal(st.json.loaded, false)
    assert.ok(isDenied(guard('pwsh', { command: 'git reset --hard', workdir: WORK_DIR })), 'built-in guard still works with engine enabled but not installed')
    assert.equal(guard('pwsh', { command: 'git status', workdir: WORK_DIR }), undefined, 'safe command passes without engine')
    // back to disabled for install tests
    r = await postRules({ op: 'set', kind: 'engineEnabled', value: false })
    assert.equal(r.code, 200)
  }

  // ── 2. download: fetch metadata + tarball, verify integrity, extract, load, auto-enable ──
  {
    setRelease('1.2.3', 'export function checkCommand(input) { return String(input.command).includes("engine-deny-v1") ? { kind: "deny", reason: "engine fake deny v1", ruleId: "fake.v1" } : { kind: "allow" } }\n')
    const r = await postEngine({ action: 'download' })
    assert.equal(r.code, 200, r.raw)
    assert.equal(r.json.ok, true); assert.equal(r.json.version, '1.2.3'); assert.equal(r.json.changed, true)
    assert.equal(r.json.enabled, true); assert.equal(r.json.installed, true); assert.equal(r.json.loaded, true)
    assert.equal(readAllow().engineEnabled, true)
    assert.ok(existsSync(manifestPath), 'engine manifest written')
    assert.equal(JSON.parse(readFileSync(manifestPath, 'utf8')).version, '1.2.3')
    assert.ok(existsSync(join(DATA, 'engines', 'cc-safety-net', 'versions', '1.2.3', 'package', 'dist', 'api.js')))
    assert.ok(fetchLog.includes('https://registry.npmjs.org/cc-safety-net/latest'))
    assert.ok(fetchLog.includes('https://registry.npmjs.org/cc-safety-net/-/cc-safety-net-1.2.3.tgz'))

    const denied = guard('pwsh', { command: 'echo engine-deny-v1', workdir: WORK_DIR })
    assert.ok(isDenied(denied), 'enabled+loaded engine denial must block')
    assert.match(denied, /cc-safety-net:fake\.v1/)
    assert.match(denied, /engine fake deny v1/)
    assert.ok(isDenied(guard('pwsh', { command: 'git reset --hard', workdir: WORK_DIR })), 'built-in rule still blocks even if engine allows')
    assert.equal(guard('pwsh', { command: 'git status', workdir: WORK_DIR }), undefined, 'both allow safe command')
  }

  // ── 3. switch off disables engine use; download on an installed/disabled engine enables it without re-downloading;
  //       download on an enabled engine reports already-enabled; update with no newer version reports already latest ──
  {
    let r = await postRules({ op: 'set', kind: 'engineEnabled', value: false })
    assert.equal(r.code, 200)
    assert.equal(guard('pwsh', { command: 'echo engine-deny-v1', workdir: WORK_DIR }), undefined, 'disabled engine must not be consulted')
    const fetchCountBefore = fetchLog.length
    r = await postEngine({ action: 'download' })
    assert.equal(r.code, 200)
    assert.equal(r.json.ok, true); assert.equal(r.json.alreadyInstalled, true); assert.equal(r.json.alreadyEnabled, false)
    assert.equal(r.json.enabled, true); assert.equal(r.json.loaded, true); assert.equal(r.json.version, '1.2.3'); assert.equal(r.json.changed, false)
    assert.equal(fetchLog.length, fetchCountBefore, 'installed engine must be enabled without re-downloading')
    const st = await getEngine()
    assert.equal(st.json.enabled, true); assert.equal(st.json.installed, true); assert.equal(st.json.loaded, true)
    assert.ok(isDenied(guard('pwsh', { command: 'echo engine-deny-v1', workdir: WORK_DIR })), 're-enabled engine blocks again')
    r = await postEngine({ action: 'download' })
    assert.equal(r.code, 200); assert.equal(r.json.ok, true)
    assert.equal(r.json.alreadyEnabled, true, 'download on an enabled engine must report already enabled')
    assert.equal(r.json.alreadyInstalled, true); assert.equal(r.json.changed, false)
    r = await postEngine({ action: 'update' })
    assert.equal(r.code, 200); assert.equal(r.json.changed, false); assert.equal(r.json.version, '1.2.3')
    assert.equal(fetchLog.includes('https://registry.npmjs.org/cc-safety-net/-/cc-safety-net-1.2.3.tgz'), true)
  }

  // ── 4. update: fetch newer version, swap atomically, reload module ──
  {
    setRelease('1.3.0', 'export function checkCommand(input) { return String(input.command).includes("engine-deny-v2") ? { kind: "deny", reason: "engine fake deny v2", ruleId: "fake.v2" } : { kind: "allow" } }\n')
    let r = await postEngine({ action: 'update' })
    assert.equal(r.code, 200, r.raw)
    assert.equal(r.json.ok, true); assert.equal(r.json.version, '1.3.0'); assert.equal(r.json.previousVersion, '1.2.3')
    assert.equal(r.json.changed, true); assert.equal(r.json.loaded, true)
    assert.equal(JSON.parse(readFileSync(manifestPath, 'utf8')).version, '1.3.0')
    const denied = guard('pwsh', { command: 'echo engine-deny-v2', workdir: WORK_DIR })
    assert.ok(isDenied(denied)); assert.match(denied, /cc-safety-net:fake\.v2/)
    assert.equal(guard('pwsh', { command: 'echo engine-deny-v1', workdir: WORK_DIR }), undefined, 'old engine behavior replaced after update')

    r = await postEngine({ action: 'update' })
    assert.equal(r.code, 200); assert.equal(r.json.ok, true); assert.equal(r.json.changed, false); assert.equal(r.json.version, '1.3.0')
    assert.equal(guard('pwsh', { command: 'echo engine-deny-v2', workdir: WORK_DIR }).includes('fake.v2'), true)
  }

  // ── 5. bad integrity / unsafe tar fail closed for install and keep previous engine working ──
  {
    setRelease('9.9.9', 'export function checkCommand() { return { kind: "allow" } }\n', { integrity: 'sha512-AAAA' })
    let r = await postEngine({ action: 'update' })
    assert.equal(r.code, 502); assert.equal(r.json.ok, false); assert.match(r.json.error, /integrity|校验/i)
    assert.equal(JSON.parse(readFileSync(manifestPath, 'utf8')).version, '1.3.0', 'manifest unchanged after bad integrity')
    assert.ok(isDenied(guard('pwsh', { command: 'echo engine-deny-v2', workdir: WORK_DIR })), 'existing loaded engine still usable after failed update')

    const badTar = tarGzFromFiles({ 'package/../evil.js': 'export const evil = true\n' })
    setRelease('9.9.8', 'x', { tar: badTar })
    r = await postEngine({ action: 'update' })
    assert.equal(r.code, 502); assert.equal(r.json.ok, false)
    assert.match(r.json.error, /不安全路径|越界|根目录/)
    assert.equal(JSON.parse(readFileSync(manifestPath, 'utf8')).version, '1.3.0')
    assert.equal(guard('pwsh', { command: 'echo engine-deny-v2', workdir: WORK_DIR }).includes('fake.v2'), true)
    // bad action rejected
    r = await postEngine({ action: 'reinstall' })
    assert.equal(r.code, 400)
  }

  // ── 6. uninstall: removes engine files and automatically disables the switch; built-in guard remains ──
  {
    let r = await postEngine({ action: 'uninstall' })
    assert.equal(r.code, 200, r.raw)
    assert.equal(r.json.ok, true); assert.equal(r.json.action, 'uninstall')
    assert.equal(r.json.previousVersion, '1.3.0'); assert.equal(r.json.changed, true)
    assert.equal(r.json.installed, false); assert.equal(r.json.enabled, false); assert.equal(r.json.loaded, false); assert.equal(r.json.version, null)
    assert.equal(readAllow().engineEnabled, false, 'uninstall must persist engineEnabled=false')
    assert.equal(existsSync(manifestPath), false, 'engine manifest removed')
    assert.equal(existsSync(join(DATA, 'engines', 'cc-safety-net')), false, 'engine directory removed')
    assert.equal(guard('pwsh', { command: 'echo engine-deny-v2', workdir: WORK_DIR }), undefined, 'uninstalled engine is not consulted')
    assert.ok(isDenied(guard('pwsh', { command: 'git reset --hard', workdir: WORK_DIR })), 'built-in guard still active after uninstall')
    const st = await getEngine()
    assert.equal(st.json.installed, false); assert.equal(st.json.enabled, false); assert.equal(st.json.loaded, false)
    // uninstalling again is idempotent and leaves the switch off
    r = await postEngine({ action: 'uninstall' })
    assert.equal(r.code, 200); assert.equal(r.json.changed, false); assert.equal(r.json.enabled, false)
  }

  // ── 7. plugin dispose aborts in-flight download/network and leaves no partial engine files ──
  {
    let markStarted
    const started = new Promise((resolve) => { markStarted = resolve })
    const savedFetch = globalThis.fetch
    let observedSignal = null
    globalThis.fetch = (url, options) => new Promise((resolve, reject) => {
      observedSignal = options && options.signal
      markStarted()
      const onAbort = () => reject(observedSignal && observedSignal.reason ? observedSignal.reason : new Error('aborted'))
      if (observedSignal) {
        if (observedSignal.aborted) onAbort()
        else observedSignal.addEventListener('abort', onAbort, { once: true })
      }
    })
    try {
      const pending = postEngine({ action: 'download' })
      await started
      assert.equal(typeof capturedCleanup, 'function', 'plugin cleanup disposer captured')
      capturedCleanup()
      const r = await pending
      assert.equal(r.code, 502, r.raw)
      assert.equal(r.json.ok, false)
      assert.equal(observedSignal && observedSignal.aborted, true, 'dispose must abort the in-flight fetch')
      assert.equal(readAllow().engineEnabled, false)
      assert.equal(existsSync(join(DATA, 'engines', 'cc-safety-net')), false, 'aborted download must not leave engine files')
    } finally {
      globalThis.fetch = savedFetch
    }
  }

  console.log('PASS: engine-manager suite — optional fetch/download/update/uninstall, integrity, tar safety, live switch, nearby feedback copy, stacked denials, dispose abort')
} finally {
  globalThis.fetch = realFetch
  rmSync(TEST_HOME, { recursive: true, force: true })
}
