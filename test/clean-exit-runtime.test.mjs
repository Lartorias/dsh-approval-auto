// End-to-end clean-exit runtime test:
// - apply registers tools.guard, approval listener, session/event listener and all HTTP routes;
// - invoking the plugin effect disposer removes every one of them;
// - legacy profile residue (auto-approve preset + defaultPreset reference) is cleaned without leaving
//   an unknown preset or overwriting unrelated profile content; a backup is kept in plugin data dir;
// - user data directory is retained (only runtime/profile residue is cleaned).
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const TEST_HOME = join(HERE, 'test-home-clean-exit-runtime')
rmSync(TEST_HOME, { recursive: true, force: true })
mkdirSync(TEST_HOME, { recursive: true })
const PROFILE_DIR = join(TEST_HOME, 'profiles', 'desktop')
mkdirSync(PROFILE_DIR, { recursive: true })
process.env.DSH_HOME = TEST_HOME
process.env.DSH_PROFILE = 'desktop'
process.env.DSH_PROFILE_DIR = PROFILE_DIR

const PRESET = [
  '      auto-approve:',
  '        sandbox: workspace-write',
  '        approval: ask',
  '        name: 自动审批（Flash）',
  '        description: Flash 预判写入/命令是否不可回补：安全自动批准，有风险转人工审批。',
].join('\n')
const ENTRY = [
  '- id: permission',
  "  name: '@deepseek-ai/dsh-permission-presets'",
  '  config:',
  '    presets:',
  '      read-only:',
  '        sandbox: read-only',
  '        approval: ask',
  '      workspace-write:',
  '        sandbox: workspace-write',
  '        approval: ask',
  '      danger-full-access:',
  '        sandbox: danger-full-access',
  '        approval: never',
].join('\n')
const originalHead = 'model:\n  provider: deepseek\n'
const legacyProfile = originalHead + ENTRY + '\n' + PRESET + '\n    defaultPreset: auto-approve\n'
const patchFile = join(PROFILE_DIR, 'cordis.patch.yml')
writeFileSync(patchFile, legacyProfile, 'utf8')

const plugin = (await import(new URL('../src/index.mjs', import.meta.url).href)).default
{
  const clientSrc = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(clientSrc, /removeChild\(styleEl\)/, 'client must remove injected style on dispose')
  assert.match(clientSrc, /removeEventListener\('dsh-approval-gate:grant-changed'/, 'client must remove grant-changed listener')
  assert.match(clientSrc, /clearInterval\(timer\)/, 'client must clear polling intervals')
  assert.match(clientSrc, /feedbackTimerRef\.current\) clearTimeout/, 'client must clear feedback timers')
  assert.match(clientSrc, /engineFeedbackTimerRef\.current\) clearTimeout/, 'client must clear engine feedback timers')
}

const routes = new Map()
const events = []
const disposed = { routes: [], guards: 0, listeners: [], cleanup: 0 }
let capturedCleanup = null
const tools = {
  guard(fn) {
    assert.equal(typeof fn, 'function')
    return () => { disposed.guards += 1 }
  },
}
const ctx = {
  permissionPresets: {
    current() { return 'workspace-write' },
    catalog() { return { options: [{ value: 'workspace-write' }] } },
  },
  llm: { stream() { return (async function* () {})() } },
  get(name) {
    if (name === 'tools') return tools
    if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'workbuddy', model: 'deepseek-v4.1-flash' }) }
    return undefined
  },
  timeout(ms) { return new Promise((resolve) => { const t = setTimeout(() => resolve('timeout'), ms); t.unref?.() }) },
  webServer: {
    register(route) {
      routes.set(route.path, route)
      return () => {
        routes.delete(route.path)
        disposed.routes.push(route.path)
      }
    },
  },
  effect(fn) {
    const disposer = fn()
    assert.equal(typeof disposer, 'function', 'plugin must return a cleanup disposer from ctx.effect')
    capturedCleanup = () => { disposed.cleanup += 1; disposer() }
    return disposer
  },
  on(name, fn) {
    assert.equal(typeof fn, 'function')
    events.push(name)
    return () => { disposed.listeners.push(name) }
  },
}

plugin.apply(ctx)
assert.deepEqual(events.sort(), ['approval/request', 'session/event'], 'only expected lifecycle listeners registered')
assert.equal(routes.size, 10, 'all ten HTTP routes registered: ' + [...routes.keys()].join(','))
assert.equal(disposed.guards, 0)
assert.equal(readFileSync(patchFile, 'utf8'), legacyProfile, 'apply must not modify profile')
assert.equal(existsSync(join(TEST_HOME, 'auto-approve', 'allowlist.json')), true, 'default config created in plugin data dir')

// ── dispose / disable / uninstall cleanup ──
capturedCleanup()
assert.equal(disposed.cleanup, 1)
assert.equal(disposed.guards, 1, 'tools.guard disposer must be called')
assert.deepEqual(disposed.listeners.sort(), ['approval/request', 'session/event'], 'approval and turn lifecycle listeners disposed')
assert.equal(routes.size, 0, 'all HTTP routes removed; remaining=' + [...routes.keys()].join(','))
assert.equal(disposed.routes.length, 10, 'every route disposer called')
const cleanedProfile = readFileSync(patchFile, 'utf8')
assert.equal(cleanedProfile.includes('auto-approve:'), false, 'legacy auto-approve preset removed from profile')
assert.equal(cleanedProfile.includes('defaultPreset: auto-approve'), false, 'defaultPreset auto-approve reference removed')
assert.equal(cleanedProfile, originalHead, 'legacy default-template permission entry removed as a whole; unrelated profile content preserved')
assert.equal(cleanedProfile.includes('defaultPreset:'), false)
for (const gone of ['read-only:', 'workspace-write:', 'danger-full-access:']) {
  assert.equal(cleanedProfile.includes(gone), false, 'legacy default-template entry no longer overrides bundle-owned presets: ' + gone)
}
const backup = join(TEST_HOME, 'auto-approve', 'profile-cordis.patch.before-cleanup.yml')
assert.equal(existsSync(backup), true, 'pre-cleanup profile backup kept in plugin data dir')
assert.equal(readFileSync(backup, 'utf8'), legacyProfile, 'backup preserves original legacy profile')
assert.equal(existsSync(join(TEST_HOME, 'auto-approve', 'allowlist.json')), true, 'user config data intentionally retained after disable/uninstall')

console.log('PASS: clean-exit runtime — guards/listeners/routes disposed, legacy profile residue removed, backup and user data retained')
rmSync(TEST_HOME, { recursive: true, force: true })
