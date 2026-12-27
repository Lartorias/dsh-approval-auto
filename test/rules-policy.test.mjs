// Regression tests for the 1.0.4 rule fixes and feature switches:
// - denyRules are evaluated before allowRules/Flash and ignore model category;
// - default allow rules only cover file-edit tools and legacy broad defaults migrate;
// - DENY matching uses word boundaries / regex patterns (no `information` false positive),
//   with Windows / PowerShell / git coverage and regex validation on add;
// - dangerFullAccessRequiresHuman (default on) forces danger-full-access to human;
// - turnGrantEnabled (default on) gates the approve-all-for-this-turn feature and API;
// - learning never auto-approves danger-full-access and is disabled when learning.enabled=false.
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import assert from 'node:assert/strict'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const ROOT = fileURLToPath(new URL('../', import.meta.url))
const TEST_HOME = join(HERE, 'test-home-rules-policy')
rmSync(TEST_HOME, { recursive: true, force: true })
mkdirSync(TEST_HOME, { recursive: true })
const WORK_DIR = join(TEST_HOME, 'work')
mkdirSync(WORK_DIR, { recursive: true })
process.env.DSH_HOME = TEST_HOME
process.env.DSH_PROFILE = 'desktop'
process.env.DSH_PROFILE_DIR = join(TEST_HOME, 'profiles', 'desktop')
mkdirSync(process.env.DSH_PROFILE_DIR, { recursive: true })
writeFileSync(join(process.env.DSH_PROFILE_DIR, 'cordis.patch.yml'), '[]\n', 'utf8')

const mod = await import(new URL('../src/index.mjs', import.meta.url).href)
const { default: plugin, matchesDenyKeyword, normalizeConfig, extractOperationFingerprint } = mod
const DATA = join(TEST_HOME, 'auto-approve')
const allowPath = join(DATA, 'allowlist.json')
const readAllow = () => JSON.parse(readFileSync(allowPath, 'utf8'))
const events = () => existsSync(join(DATA, 'events.jsonl')) ? readFileSync(join(DATA, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []
const audit = () => existsSync(join(DATA, 'audit.log')) ? readFileSync(join(DATA, 'audit.log'), 'utf8') : ''
function patchConfig(mut) {
  const cfg = readAllow()
  mut(cfg)
  writeFileSync(allowPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8')
}

let currentPreset = 'auto-approve'
let nextOutcome = 'unavailable'
let nextCalls = 0
let pendingResolver = null
let llmScript = null
const llmRequests = []
const routes = new Map()
let approvalHandler = null

const textScript = (text) => () => (async function* () {
  yield { type: 'text-delta', text }
  yield { type: 'finish', reason: { kind: 'stop' } }
})()
llmScript = textScript('SAFE')

const ctx = {
  permissionPresets: {
    current() { return currentPreset },
    catalog() { return { options: [{ value: 'auto-approve' }] } },
  },
  llm: { stream(options) { llmRequests.push(options); return llmScript(options) } },
  get(name) {
    if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'workbuddy', model: 'deepseek-v4.1-flash' }) }
    if (name === 'agents') return { get() { return { followup() {} } } }
    return undefined
  },
  timeout(ms) { return new Promise((resolve) => { const t = setTimeout(() => resolve('timeout'), ms); t.unref?.() }) },
  webServer: { register(route) { routes.set(route.path, route); return () => {} } },
  effect(fn) { return fn() },
  on(name, fn) {
    if (name === 'approval/request') approvalHandler = fn
    return () => {}
  },
}
plugin.apply(ctx)
assert.equal(typeof approvalHandler, 'function', 'approval/request handler registered')

const session = { id: 'rules-session', header: { cwd: WORK_DIR } }
const req = (toolName, mode, justification) => ({ agent: { session }, toolName, reason: `escalate sandbox to ${mode}: ${justification}` })
const next = async () => {
  nextCalls++
  if (nextOutcome === 'defer') return await new Promise((resolve) => { pendingResolver = resolve })
  if (nextOutcome === 'throw-error') throw new Error('downstream failed')
  return nextOutcome
}
async function callRoute(route, { method = 'GET', url, body, headers = {} } = {}) {
  const request = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')])
  request.method = method
  request.url = url || route.path
  request.headers = headers
  const res = { code: 0, raw: '', writeHead(code) { this.code = code }, end(s) { this.raw += s || '' } }
  await route.handler(request, res)
  let json = null
  try { json = JSON.parse(res.raw) } catch { /* not json */ }
  return { code: res.code, json, raw: res.raw }
}
const rulesRoute = routes.get('/api/auto-approve/rules')
const grantRoute = routes.get('/api/auto-approve/turn-grant')
assert.ok(rulesRoute && grantRoute, 'rules and turn-grant routes registered')
const getRules = async () => await callRoute(rulesRoute)
const postRules = (body) => callRoute(rulesRoute, { method: 'POST', body })
const getGrant = async () => (await callRoute(grantRoute, { url: '/api/auto-approve/turn-grant?sessionId=' + encodeURIComponent(session.id) })).json
const postGrant = (body) => callRoute(grantRoute, { method: 'POST', body })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor(fn, label, timeoutMs = 2000) {
  const started = Date.now()
  while (!fn()) {
    if (Date.now() - started > timeoutMs) throw new Error('timeout waiting for ' + label)
    await sleep(5)
  }
}
async function startDeferred(toolName, mode, justification) {
  pendingResolver = null
  nextOutcome = 'defer'
  nextCalls = 0
  const promise = approvalHandler(req(toolName, mode, justification), next)
  await waitFor(() => pendingResolver !== null, 'pending human approval')
  return { promise }
}

// ── 1. Client settings & approval card source-level guarantees ──
{
  const client = readFileSync(join(ROOT, 'client.js'), 'utf8')
  assert.match(client, /dangerFullAccessRequiresHuman/, 'settings page must bind the danger-full-access switch')
  assert.match(client, /turnGrantEnabled/, 'settings page must bind the turn-grant switch')
  assert.match(client, /danger-full-access 必须人工/, 'danger-full-access switch label missing')
  assert.match(client, /允许「本轮对话全部批准」/, 'turn-grant switch label missing')
  assert.match(client, /启用学习与同类自动放行/, 'learning switch label missing')
  assert.match(client, /data\.enabled !== false/, 'approval card must hide the third option when the feature is disabled')
  assert.match(client, /danger-full-access-policy/, 'reject label must know the policy path')
}

// ── 2. Fresh defaults & keyword matcher ──
{
  const snapshot = await getRules()
  assert.equal(snapshot.code, 200)
  assert.equal(snapshot.json.config.dangerFullAccessRequiresHuman, true)
  assert.equal(snapshot.json.config.turnGrantEnabled, true)
  assert.equal(snapshot.json.config.toolGuardEnabled, true)
  assert.equal(snapshot.json.config.engineEnabled, false)
  const predefined = snapshot.json.predefined
  assert.ok(predefined.allowRules.length >= 3)
  assert.equal(predefined.allowRules.some((r) => !r.tool && !r.category && !r.contains && !r.exactHash), false, 'no broad mode-only default allow rule')
  for (const tool of ['apply_patch', 'edit', 'write']) {
    assert.ok(predefined.allowRules.some((r) => r.tool === tool && r.mode === 'workspace-write'), 'default allow rule for ' + tool)
  }
  const defaults = predefined.denyKeywords
  const hit = (text) => defaults.some((kw) => matchesDenyKeyword(kw, text))
  assert.equal(hit('collect application information for the release notes'), false, 'information must not match format')
  assert.equal(hit('run prettier to format README.md'), false, 'benign editor formatting must not hit disk-format rule')
  assert.equal(hit('格式化代码并运行测试'), false, 'formatting code must not hit disk-format rule')
  assert.equal(hit('truncate the long output for display'), false, 'prose truncate must not hit')
  assert.equal(hit('format C: /q'), true, 'disk format command must hit')
  assert.equal(hit('格式化D盘'), true, 'Chinese disk formatting must hit')
  assert.equal(hit('Remove-Item -Recurse -Force C:\\temp'), true, 'PowerShell recursive force delete must hit')
  assert.equal(hit('Remove-Item -Recurse C:\\temp'), false, 'PowerShell without force flag is not in the destructive pattern')
  assert.equal(hit('rd /s /q build'), true, 'cmd rd /s /q must hit')
  assert.equal(hit('rm   -rf   build'), true, 'normalized whitespace must hit rm -rf')
  assert.equal(hit('git clean -fdx'), true, 'git clean -f variants must hit')
  assert.equal(hit('git push -f origin main'), true, 'git push -f must hit')
  assert.equal(hit('truncate table audit_log'), true, 'SQL truncate table must hit')
  assert.equal(hit('revoked old tokens'), true, 'revoke inflections must hit')
  assert.equal(matchesDenyKeyword('format', 'information'), false, 'plain single-word keywords use ASCII word boundaries')
  assert.equal(matchesDenyKeyword('format', 'formatter'), false)
  assert.equal(matchesDenyKeyword('format', 'format c:'), true)
  assert.equal(matchesDenyKeyword('custom-check', 'run custom-check now'), true)
}

// ── 3. Legacy defaults migrate while custom entries survive ──
{
  const legacyDeny = [
    'rm -rf', 'rm -fr', 'rm -r -f', 'rm --recursive --force',
    'push --force', 'force-push', 'force push', 'drop table', 'drop database',
    'mkfs', 'mkfs.ext', 'format', 'shutdown', 'reboot', 'dd of=',
    'delete from', 'truncate table', 'truncate ', 'terraform destroy', 'revoke',
    '清空数据库', '删除数据库', '格式化', 'sudo rm', 'chmod 777 /',
    'git reset --hard', 'git clean -fd', 'docker rm', 'docker system prune',
  ]
  const legacyBroadRule = { mode: 'workspace-write', description: '工作区写入（可回补，对应 acceptEdits/workspace-write）' }
  const customRule = { tool: 'custom_tool', mode: 'workspace-write', category: 'neutral', contains: 'allowed-prefix', description: '用户自定义' }
  const migrated = normalizeConfig({
    version: 3,
    denyKeywords: [...legacyDeny, 'my-custom-word'],
    allowRules: [legacyBroadRule, customRule],
    hardCategories: ['deletion', 'credential', 'remote', 'system', 'bulk'],
    riskyThreshold: 3,
    learning: { enabled: true },
  })
  assert.ok(migrated.denyKeywords.some((k) => k.startsWith('re:')), 'migrated keywords must include regex patterns')
  assert.equal(migrated.denyKeywords.includes('format'), false)
  assert.equal(migrated.denyKeywords.includes('truncate '), false)
  assert.equal(migrated.denyKeywords.includes('my-custom-word'), true, 'custom keyword preserved')
  assert.equal(migrated.denyKeywords.includes('Remove-Item'.toLowerCase()) || migrated.denyKeywords.some((k) => k.includes('remove-item')), true)
  assert.equal(migrated.allowRules.some((r) => r.mode === 'workspace-write' && !r.tool && !r.category && !r.contains && !r.exactHash), false, 'legacy broad default allow rule removed')
  assert.ok(migrated.allowRules.some((r) => r.tool === 'edit' && r.mode === 'workspace-write'), 'new narrowed defaults added')
  assert.ok(migrated.allowRules.some((r) => r.tool === 'custom_tool' && r.contains === 'allowed-prefix'), 'custom allow rule preserved')
  assert.equal(migrated.dangerFullAccessRequiresHuman, true)
  assert.equal(migrated.turnGrantEnabled, true)
  // migration is idempotent
  const again = normalizeConfig(migrated)
  assert.deepEqual(again.denyKeywords, migrated.denyKeywords)
  assert.equal(again.allowRules.length, migrated.allowRules.length)
}

// ── 4. Fresh defaults: narrowed allow rule, default danger-full-access policy, switch validation ──
{
  llmScript = textScript('SAFE')
  let beforeLlm = llmRequests.length
  nextOutcome = 'unavailable'; nextCalls = 0
  let out = await approvalHandler(req('edit', 'workspace-write', 'write notes.md inside the workspace'), next)
  assert.equal(out, 'allowed-once'); assert.equal(nextCalls, 0); assert.equal(llmRequests.length, beforeLlm)
  assert.equal(events().at(-1).verdict, 'rule')
  assert.match(audit(), /ALLOW\s+edit mode=workspace-write \(rule:/)

  // pwsh workspace-write is not covered by default allow rules → judged by Flash
  beforeLlm = llmRequests.length
  nextOutcome = 'unavailable'; nextCalls = 0
  out = await approvalHandler(req('pwsh', 'workspace-write', 'install project dependencies'), next)
  assert.equal(out, 'allowed-once'); assert.equal(nextCalls, 0); assert.equal(llmRequests.length, beforeLlm + 1)
  assert.equal(events().at(-1).verdict, 'flash-safe', 'non-edit tools must not be covered by default allow rules')

  // default policy: danger-full-access → human, before Flash and allow rules
  beforeLlm = llmRequests.length
  nextOutcome = 'unavailable'; nextCalls = 0
  out = await approvalHandler(req('pwsh', 'danger-full-access', 'install project dependencies'), next)
  assert.equal(out, 'unavailable'); assert.equal(nextCalls, 1); assert.equal(llmRequests.length, beforeLlm, 'policy must skip Flash')
  assert.equal(events().at(-1).path, 'danger-full-access-policy')
  assert.match(audit(), /POLICY\s+pwsh mode=danger-full-access → 人工/)

  // switch validation: non-boolean rejected, state unchanged
  let r = await postRules({ op: 'set', kind: 'dangerFullAccessRequiresHuman', value: 'yes' })
  assert.equal(r.code, 400); assert.equal(r.json.ok, false)
  assert.equal((await getRules()).json.config.dangerFullAccessRequiresHuman, true)
  r = await postRules({ op: 'set', kind: 'turnGrantEnabled', value: 1 })
  assert.equal(r.code, 400); assert.equal(r.json.ok, false)
  assert.equal((await getRules()).json.config.turnGrantEnabled, true)
  r = await postRules({ op: 'set', kind: 'learningEnabled', value: 'no' })
  assert.equal(r.code, 400); assert.equal(r.json.ok, false)
  assert.equal((await getRules()).json.config.learning.enabled, true)

  // disable danger-full-access policy → Flash SAFE can auto approve again
  r = await postRules({ op: 'set', kind: 'dangerFullAccessRequiresHuman', value: false })
  assert.equal(r.code, 200); assert.equal(r.json.ok, true); assert.equal(r.json.value, false)
  assert.equal(readAllow().dangerFullAccessRequiresHuman, false)
  assert.equal((await getRules()).json.config.dangerFullAccessRequiresHuman, false)
  beforeLlm = llmRequests.length
  nextOutcome = 'unavailable'; nextCalls = 0
  out = await approvalHandler(req('pwsh', 'danger-full-access', 'install project dependencies'), next)
  assert.equal(out, 'allowed-once'); assert.equal(nextCalls, 0); assert.equal(llmRequests.length, beforeLlm + 1)
  assert.equal(events().at(-1).verdict, 'flash-safe')

  // re-enable → policy blocks again before Flash
  r = await postRules({ op: 'set', kind: 'dangerFullAccessRequiresHuman', value: true })
  assert.equal(r.code, 200)
  beforeLlm = llmRequests.length
  nextOutcome = 'unavailable'; nextCalls = 0
  out = await approvalHandler(req('pwsh', 'danger-full-access', 'install project dependencies'), next)
  assert.equal(out, 'unavailable'); assert.equal(nextCalls, 1); assert.equal(llmRequests.length, beforeLlm)
  assert.equal(events().at(-1).path, 'danger-full-access-policy')
}

// ── 5. Permanent human rules are checked before allow rules and Flash (even when Flash says SAFE) ──
{
  patchConfig((cfg) => {
    cfg.allowRules = []
    cfg.denyRules = []
    cfg.dangerFullAccessRequiresHuman = false
    cfg.learning = { enabled: true }
    cfg.riskyThreshold = 3
  })
  const J = 'rotate ordinary project notes'
  llmScript = textScript('RISKY:neutral')
  nextOutcome = 'rejected'; nextCalls = 0
  let out = await approvalHandler(req('write_file', 'danger-full-access', J), next)
  assert.equal(out, 'rejected'); assert.equal(nextCalls, 1)
  const stored = readAllow()
  assert.equal(stored.denyRules.length, 1, 'manual rejection must upgrade to a deny rule')
  assert.equal(stored.denyRules[0].exactHash, extractOperationFingerprint(J))
  assert.equal(stored.denyRules[0].category, 'neutral')

  // Flash SAFE must not bypass the permanent human rule; Flash must not even be called
  llmScript = textScript('SAFE')
  nextOutcome = 'unavailable'; nextCalls = 0
  const beforeLlm = llmRequests.length
  out = await approvalHandler(req('write_file', 'danger-full-access', J), next)
  assert.equal(out, 'unavailable'); assert.equal(nextCalls, 1); assert.equal(llmRequests.length, beforeLlm)
  assert.equal(events().at(-1).path, 'deny-rule')
  assert.match(audit(), /DENYRULE write_file mode=danger-full-access → 人工/)

  // even a matching allow rule must lose to the permanent human rule
  let r = await postRules({ op: 'add', kind: 'allowRules', value: { tool: 'write_file', mode: 'danger-full-access', contains: 'rotate ordinary' } })
  assert.equal(r.code, 200); assert.equal(r.json.ok, true)
  nextOutcome = 'unavailable'; nextCalls = 0
  const beforeLlm2 = llmRequests.length
  out = await approvalHandler(req('write_file', 'danger-full-access', J), next)
  assert.equal(out, 'unavailable'); assert.equal(nextCalls, 1); assert.equal(llmRequests.length, beforeLlm2)
  assert.equal(events().at(-1).path, 'deny-rule')
}

// ── 6. Learning guards: disabled learning never auto-approves stale threshold state;
//       danger-full-access never learns or auto-approves through similarity/hash ──
{
  patchConfig((cfg) => {
    cfg.allowRules = []
    cfg.denyRules = []
    cfg.dangerFullAccessRequiresHuman = false
    cfg.learning = { enabled: true }
    cfg.riskyThreshold = 2
  })
  const J = 'tune project-alpha config layout for maintenance'
  llmScript = textScript('RISKY:neutral')
  nextOutcome = 'allowed-once'; nextCalls = 0
  let out = await approvalHandler(req('edit_learn', 'workspace-write', J), next)
  assert.equal(out, 'allowed-once'); assert.equal(nextCalls, 1); assert.equal(events().at(-1).learningCount, 1)
  nextOutcome = 'allowed-once'; nextCalls = 0
  out = await approvalHandler(req('edit_learn', 'workspace-write', J), next)
  assert.equal(out, 'allowed-once'); assert.equal(nextCalls, 1); assert.equal(events().at(-1).learningCount, 2)

  // disable learning via settings API while threshold state (2/2 + samples) remains on disk/in memory
  let lr = await postRules({ op: 'set', kind: 'learningEnabled', value: false })
  assert.equal(lr.code, 200); assert.equal(lr.json.ok, true); assert.equal(lr.json.value, false)
  assert.equal(readAllow().learning.enabled, false)
  assert.equal((await getRules()).json.config.learning.enabled, false)
  llmScript = textScript('RISKY:neutral')
  nextOutcome = 'unavailable'; nextCalls = 0
  const beforeLlm = llmRequests.length
  out = await approvalHandler(req('edit_learn', 'workspace-write', J), next)
  assert.equal(out, 'unavailable'); assert.equal(nextCalls, 1, 'disabled learning must fall back to human')
  assert.equal(llmRequests.length, beforeLlm + 1)
  assert.equal(events().at(-1).kind, 'manual-closed')
  assert.equal(events().at(-1).path, 'neutral-confirm')
  assert.equal(readAllow().allowRules.some((x) => x.exactHash === extractOperationFingerprint(J)), false)

  // re-enable learning via settings API, but danger-full-access must never accumulate learning state or auto approve
  lr = await postRules({ op: 'set', kind: 'learningEnabled', value: true })
  assert.equal(lr.code, 200); assert.equal(lr.json.value, true)
  patchConfig((cfg) => { cfg.riskyThreshold = 2 })
  llmScript = textScript('RISKY:neutral')
  nextOutcome = 'allowed-once'; nextCalls = 0
  out = await approvalHandler(req('edit_danger', 'danger-full-access', J), next)
  assert.equal(out, 'allowed-once'); assert.equal(nextCalls, 1); assert.equal(events().at(-1).learningCount, undefined)
  nextOutcome = 'allowed-once'; nextCalls = 0
  out = await approvalHandler(req('edit_danger', 'danger-full-access', J), next)
  assert.equal(out, 'allowed-once'); assert.equal(nextCalls, 1); assert.equal(events().at(-1).learningCount, undefined)
  nextOutcome = 'unavailable'; nextCalls = 0
  const beforeLlmDanger = llmRequests.length
  out = await approvalHandler(req('edit_danger', 'danger-full-access', J), next)
  assert.equal(out, 'unavailable'); assert.equal(nextCalls, 1)
  assert.equal(events().at(-1).kind, 'manual-closed')
  assert.equal(events().at(-1).path, 'neutral-confirm')
  assert.equal(llmRequests.length, beforeLlmDanger + 1, 'only the judge call; no similarity auto-approval')
  assert.equal(readAllow().allowRules.some((x) => x.exactHash === extractOperationFingerprint(J)), false)
  const learnFile = existsSync(join(DATA, 'learning.json'))
    ? JSON.parse(readFileSync(join(DATA, 'learning.json'), 'utf8'))
    : { stats: {}, history: {} }
  assert.equal(Object.keys(learnFile.stats || {}).some((k) => k.startsWith('edit_danger|')), false)
  assert.equal(Object.keys(learnFile.history || {}).some((k) => k.startsWith('edit_danger|')), false)
}

// ── 7. Custom regex keywords: invalid rejected, valid persisted and enforced before Flash ──
{
  const before = (await getRules()).json.config.denyKeywords.slice()
  let r = await postRules({ op: 'add', kind: 'denyKeywords', value: 're:[' })
  assert.equal(r.code, 400); assert.match(r.json.error, /正则无效/)
  assert.deepEqual((await getRules()).json.config.denyKeywords, before, 'invalid regex must not be saved')
  r = await postRules({ op: 'add', kind: 'denyKeywords', value: 're:\\bworkspace-danger\\b' })
  assert.equal(r.code, 200); assert.equal(r.json.ok, true)
  assert.ok((await getRules()).json.config.denyKeywords.includes('re:\\bworkspace-danger\\b'))

  patchConfig((cfg) => { cfg.allowRules = []; cfg.denyRules = []; cfg.dangerFullAccessRequiresHuman = false; cfg.learning = { enabled: false } })
  llmScript = textScript('SAFE')
  nextOutcome = 'rejected'; nextCalls = 0
  const beforeLlm = llmRequests.length
  const out = await approvalHandler(req('write_file', 'workspace-write', 'run workspace-danger step'), next)
  assert.equal(out, 'rejected'); assert.equal(nextCalls, 1); assert.equal(llmRequests.length, beforeLlm)
  assert.match(audit(), /DENY\s+write_file mode=workspace-write/)
}

// ── 8. turnGrantEnabled switch: hides/disables the option server-side, invalidates active/arming grants,
//       while an explicit turn grant still overrides the danger-full-access policy when enabled ──
{
  patchConfig((cfg) => {
    cfg.allowRules = []
    cfg.denyRules = []
    cfg.learning = { enabled: false }
    cfg.dangerFullAccessRequiresHuman = true
    cfg.turnGrantEnabled = true
  })
  llmScript = textScript('SAFE')
  let g = await getGrant()
  assert.equal(g.enabled, true); assert.equal(g.active, false); assert.equal(g.state, 'none'); assert.equal(g.managed, false)

  // P1: pending under the danger-full-access policy; turn-grant disabled before choosing it
  let { promise: p } = await startDeferred('write_file', 'danger-full-access', 'update build config notes')
  g = await getGrant()
  assert.equal(g.enabled, true); assert.equal(g.managed, true); assert.equal(g.pending, 1)
  let r = await postRules({ op: 'set', kind: 'turnGrantEnabled', value: false })
  assert.equal(r.code, 200); assert.equal(readAllow().turnGrantEnabled, false)
  g = await getGrant()
  assert.equal(g.enabled, false); assert.equal(g.active, false); assert.equal(g.state, 'none'); assert.equal(g.managed, true)
  r = await postGrant({ sessionId: session.id })
  assert.equal(r.code, 409); assert.match(r.json.error, /关闭/)
  pendingResolver('allowed-once')
  let out = await p
  assert.equal(out, 'allowed-once')
  g = await getGrant(); assert.equal(g.active, false); assert.equal(g.state, 'none'); assert.equal(g.managed, false)
  let ev = events().at(-1)
  assert.equal(ev.kind, 'manual-approved'); assert.equal(ev.turnGrant, undefined); assert.equal(ev.grantAction, undefined)
  assert.equal(ev.path, 'danger-full-access-policy')

  // re-enable, arm, then disable → arming grant cleared and cannot activate
  r = await postRules({ op: 'set', kind: 'turnGrantEnabled', value: true }); assert.equal(r.code, 200)
  assert.equal((await getGrant()).enabled, true)
  ;({ promise: p } = await startDeferred('write_file', 'danger-full-access', 'update build config notes'))
  r = await postGrant({ sessionId: session.id })
  assert.equal(r.code, 200); assert.equal(r.json.state, 'arming')
  assert.equal((await getGrant()).state, 'arming')
  r = await postRules({ op: 'set', kind: 'turnGrantEnabled', value: false }); assert.equal(r.code, 200)
  g = await getGrant(); assert.equal(g.enabled, false); assert.equal(g.state, 'none'); assert.equal(g.active, false)
  pendingResolver('allowed-once'); out = await p
  assert.equal(out, 'allowed-once')
  g = await getGrant(); assert.equal(g.active, false); assert.equal(g.state, 'none')
  ev = events().at(-1)
  assert.equal(ev.kind, 'manual-approved'); assert.equal(ev.turnGrant, undefined); assert.equal(ev.grantAction, undefined)
  // feature disabled → next danger-full-access request still goes human by policy
  nextOutcome = 'unavailable'; nextCalls = 0
  out = await approvalHandler(req('write_file', 'danger-full-access', 'update build config notes'), next)
  assert.equal(out, 'unavailable'); assert.equal(nextCalls, 1); assert.notEqual(events().at(-1).verdict, 'turn-grant')
  assert.equal(events().at(-1).path, 'danger-full-access-policy')

  // re-enable: choosing the turn-grant option still overrides the danger-full-access policy for this turn
  r = await postRules({ op: 'set', kind: 'turnGrantEnabled', value: true }); assert.equal(r.code, 200)
  ;({ promise: p } = await startDeferred('write_file', 'danger-full-access', 'update build config notes'))
  r = await postGrant({ sessionId: session.id })
  assert.equal(r.code, 200); assert.equal(r.json.state, 'arming')
  pendingResolver('allowed-once'); out = await p
  assert.equal(out, 'allowed-once')
  g = await getGrant(); assert.equal(g.enabled, true); assert.equal(g.active, true); assert.equal(g.state, 'active')
  ev = events().at(-1)
  assert.equal(ev.kind, 'manual-approved'); assert.equal(ev.turnGrant, true); assert.equal(ev.grantAction, 'approve-turn')
  assert.equal(ev.path, 'danger-full-access-policy')

  llmScript = () => { throw new Error('model must not be called while turn grant is active') }
  const llmBeforeGrant = llmRequests.length
  const callsBeforeGrant = nextCalls
  out = await approvalHandler(req('pwsh', 'danger-full-access', 'rm -rf build-old'), next)
  assert.equal(out, 'allowed-once'); assert.equal(nextCalls, callsBeforeGrant); assert.equal(llmRequests.length, llmBeforeGrant)
  ev = events().at(-1)
  assert.equal(ev.kind, 'auto'); assert.equal(ev.verdict, 'turn-grant'); assert.equal(ev.turnGrant, true)
  assert.match(audit(), /ALLOW\s+pwsh mode=danger-full-access \(turn-grant\)/)

  r = await postGrant({ sessionId: session.id, action: 'revoke' })
  assert.equal(r.code, 200); assert.equal(r.json.active, false)
  g = await getGrant(); assert.equal(g.active, false); assert.equal(g.state, 'none')
  assert.equal(existsSync(join(DATA, 'turn-grants.json')), false, 'turn grants are never persisted to disk')
}

console.log('PASS: rules-policy suite — deny keyword matcher/migration, denyRules priority, policy/turn-grant switches, learning guards')
rmSync(TEST_HOME, { recursive: true, force: true })
