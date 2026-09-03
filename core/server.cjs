const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const { createReadStream } = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { createReadOnlyAgent } = require('./read-only-agent.cjs')
const { createTaskManager } = require('./task-manager.cjs')
const { createMemoryStore } = require('./memory-store.cjs')
const { createSkillManager } = require('./skill-manager.cjs')
const { createRuntimeLogger } = require('./runtime-logger.cjs')
const { createContextCompiler } = require('./context-compiler.cjs')
const { createProjectRunQueue } = require('./project-run-queue.cjs')
const { deriveProposalTaskStatus } = require('./proposal-task-state.cjs')
const { createCommandOutputCollector } = require('./command-output-decoder.cjs')
const { createCommandEnvironment } = require('./command-environment.cjs')
const { createCommandSandbox } = require('./command-sandbox.cjs')
const { limitHistory } = require('./history-window.cjs')
const { createDocumentManager } = require('./document-manager.cjs')
const { createDocumentTemplateManager } = require('./document-template-manager.cjs')
const { createReportSpecManager } = require('./report-spec-manager.cjs')
const { createHookManager } = require('./hook-manager.cjs')
const { createGitManager } = require('./git-manager.cjs')
const { createToolPolicyEngine, protectedPath, sanitizedArguments, sensitivePath } = require('./tool-policy-engine.cjs')
const { createToolApprovalManager } = require('./tool-approval-manager.cjs')
const { createToolRegistry } = require('./tool-registry.cjs')
const { createRoleRunner } = require('./role-runner.cjs')
const { modelLimits } = require('./model-limits.cjs')
const { createMultiRoleOrchestrator, selectOrchestrationMode } = require('./multi-role-orchestrator.cjs')
const { createPlanLedger } = require('./plan-ledger.cjs')
const { createOracleConnectionsManager, migrateOracleSettings, publicOracleSettings } = require('./oracle-connections.cjs')
const { createServiceConnectorManager } = require('./service-connector-manager.cjs')
const { createStructuredDataManager } = require('./structured-data-manager.cjs')
const { createEvidenceGraphManager } = require('./evidence-graph-manager.cjs')
const { ensurePrivateDirectory, secureExistingFile, writePrivateFile } = require('./secure-storage.cjs')
const { normalizeAuthMode, isModelConfigured, modelConfigurationMessage } = require('./model-connection.cjs')
const { createAppearanceManager, MAX_WALLPAPER_BYTES } = require('./appearance-manager.cjs')

const HOST = '127.0.0.1'
const PORT = Number(process.env.DASHOU_PORT || 0)
const DIST_DIR = path.resolve(__dirname, '..', 'dist')
const DATA_DIR = process.env.DASHOU_DATA_DIR || path.join(os.homedir(), '.dashou')
const ROOTS_FILE = path.join(DATA_DIR, 'workspace-roots.json')
const SETTINGS_FILE = path.join(DATA_DIR, 'agent-settings.json')
const CHANGES_FILE = path.join(DATA_DIR, 'pending-changes.json')
const COMMANDS_FILE = path.join(DATA_DIR, 'command-runs.json')
const TASK_STATE_FILE = path.join(DATA_DIR, 'task-state.json')
const MEMORIES_FILE = path.join(DATA_DIR, 'memories.json')
const SKILL_SETTINGS_FILE = path.join(DATA_DIR, 'skill-settings.json')
const GLOBAL_SKILLS_DIR = process.env.DASHOU_SKILLS_DIR || path.join(DATA_DIR, 'skills')
const BUNDLED_SKILLS_DIR = path.resolve(__dirname, '..', 'skills')
const RUNTIME_LOG_FILE = path.join(DATA_DIR, 'runtime-events.jsonl')
const DOCUMENTS_FILE = path.join(DATA_DIR, 'documents.json')
const DOCUMENT_TEMPLATES_FILE = path.join(DATA_DIR, 'document-templates.json')
const DOCUMENT_TEMPLATES_DIR = path.join(DATA_DIR, 'document-templates')
const HOOKS_FILE = path.join(DATA_DIR, 'hooks.json')
const GIT_CHECKPOINTS_FILE = path.join(DATA_DIR, 'git-checkpoints.json')
const DATABASE_SETTINGS_FILE = path.join(DATA_DIR, 'database-settings.json')
const SERVICE_SETTINGS_FILE = path.join(DATA_DIR, 'service-settings.json')
const APPEARANCE_SETTINGS_FILE = path.join(DATA_DIR, 'appearance', 'settings.json')
const WALLPAPERS_DIR = path.join(DATA_DIR, 'appearance', 'wallpapers')
const CONNECTORS_DIR = path.resolve(__dirname, '..', 'connectors')
const BUILTIN_DOCUMENT_TEMPLATE = path.resolve(__dirname, '..', 'templates', 'standard-technical-report.docx')
const TEST_ANALYSIS_DOCUMENT_TEMPLATE = path.resolve(__dirname, '..', 'templates', 'test-analysis-report-v1.docx')
const REPORT_SPECS_DIR = path.resolve(__dirname, '..', 'report-specs')
function serviceScript(name) {
  const source = path.resolve(__dirname, '..', 'services', `${name}.py`)
  const bytecode = `${source}c`
  return require('node:fs').existsSync(source) ? source : bytecode
}
const DOCX_EXPORTER = serviceScript('docx_exporter')
const DOCX_READER = serviceScript('docx_reader')
const DOCX_PYTHON_PACKAGES = path.resolve(__dirname, '..', '..', 'python-packages')
// An explicit token is only useful for controlled integration tests. Normal runs always generate one.
const SESSION_TOKEN = process.env.DASHOU_SESSION_TOKEN || crypto.randomBytes(32).toString('base64url')
const CORE_STARTED_AT = new Date().toISOString()
const MAX_FILE_BYTES = 1024 * 1024
const MAX_DIRECTORY_ENTRIES = 5_000
const MAX_MARKDOWN_SCAN_ENTRIES = 20_000
const IGNORED_DIRECTORIES = new Set(['.git', '.dashou', 'node_modules', 'dist', 'build', '.cache', '.next', 'coverage'])
const WORKBENCH_IGNORED_DIRECTORIES = new Set([...IGNORED_DIRECTORIES, 'release', '.tmp', '.dashou-qa'])

let roots = []
let agentSettings = { authMode: 'api_key', baseUrl: '', apiKey: '', model: '', maxToolRounds: 20, maxTotalRounds: 200, maxNoProgressRounds: 5, maxRepeatedToolRounds: 3, maxRunMinutes: 30, approvalMode: 'manual', memoryEnabled: true }
let databaseSettings = { version: 2, connections: [] }
let serviceSettings = { version: 1, connections: [] }
let pendingChanges = []
let commands = []
const runningProcesses = new Map()
const commandAuthorizations = new Set()
const commandOutputCollectors = new Map()
const commandResultWaiters = new Map()
const commandSandbox = createCommandSandbox()
const agentRunQueue = createProjectRunQueue()
const planLedger = createPlanLedger()
const appearanceManager = createAppearanceManager({ filePath: APPEARANCE_SETTINGS_FILE, wallpapersDirectory: WALLPAPERS_DIR })
let coreServer = null
let shuttingDown = false
const COMMAND_TIMEOUT_MS = 120_000
const MAX_COMMAND_OUTPUT = 1024 * 1024
const MAX_USER_MESSAGE_CHARS = 64_000
const taskManager = createTaskManager({ filePath: TASK_STATE_FILE })
const memoryStore = createMemoryStore({ filePath: MEMORIES_FILE, getSettings: () => agentSettings })
const skillManager = createSkillManager({ filePath: SKILL_SETTINGS_FILE, globalDirectory: GLOBAL_SKILLS_DIR, bundledDirectory: BUNDLED_SKILLS_DIR, getRoots: () => roots })
const runtimeLogger = createRuntimeLogger({ filePath: RUNTIME_LOG_FILE })
const toolApprovalManager = createToolApprovalManager({ logger: runtimeLogger })
const hookManager = createHookManager({ filePath: HOOKS_FILE, getRoots: () => roots, logger: runtimeLogger })
let toolPolicyEngine
const gitManager = createGitManager({ filePath: GIT_CHECKPOINTS_FILE, getRoots: () => roots, logger: runtimeLogger, runHooks: (event, context) => hookManager.run(event, context) })
const documentManager = createDocumentManager({ filePath: DOCUMENTS_FILE })
const documentTemplateManager = createDocumentTemplateManager({ filePath: DOCUMENT_TEMPLATES_FILE, directory: DOCUMENT_TEMPLATES_DIR, inspectTemplate })
const reportSpecManager = createReportSpecManager({ directory: REPORT_SPECS_DIR })
const contextCompiler = createContextCompiler({ getSettings: () => agentSettings, getTaskState: rootId => taskManager.snapshot(rootId), recallMemory: (query, options) => memoryStore.recall(query, options), listSkills: () => skillManager.list(), logger: runtimeLogger })
const oracleManager = createOracleConnectionsManager({ getSettings: () => databaseSettings, logger: runtimeLogger })
const serviceConnectorManager = createServiceConnectorManager({ directory: CONNECTORS_DIR, getSettings: () => serviceSettings, logger: runtimeLogger })
const structuredDataManager = createStructuredDataManager({ resolveFile: (rootId, relativePath) => resolveWorkspacePath(rootId, relativePath) })
const evidenceGraphManager = createEvidenceGraphManager({ getRoot: rootId => getRoot(rootId) })

function result(data) { return { ok: true, data } }
function failure(code, message, details) { return { ok: false, error: { code, message, ...(details ? { details } : {}) } } }

async function findDocxPython() {
  const candidates = [process.env.DASHOU_DOCX_PYTHON, process.env.DASHOU_PYTHON, process.platform === 'win32' ? 'python' : 'python3', 'python'].filter(Boolean)
  return candidates[0]
}

async function runDocxExporter(argumentsList, timeoutMs = 120_000, signal = null) {
  if (signal?.aborted) throw Object.assign(new Error('Word 导出已取消。'), { code: 'ABORTED' })
  const python = await findDocxPython()
  if (signal?.aborted) throw Object.assign(new Error('Word 导出已取消。'), { code: 'ABORTED' })
  return new Promise((resolve, reject) => {
    const child = spawn(python, [DOCX_EXPORTER, ...argumentsList], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
        PYTHONPATH: [DOCX_PYTHON_PACKAGES, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter)
      }
    })
    let stdout = '', stderr = '', settled = false
    const cleanup = () => signal?.removeEventListener('abort', onAbort)
    const finishError = error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      cleanup()
      try { child.kill() } catch {}
      reject(error)
    }
    const onAbort = () => finishError(Object.assign(new Error('Word 导出已取消。'), { code: 'ABORTED' }))
    const timer = setTimeout(() => finishError(Object.assign(new Error('Word 导出执行超时。'), { code: 'DOCX_EXPORT_TIMEOUT' })), timeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout.on('data', chunk => { stdout += String(chunk); if (stdout.length > 2 * 1024 * 1024) stdout = stdout.slice(-2 * 1024 * 1024) })
    child.stderr.on('data', chunk => { stderr += String(chunk); if (stderr.length > 32_000) stderr = stderr.slice(-32_000) })
    child.once('error', error => finishError(Object.assign(new Error(`无法启动 Word 导出 Python：${error.message}`), { code: 'DOCX_PYTHON_NOT_FOUND' })))
    child.once('close', code => {
      if (settled) return
      settled = true; clearTimeout(timer); cleanup()
      let payload = null
      try { payload = JSON.parse(stdout.trim()) } catch {}
      if (code !== 0 || !payload?.ok) {
        const message = payload?.error || stderr.trim() || `Word 导出失败（退出码 ${code}）。`
        const dependencyMissing = /DOCX_DEPENDENCY_MISSING|python-docx/i.test(message)
        reject(Object.assign(new Error(dependencyMissing ? 'Word 导出依赖缺失。请运行：python -m pip install -r services/requirements-docx.txt' : message), { code: dependencyMissing ? 'DOCX_DEPENDENCY_MISSING' : 'DOCX_EXPORT_FAILED' }))
      } else resolve(payload)
    })
  })
}

async function readDocxContent(filePath, { maxChars = 30_000, offset = 0, signal = null } = {}) {
  if (signal?.aborted) throw Object.assign(new Error('Word 读取已取消。'), { code: 'ABORTED' })
  const python = await findDocxPython()
  if (signal?.aborted) throw Object.assign(new Error('Word 读取已取消。'), { code: 'ABORTED' })
  return new Promise((resolve, reject) => {
    const child = spawn(python, [DOCX_READER, filePath, '--max-chars', String(maxChars), '--offset', String(offset)], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', PYTHONPATH: [DOCX_PYTHON_PACKAGES, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) }
    })
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    let stdout = '', stderr = '', settled = false
    const finish = (error, data) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (error) reject(error); else resolve(data)
    }
    const onAbort = () => { try { child.kill() } catch {}; finish(Object.assign(new Error('Word 读取已取消。'), { code: 'ABORTED' })) }
    const timer = setTimeout(() => { child.kill(); finish(Object.assign(new Error('Word 读取执行超时。'), { code: 'DOCX_READ_TIMEOUT' })) }, 30_000)
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout.on('data', chunk => {
      stdout += chunk
      if (stdout.length > 2 * 1024 * 1024) { child.kill(); finish(Object.assign(new Error('Word 读取结果超过安全上限。'), { code: 'DOCX_READ_TOO_LARGE' })) }
    })
    child.stderr.on('data', chunk => { stderr = `${stderr}${chunk}`.slice(-32_000) })
    child.once('error', error => finish(Object.assign(new Error(`无法启动 Word 读取 Python：${error.message}`), { code: 'DOCX_PYTHON_NOT_FOUND' })))
    child.once('close', code => {
      if (settled) return
      let payload = null
      try { payload = JSON.parse(stdout.trim()) } catch {}
      if (code !== 0 || !payload?.ok) {
        const message = payload?.error || stderr.trim() || `Word 读取失败（退出码 ${code}）。`
        const dependencyMissing = /DOCX_DEPENDENCY_MISSING|python-docx/i.test(message)
        finish(Object.assign(new Error(dependencyMissing ? 'Word 读取依赖缺失。请安装 services/requirements-docx.txt 中的依赖。' : message), { code: dependencyMissing ? 'DOCX_DEPENDENCY_MISSING' : 'DOCX_READ_FAILED' }))
      } else finish(null, payload.data)
    })
  })
}

async function inspectTemplate(templatePath) { return runDocxExporter(['inspect', '--template', templatePath], 30_000) }

async function loadRoots() {
  try {
    const raw = await fs.readFile(ROOTS_FILE, 'utf8')
    const parsed = JSON.parse(raw)
    roots = Array.isArray(parsed) ? parsed.map(root => ({ ...root, permissions: root.kind === 'project' ? ['read', 'write'] : ['read'] })) : []
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('Unable to load workspace roots:', error.message)
    roots = []
  }
}

async function loadAgentSettings() {
  try {
    const raw = await fs.readFile(SETTINGS_FILE, 'utf8')
    const parsed = JSON.parse(raw)
    Object.assign(agentSettings, modelLimits(parsed))
    agentSettings = { ...agentSettings, authMode: normalizeAuthMode(parsed.authMode), baseUrl: parsed.baseUrl || '', apiKey: parsed.apiKey || '', model: parsed.model || '', maxToolRounds: Number(parsed.maxToolRounds) || 20, maxTotalRounds: Number(parsed.maxTotalRounds) || 200, maxNoProgressRounds: Number(parsed.maxNoProgressRounds) || 5, maxRepeatedToolRounds: Number(parsed.maxRepeatedToolRounds) || 3, maxRunMinutes: Number(parsed.maxRunMinutes) || 30, approvalMode: ['manual', 'auto', 'sandbox'].includes(parsed.approvalMode) ? parsed.approvalMode : 'manual', memoryEnabled: parsed.memoryEnabled !== false }
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('Unable to load agent settings:', error.message)
  }
  agentSettings.baseUrl = process.env.DASHOU_LLM_BASE_URL || agentSettings.baseUrl
  agentSettings.apiKey = process.env.DASHOU_LLM_API_KEY || agentSettings.apiKey
  agentSettings.model = process.env.DASHOU_LLM_MODEL || agentSettings.model
  agentSettings.authMode = normalizeAuthMode(process.env.DASHOU_LLM_AUTH_MODE || agentSettings.authMode)
  agentSettings.maxToolRounds = Math.max(1, Math.min(Number(process.env.DASHOU_MAX_TOOL_ROUNDS || agentSettings.maxToolRounds) || 20, 50))
  agentSettings.maxTotalRounds = Math.max(agentSettings.maxToolRounds, Math.min(Number(process.env.DASHOU_MAX_TOTAL_ROUNDS || agentSettings.maxTotalRounds) || 200, 500))
  agentSettings.maxNoProgressRounds = Math.max(1, Math.min(Number(process.env.DASHOU_MAX_NO_PROGRESS_ROUNDS || agentSettings.maxNoProgressRounds) || 5, 20))
  agentSettings.maxRepeatedToolRounds = Math.max(2, Math.min(Number(process.env.DASHOU_MAX_REPEATED_TOOL_ROUNDS || agentSettings.maxRepeatedToolRounds) || 3, 10))
  agentSettings.maxRunMinutes = Math.max(1, Math.min(Number(process.env.DASHOU_MAX_RUN_MINUTES || agentSettings.maxRunMinutes) || 30, 240))
  agentSettings.approvalMode = ['manual', 'auto', 'sandbox'].includes(process.env.DASHOU_APPROVAL_MODE) ? process.env.DASHOU_APPROVAL_MODE : agentSettings.approvalMode
}

async function saveAgentSettings() {
  await writePrivateFile(SETTINGS_FILE, JSON.stringify(agentSettings, null, 2))
}

async function loadDatabaseSettings() {
  try { databaseSettings = migrateOracleSettings(JSON.parse(await fs.readFile(DATABASE_SETTINGS_FILE, 'utf8')), databaseSettings) }
  catch (error) { if (error.code !== 'ENOENT') console.warn('Unable to load Oracle settings:', error.message) }
  if (process.env.DASHOU_ORACLE_HOST || process.env.DASHOU_ORACLE_SERVICE || process.env.DASHOU_ORACLE_USER) {
    databaseSettings = migrateOracleSettings({
      enabled: process.env.DASHOU_ORACLE_ENABLED === undefined ? true : process.env.DASHOU_ORACLE_ENABLED === '1',
      host: process.env.DASHOU_ORACLE_HOST,
      port: process.env.DASHOU_ORACLE_PORT || 1521,
      serviceName: process.env.DASHOU_ORACLE_SERVICE,
      user: process.env.DASHOU_ORACLE_USER,
      password: process.env.DASHOU_ORACLE_PASSWORD,
      allowedSchemas: process.env.DASHOU_ORACLE_SCHEMAS
    }, databaseSettings)
  }
}

async function updateDatabaseSettings(input = {}) {
  try { databaseSettings = migrateOracleSettings(input, databaseSettings) }
  catch (error) { return failure(error.code || 'INVALID_ORACLE_CONFIG', error.message) }
  await writePrivateFile(DATABASE_SETTINGS_FILE, JSON.stringify(databaseSettings, null, 2))
  return result(publicOracleSettings(databaseSettings))
}

async function loadServiceSettings() {
  await serviceConnectorManager.load()
  try { serviceSettings = serviceConnectorManager.normalizeSettings(JSON.parse(await fs.readFile(SERVICE_SETTINGS_FILE, 'utf8')), serviceSettings) }
  catch (error) { if (error.code !== 'ENOENT') console.warn('Unable to load service connector settings:', error.message) }
  const baseUrl = process.env.DASHOU_BATWEB_BASE_URL
  const accessToken = process.env.DASHOU_BATWEB_ACCESS_TOKEN
  const allowInsecureHttp = process.env.DASHOU_BATWEB_ALLOW_INSECURE_HTTP === '1'
  if (baseUrl || accessToken) {
    const existing = serviceSettings.connections.find(item => item.id === 'batweb') || { id: 'batweb' }
    serviceSettings = serviceConnectorManager.normalizeSettings({ connections: [{ ...existing, enabled: true, baseUrl: baseUrl || existing.baseUrl, accessToken: accessToken || existing.accessToken, allowInsecureHttp: allowInsecureHttp || existing.allowInsecureHttp }] }, serviceSettings)
  }
}

async function updateServiceSettings(input = {}) {
  serviceSettings = serviceConnectorManager.normalizeSettings(input, serviceSettings)
  await writePrivateFile(SERVICE_SETTINGS_FILE, JSON.stringify(serviceSettings, null, 2))
  return result(serviceConnectorManager.status())
}

function publicAgentSettings() {
  return { ...modelLimits(agentSettings), authMode: normalizeAuthMode(agentSettings.authMode), baseUrl: agentSettings.baseUrl, model: agentSettings.model, hasApiKey: Boolean(agentSettings.apiKey), maxToolRounds: agentSettings.maxToolRounds, maxTotalRounds: agentSettings.maxTotalRounds, maxNoProgressRounds: agentSettings.maxNoProgressRounds, maxRepeatedToolRounds: agentSettings.maxRepeatedToolRounds, maxRunMinutes: agentSettings.maxRunMinutes, approvalMode: agentSettings.approvalMode, sandbox: commandSandbox.status(), memoryEnabled: agentSettings.memoryEnabled, configured: isModelConfigured(agentSettings) }
}

async function updateAgentSettings(input = {}) {
  for (const [key, min, max] of [['maxContextTokens', 16000, 2000000], ['modelTimeoutSeconds', 30, 3600]]) {
    if (input[key] !== undefined && (!Number.isInteger(input[key]) || input[key] < min || input[key] > max)) return failure('INVALID_INPUT', `${key} 必须是 ${min} 到 ${max} 之间的整数。`)
  }
  const limits = modelLimits({ ...agentSettings, ...input })
  const baseUrl = typeof input.baseUrl === 'string' ? input.baseUrl.trim() : agentSettings.baseUrl
  const model = typeof input.model === 'string' ? input.model.trim() : agentSettings.model
  const authMode = input.authMode === undefined ? normalizeAuthMode(agentSettings.authMode) : normalizeAuthMode(input.authMode)
  const maxToolRounds = input.maxToolRounds === undefined ? agentSettings.maxToolRounds : Math.max(1, Math.min(Number(input.maxToolRounds) || 0, 50))
  const maxTotalRounds = input.maxTotalRounds === undefined ? agentSettings.maxTotalRounds : Math.max(maxToolRounds, Math.min(Number(input.maxTotalRounds) || 0, 500))
  const maxNoProgressRounds = input.maxNoProgressRounds === undefined ? agentSettings.maxNoProgressRounds : Math.max(1, Math.min(Number(input.maxNoProgressRounds) || 0, 20))
  const maxRepeatedToolRounds = input.maxRepeatedToolRounds === undefined ? agentSettings.maxRepeatedToolRounds : Math.max(2, Math.min(Number(input.maxRepeatedToolRounds) || 0, 10))
  const maxRunMinutes = input.maxRunMinutes === undefined ? agentSettings.maxRunMinutes : Math.max(1, Math.min(Number(input.maxRunMinutes) || 0, 240))
  const approvalMode = input.approvalMode === undefined ? agentSettings.approvalMode : input.approvalMode
  const memoryEnabled = input.memoryEnabled === undefined ? agentSettings.memoryEnabled : Boolean(input.memoryEnabled)
  if (baseUrl && !/^https?:\/\//i.test(baseUrl)) return failure('INVALID_INPUT', 'Base URL 必须以 http:// 或 https:// 开头。')
  if (!maxToolRounds) return failure('INVALID_INPUT', '工具调用轮次必须在 1 到 50 之间。')
  if (!maxTotalRounds) return failure('INVALID_INPUT', '总工具轮次必须在检查点间隔到 500 之间。')
  if (!maxNoProgressRounds || !maxRepeatedToolRounds || !maxRunMinutes) return failure('INVALID_INPUT', 'Agent 运行预算设置无效。')
  if (!['manual', 'auto', 'sandbox'].includes(approvalMode)) return failure('INVALID_INPUT', '审核模式必须是 manual、auto 或 sandbox。')
  if (approvalMode === 'sandbox' && !commandSandbox.status().available) return failure('SANDBOX_UNAVAILABLE', commandSandbox.status().reason || 'Bubblewrap 沙箱不可用。')
  agentSettings = { ...agentSettings, ...limits, authMode, baseUrl, model, maxToolRounds, maxTotalRounds, maxNoProgressRounds, maxRepeatedToolRounds, maxRunMinutes, approvalMode, memoryEnabled, ...(typeof input.apiKey === 'string' && input.apiKey.trim() ? { apiKey: input.apiKey.trim() } : {}) }
  await saveAgentSettings()
  return result(publicAgentSettings())
}

async function updateAppearanceSettings(input = {}) {
  if (input.scope === 'project') {
    const root = getRoot(input.rootId)
    if (!root || root.kind !== 'project') return failure('INVALID_APPEARANCE', '项目外观只能绑定已经添加的项目目录。')
  }
  return result(await appearanceManager.update(input))
}

async function saveRoots() {
  await writePrivateFile(ROOTS_FILE, JSON.stringify(roots, null, 2))
}

async function loadPendingChanges() {
  try {
    const raw = await fs.readFile(CHANGES_FILE, 'utf8')
    const parsed = JSON.parse(raw)
    pendingChanges = Array.isArray(parsed) ? parsed : []
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('Unable to load pending changes:', error.message)
    pendingChanges = []
  }
}

async function savePendingChanges() {
  await writePrivateFile(CHANGES_FILE, JSON.stringify(pendingChanges, null, 2))
}

async function loadCommands() {
  try {
    const raw = await fs.readFile(COMMANDS_FILE, 'utf8')
    const parsed = JSON.parse(raw)
    commands = Array.isArray(parsed) ? parsed.map(command => command.status === 'running' ? { ...command, status: 'interrupted', endedAt: new Date().toISOString(), note: '应用重启时命令仍在运行。' } : command) : []
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('Unable to load command records:', error.message)
    commands = []
  }
}

async function saveCommands() {
  await writePrivateFile(COMMANDS_FILE, JSON.stringify(commands, null, 2))
}

function publicRoot(root) {
  return { id: root.id, path: root.path, label: root.label, kind: root.kind, permissions: root.permissions, createdAt: root.createdAt }
}

function getRoot(rootId) {
  return roots.find(root => root.id === rootId) || null
}

function taskStateForClient(rootId, historyChars = 32_000) {
  const state = taskManager.snapshot(rootId)
  const limited = limitHistory(state.history, historyChars)
  return { ...state, history: limited.history, historyFoldedCount: limited.foldedCount, historyCharBudget: limited.budget }
}

function isInside(parent, candidate) {
  const relative = path.relative(parent, candidate)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

async function resolveWorkspacePath(rootId, relativePath, { mustExist = true } = {}) {
  const root = getRoot(rootId)
  if (!root) return failure('ROOT_NOT_FOUND', '资源根目录不存在。')
  if (!root.permissions.includes('read')) return failure('PERMISSION_DENIED', '该资源根目录没有读取权限。')
  if (typeof relativePath !== 'string') return failure('INVALID_INPUT', 'path 必须是字符串。')
  if (path.isAbsolute(relativePath)) return failure('PATH_OUTSIDE_ROOT', '只接受相对于资源根目录的路径。')

  const rootRealPath = await fs.realpath(root.path).catch(() => null)
  if (!rootRealPath) return failure('ROOT_NOT_FOUND', '资源根目录已不存在或不可访问。')
  const requestedPath = path.resolve(rootRealPath, relativePath || '.')
  if (!isInside(rootRealPath, requestedPath)) return failure('PATH_OUTSIDE_ROOT', '请求路径超出了资源根目录。')

  if (!mustExist) return result({ root, rootRealPath, filePath: requestedPath })
  const realPath = await fs.realpath(requestedPath).catch(() => null)
  if (!realPath) return failure('NOT_FOUND', '文件或目录不存在。')
  if (!isInside(rootRealPath, realPath)) return failure('PATH_OUTSIDE_ROOT', '解析后的路径超出了资源根目录。')
  return result({ root, rootRealPath, filePath: realPath })
}

async function resolveWritablePath(rootId, relativePath) {
  const root = getRoot(rootId)
  if (!root) return failure('ROOT_NOT_FOUND', '资源根目录不存在。')
  if (root.kind !== 'project') return failure('PERMISSION_DENIED', '只有项目代码目录允许写入文件。')
  if (typeof relativePath !== 'string' || !relativePath.trim()) return failure('INVALID_INPUT', 'path 必须是非空相对路径。')
  if (path.isAbsolute(relativePath)) return failure('PATH_OUTSIDE_ROOT', '只接受相对于项目根目录的路径。')
  const rootRealPath = await fs.realpath(root.path).catch(() => null)
  if (!rootRealPath) return failure('ROOT_NOT_FOUND', '项目根目录已不存在或不可访问。')
  const targetPath = path.resolve(rootRealPath, relativePath)
  if (!isInside(rootRealPath, targetPath)) return failure('PATH_OUTSIDE_ROOT', '请求路径超出了项目根目录。')
  const parentPath = path.dirname(targetPath)
  const parentRealPath = await fs.realpath(parentPath).catch(() => null)
  if (!parentRealPath) return failure('NOT_FOUND', '目标文件的父目录不存在。')
  if (!isInside(rootRealPath, parentRealPath)) return failure('PATH_OUTSIDE_ROOT', '目标文件的父目录超出了项目根目录。')
  const existingRealPath = await fs.realpath(targetPath).catch(() => null)
  if (existingRealPath && !isInside(rootRealPath, existingRealPath)) return failure('PATH_OUTSIDE_ROOT', '目标文件的真实路径超出了项目根目录。')
  return result({ root, rootRealPath, filePath: existingRealPath || targetPath })
}

async function resolveProjectRoot(rootId) {
  const root = getRoot(rootId)
  if (!root) return failure('ROOT_NOT_FOUND', '资源根目录不存在。')
  if (root.kind !== 'project') return failure('PERMISSION_DENIED', '命令只能在项目代码目录中执行。')
  const rootRealPath = await fs.realpath(root.path).catch(() => null)
  if (!rootRealPath) return failure('ROOT_NOT_FOUND', '项目根目录已不存在或不可访问。')
  return result({ root, rootRealPath })
}

function isBinary(buffer) {
  const sample = buffer.subarray(0, Math.min(buffer.length, 8192))
  return sample.includes(0)
}

async function listDirectory(input = {}) {
  const depth = Math.max(0, Math.min(Number(input.depth ?? 1) || 0, 4))
  const resolved = await resolveWorkspacePath(input.rootId, input.path || '')
  if (!resolved.ok) return resolved
  const stat = await fs.stat(resolved.data.filePath).catch(() => null)
  if (!stat?.isDirectory()) return failure('NOT_A_DIRECTORY', '请求路径不是目录。')

  let visitedEntries = 0
  async function visit(directory, level) {
    const entries = await fs.readdir(directory, { withFileTypes: true })
    const output = []
    for (const entry of entries.sort((a, b) => {
      const typeRank = entry => entry.isDirectory() ? 0 : entry.isSymbolicLink() ? 2 : 1
      return typeRank(a) - typeRank(b) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
    })) {
      if (visitedEntries >= MAX_DIRECTORY_ENTRIES) break
      visitedEntries += 1
      const absolute = path.join(directory, entry.name)
      const relative = path.relative(resolved.data.rootRealPath, absolute).split(path.sep).join('/')
      const item = { name: entry.name, path: relative, type: entry.isDirectory() ? 'directory' : entry.isSymbolicLink() ? 'symlink' : 'file' }
      if (entry.isDirectory() && level < depth && !IGNORED_DIRECTORIES.has(entry.name)) item.children = await visit(absolute, level + 1)
      output.push(item)
    }
    return output
  }

  try { return result(await visit(resolved.data.filePath, 0)) } catch (error) { return failure('INTERNAL_ERROR', '无法读取目录。', error.message) }
}

async function listMarkdownFiles(input = {}) {
  const maxDepth = Math.max(0, Math.min(Number(input.maxDepth ?? 8) || 0, 12))
  const maxResults = Math.max(1, Math.min(Number(input.maxResults ?? 500) || 1, 1_000))
  const resolved = await resolveWorkspacePath(input.rootId, input.path || '')
  if (!resolved.ok) return resolved
  const stat = await fs.stat(resolved.data.filePath).catch(() => null)
  if (!stat?.isDirectory()) return failure('NOT_A_DIRECTORY', '请求路径不是目录。')

  const files = []
  let scannedEntries = 0
  let truncated = false
  async function visit(directory, level) {
    if (truncated) return
    const handle = await fs.opendir(directory)
    for await (const entry of handle) {
      scannedEntries += 1
      if (scannedEntries > MAX_MARKDOWN_SCAN_ENTRIES) { truncated = true; return }
      if (entry.isSymbolicLink()) continue
      const absolute = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        if (level < maxDepth && !entry.name.startsWith('.') && !WORKBENCH_IGNORED_DIRECTORIES.has(entry.name)) {
          await visit(absolute, level + 1)
        }
        if (truncated) return
        continue
      }
      if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue
      const relative = path.relative(resolved.data.rootRealPath, absolute).split(path.sep).join('/')
      files.push({ name: entry.name, path: relative, type: 'file' })
      if (files.length > maxResults) { truncated = true; return }
    }
  }

  try {
    await visit(resolved.data.filePath, 0)
    files.sort((left, right) => left.path.localeCompare(right.path, undefined, { numeric: true, sensitivity: 'base' }))
    return result({ files: files.slice(0, maxResults), truncated, maxResults, maxDepth, scannedEntries })
  } catch (error) {
    return failure('INTERNAL_ERROR', '无法读取 Markdown 文件列表。', error.message)
  }
}

async function readFile(input = {}) {
  const maxChars = Math.max(1_000, Math.min(Number(input.maxChars || 8_000), 8_000))
  const offset = Math.max(0, Math.floor(Number(input.offset) || 0))
  const resolved = await resolveWorkspacePath(input.rootId, input.path)
  if (!resolved.ok) return resolved
  const stat = await fs.stat(resolved.data.filePath).catch(() => null)
  if (!stat?.isFile()) return failure('NOT_A_FILE', '请求路径不是文件。')
  if (stat.size > MAX_FILE_BYTES) return failure('FILE_TOO_LARGE', `文件超过 ${MAX_FILE_BYTES} 字节上限。`)
  try {
    const buffer = await fs.readFile(resolved.data.filePath)
    if (isBinary(buffer)) return failure('BINARY_FILE', '该文件看起来是二进制文件，无法作为文本读取。')
    const text = buffer.toString('utf8')
    if (offset > text.length) return failure('INVALID_OFFSET', `offset 超过文件字符数 ${text.length}。`)
    const content = text.slice(offset, offset + maxChars)
    const nextOffset = offset + content.length
    return result({ path: input.path, content, offset, nextOffset: nextOffset < text.length ? nextOffset : null, totalChars: text.length, returnedChars: content.length, truncated: nextOffset < text.length, size: buffer.length })
  } catch (error) { return failure('INTERNAL_ERROR', '无法读取文件。', error.message) }
}

async function searchText(input = {}) {
  const query = typeof input.query === 'string' ? input.query.trim() : ''
  if (!query) return failure('INVALID_INPUT', 'query 不能为空。')
  const maxResults = Math.max(1, Math.min(Number(input.maxResults || 50), 200))
  const resolved = await resolveWorkspacePath(input.rootId, input.path || '')
  if (!resolved.ok) return resolved
  const rootStat = await fs.stat(resolved.data.filePath).catch(() => null)
  if (!rootStat?.isDirectory()) return failure('NOT_A_DIRECTORY', '搜索起点必须是目录。')
  const matches = []

  async function visit(directory, level) {
    if (matches.length >= maxResults || level > 8) return
    const entries = await fs.readdir(directory, { withFileTypes: true })
    for (const entry of entries) {
      if (matches.length >= maxResults) return
      if (entry.isSymbolicLink()) continue
      const absolute = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        if (!IGNORED_DIRECTORIES.has(entry.name)) await visit(absolute, level + 1)
        continue
      }
      if (!entry.isFile()) continue
      if (sensitivePath(path.relative(resolved.data.rootRealPath, absolute))) continue
      const stat = await fs.stat(absolute)
      if (stat.size > MAX_FILE_BYTES) continue
      const buffer = await fs.readFile(absolute)
      if (isBinary(buffer)) continue
      const lines = buffer.toString('utf8').split(/\r?\n/)
      for (let index = 0; index < lines.length && matches.length < maxResults; index++) {
        if (lines[index].includes(query)) matches.push({ path: path.relative(resolved.data.rootRealPath, absolute).split(path.sep).join('/'), line: index + 1, text: lines[index].slice(0, 500) })
      }
    }
  }

  try { await visit(resolved.data.filePath, 0); return result(matches) } catch (error) { return failure('INTERNAL_ERROR', '文本搜索失败。', error.message) }
}

async function inspectProject(rootId) {
  const resolved = await resolveProjectRoot(rootId)
  if (!resolved.ok) return resolved
  try {
    const entries = await fs.readdir(resolved.data.rootRealPath, { withFileTypes: true })
    const packagePath = path.join(resolved.data.rootRealPath, 'package.json')
    let packageInfo = null
    try {
      const pkg = JSON.parse(await fs.readFile(packagePath, 'utf8'))
      packageInfo = { name: pkg.name || '', version: pkg.version || '', scripts: pkg.scripts || {}, dependencies: Object.keys(pkg.dependencies || {}), devDependencies: Object.keys(pkg.devDependencies || {}) }
    } catch {}
    const profile = {
      rootId,
      rootName: path.basename(resolved.data.rootRealPath),
      topLevel: entries.filter(entry => !IGNORED_DIRECTORIES.has(entry.name)).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 80).map(entry => ({ name: entry.name, type: entry.isDirectory() ? 'directory' : 'file' })),
      package: packageInfo,
      hasGit: entries.some(entry => entry.name === '.git' && entry.isDirectory())
    }
    return result(await taskManager.setProjectProfile(rootId, profile))
  } catch (error) { return failure('INTERNAL_ERROR', '无法生成项目画像。', error.message) }
}

async function createRoot(input = {}) {
  const kind = ['project', 'data', 'docs', 'shared'].includes(input.kind) ? input.kind : null
  if (!kind || typeof input.path !== 'string' || !input.path.trim()) return failure('INVALID_INPUT', '需要有效的目录路径和资源类型。')
  const realPath = await fs.realpath(path.resolve(input.path.trim())).catch(() => null)
  const stat = realPath && await fs.stat(realPath).catch(() => null)
  if (!stat?.isDirectory()) return failure('NOT_A_DIRECTORY', '资源根目录必须是可访问的目录。')
  if (roots.some(root => root.path === realPath)) return failure('INVALID_INPUT', '该目录已作为资源根目录添加。')
  const root = { id: crypto.randomUUID(), path: realPath, label: typeof input.label === 'string' && input.label.trim() ? input.label.trim().slice(0, 80) : path.basename(realPath), kind, permissions: kind === 'project' ? ['read', 'write'] : ['read'], createdAt: new Date().toISOString() }
  roots.push(root)
  await saveRoots()
  return result(publicRoot(root))
}

async function removeRoot(rootId) {
  const index = roots.findIndex(root => root.id === rootId)
  if (index === -1) return failure('ROOT_NOT_FOUND', '资源根目录不存在。')
  const [removed] = roots.splice(index, 1)
  await saveRoots()
  // Removing a root only detaches it from Dashou. Never remove or mutate the
  // directory itself here: project and resource roots may contain user data.
  return result({ ...publicRoot(removed), detached: true, sourceDeleted: false })
}

function publicChange(change) {
  return { ...change }
}

async function reconcileProposalTask(rootId, taskId) {
  if (!rootId || !taskId) return
  const relatedChanges = pendingChanges.filter(item => item.rootId === rootId && item.taskId === taskId)
  const relatedCommands = commands.filter(item => item.rootId === rootId && item.taskId === taskId)
  if (!relatedChanges.length && !relatedCommands.length) return
  const statuses = [...relatedChanges.map(item => item.status), ...relatedCommands.map(item => item.status)]
  const status = deriveProposalTaskStatus(statuses)
  await taskManager.updateTaskStatus(rootId, taskId, status).catch(error => runtimeLogger.log('task', 'proposal_reconcile_failed', { rootId, taskId, status, error: error.message }, { level: 'warning' }))
}

async function backfillLegacyProposalTaskLinks() {
  let changesDirty = false
  let commandsDirty = false
  const touched = new Set()
  for (const record of [...pendingChanges, ...commands]) {
    if (record.taskId || !record.rootId || !record.createdAt) continue
    const candidates = taskManager.snapshot(record.rootId).plan
      .filter(task => task.status === 'needs_approval' && task.createdAt && task.createdAt <= record.createdAt)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    if (!candidates[0]) continue
    record.taskId = candidates[0].id
    touched.add(`${record.rootId}:${record.taskId}`)
    if (pendingChanges.includes(record)) changesDirty = true
    else commandsDirty = true
  }
  if (changesDirty) await savePendingChanges()
  if (commandsDirty) await saveCommands()
  for (const key of touched) {
    const separator = key.indexOf(':')
    await reconcileProposalTask(key.slice(0, separator), key.slice(separator + 1))
  }
}

async function proposeFileChange(input = {}, metadata = {}) {
  if (metadata.signal?.aborted) return failure('ABORTED', 'Agent 运行已取消。')
  if (typeof input.content !== 'string') return failure('INVALID_INPUT', 'content 必须是字符串。')
  if (Buffer.byteLength(input.content, 'utf8') > MAX_FILE_BYTES) return failure('FILE_TOO_LARGE', `提案内容超过 ${MAX_FILE_BYTES} 字节上限。`)
  const resolved = await resolveWritablePath(input.rootId, input.path)
  if (!resolved.ok) return resolved
  if (pendingChanges.some(change => change.status === 'pending' && change.rootId === input.rootId && change.path === input.path)) return failure('CHANGE_ALREADY_PENDING', '该文件已有待审核的修改提案。')
  const stat = await fs.stat(resolved.data.filePath).catch(() => null)
  if (stat && !stat.isFile()) return failure('NOT_A_FILE', '目标路径不是普通文件。')
  if (stat?.size > MAX_FILE_BYTES) return failure('FILE_TOO_LARGE', `现有文件超过 ${MAX_FILE_BYTES} 字节上限。`)
  let beforeContent = ''
  if (stat) {
    const buffer = await fs.readFile(resolved.data.filePath)
    if (isBinary(buffer)) return failure('BINARY_FILE', '不能对二进制文件创建文本修改提案。')
    beforeContent = buffer.toString('utf8')
  }
  if (beforeContent === input.content) return failure('NO_CHANGES', '提案内容与当前文件完全相同。')
  if (metadata.signal?.aborted) return failure('ABORTED', 'Agent 运行已取消。')
  const change = { id: crypto.randomUUID(), rootId: input.rootId, path: input.path.split(path.sep).join('/'), status: 'pending', createdAt: new Date().toISOString(), beforeContent, afterContent: input.content, isNewFile: !stat, taskId: metadata.taskId || null, runId: metadata.runId || null }
  pendingChanges.unshift(change)
  await savePendingChanges()
  return result(publicChange(change))
}

async function writeFile(input = {}, metadata = {}) {
  if (metadata.signal?.aborted) return failure('ABORTED', 'Agent 运行已取消。')
  if (typeof input.content !== 'string') return failure('INVALID_INPUT', 'content 必须是字符串。')
  if (Buffer.byteLength(input.content, 'utf8') > MAX_FILE_BYTES) return failure('FILE_TOO_LARGE', `写入内容超过 ${MAX_FILE_BYTES} 字节上限。`)
  let resolved = await resolveWritablePath(input.rootId, input.path)
  if (!resolved.ok) return resolved
  const stat = await fs.stat(resolved.data.filePath).catch(() => null)
  if (stat && !stat.isFile()) return failure('NOT_A_FILE', '目标路径不是普通文件。')
  if (stat?.size > MAX_FILE_BYTES) return failure('FILE_TOO_LARGE', `现有文件超过 ${MAX_FILE_BYTES} 字节上限。`)
  let beforeContent = ''
  if (stat) {
    const buffer = await fs.readFile(resolved.data.filePath)
    if (isBinary(buffer)) return failure('BINARY_FILE', '不能用文本写入工具覆盖二进制文件。')
    beforeContent = buffer.toString('utf8')
  }
  if (metadata.signal?.aborted) return failure('ABORTED', 'Agent 运行已取消。')
  const hookContext = { rootId: input.rootId, runId: metadata.runId || null, taskId: metadata.taskId || null, path: input.path }
  const beforeHook = await hookManager.run('file.before_write', hookContext)
  if (!beforeHook.ok) return beforeHook
  if (metadata.signal?.aborted) return failure('ABORTED', 'Agent 运行已取消。')
  resolved = await resolveWritablePath(input.rootId, input.path)
  if (!resolved.ok) return resolved
  const postHookStat = await fs.stat(resolved.data.filePath).catch(() => null)
  if (postHookStat && !postHookStat.isFile()) return failure('NOT_A_FILE', '目标路径在写入前不再是普通文件。')
  if (postHookStat?.size > MAX_FILE_BYTES) return failure('FILE_TOO_LARGE', `目标文件在写入前超过 ${MAX_FILE_BYTES} 字节上限。`)
  let postHookContent = ''
  if (postHookStat) {
    const buffer = await fs.readFile(resolved.data.filePath)
    if (isBinary(buffer)) return failure('BINARY_FILE', '目标文件在写入前变成了二进制文件。')
    postHookContent = buffer.toString('utf8')
  }
  if (Boolean(postHookStat) !== Boolean(stat) || postHookContent !== beforeContent) return failure('FILE_CHANGED_DURING_WRITE', '文件在写入前被 Hook 或其他进程修改，请重新读取后再写入。')
  const unchanged = beforeContent === input.content
  if (metadata.signal?.aborted) return failure('ABORTED', 'Agent 运行已取消。')
  if (!unchanged) await fs.writeFile(resolved.data.filePath, input.content, 'utf8')
  const superseded = pendingChanges.filter(change => change.status === 'pending' && change.rootId === input.rootId && change.path === input.path)
  if (superseded.length) {
    for (const change of superseded) { change.status = 'superseded'; change.supersededAt = new Date().toISOString() }
    await savePendingChanges()
    for (const change of superseded) await reconcileProposalTask(change.rootId, change.taskId)
  }
  const saved = result({ rootId: input.rootId, path: input.path.split(path.sep).join('/'), size: Buffer.byteLength(input.content, 'utf8'), isNewFile: !stat, unchanged, taskId: metadata.taskId || null, runId: metadata.runId || null })
  if (!unchanged) await hookManager.run('file.after_write', hookContext)
  return saved
}

function toolFailure(error, fallbackCode) { return failure(error.code || fallbackCode, error.message || '文档操作失败。') }
async function persistDocumentMarkdown(rootId, relativePath, content, metadata) {
  const saved = await writeFile({ rootId, path: relativePath, content }, metadata)
  if (!saved.ok) throw Object.assign(new Error(saved.error.message), { code: saved.error.code })
}
async function createDocument(input = {}, metadata = {}) {
  try { return result(await documentManager.create(input, (relativePath, content) => persistDocumentMarkdown(input.rootId, relativePath, content, metadata))) } catch (error) { return toolFailure(error, 'DOCUMENT_CREATE_FAILED') }
}
async function writeDocumentSection(input = {}, metadata = {}) {
  try { return result(await documentManager.writeSection(input, (relativePath, content) => persistDocumentMarkdown(input.rootId, relativePath, content, metadata))) } catch (error) { return toolFailure(error, 'DOCUMENT_WRITE_FAILED') }
}
async function updateDocumentOutline(input = {}, metadata = {}) {
  try { return result(await documentManager.updateOutline(input, (relativePath, content) => persistDocumentMarkdown(input.rootId, relativePath, content, metadata))) } catch (error) { return toolFailure(error, 'DOCUMENT_OUTLINE_UPDATE_FAILED') }
}
async function reopenDocument(input = {}) {
  try { return result(await documentManager.reopen(input)) } catch (error) { return toolFailure(error, 'DOCUMENT_REOPEN_FAILED') }
}
async function getDocument(input = {}) {
  const document = documentManager.get(input.documentId, input.rootId, true)
  if (!document) return failure('DOCUMENT_NOT_FOUND', '文档不存在或不属于当前项目。')
  if (input.sectionId) document.sections = document.sections.filter(section => section.id === input.sectionId)
  return result(document)
}
async function readDocx(input = {}, metadata = {}) {
  if (!String(input.path || '').toLowerCase().endsWith('.docx')) return failure('INVALID_DOCX_PATH', '只支持 .docx 文件。')
  const resolved = await resolveWorkspacePath(input.rootId, input.path)
  if (!resolved.ok) return resolved
  const stat = await fs.stat(resolved.data.filePath).catch(() => null)
  if (!stat?.isFile()) return failure('NOT_A_FILE', '请求路径不是文件。')
  if (stat.size > 50 * 1024 * 1024) return failure('DOCX_FILE_TOO_LARGE', 'Word 文件不能超过 50 MB。')
  try {
    const data = await readDocxContent(resolved.data.filePath, { maxChars: Math.max(1_000, Math.min(Number(input.maxChars) || 30_000, 100_000)), offset: Math.max(0, Number(input.offset) || 0), signal: metadata.signal })
    return result({ ...data, path: input.path.split(path.sep).join('/'), size: stat.size })
  } catch (error) { return toolFailure(error, 'DOCX_READ_FAILED') }
}
async function setAnalysisMatrix(input = {}) {
  try { return result(await documentManager.setAnalysisMatrix(input)) } catch (error) { return toolFailure(error, 'DOCUMENT_ANALYSIS_MATRIX_FAILED') }
}
async function validateReportFacts(input = {}) {
  try { return result(reportSpecManager.validate(input.specId, input.facts)) } catch (error) { return toolFailure(error, 'REPORT_FACTS_VALIDATION_FAILED') }
}
async function applyReportSpec(input = {}, metadata = {}) {
  try {
    const compiled = reportSpecManager.compile(input.specId, input.facts)
    return result(await documentManager.applyReportSpec(input, compiled, (relativePath, content) => persistDocumentMarkdown(input.rootId, relativePath, content, metadata)))
  } catch (error) { return toolFailure(error, 'REPORT_SPEC_APPLY_FAILED') }
}
async function finalizeDocument(input = {}, metadata = {}) {
  try { return result(await documentManager.finalize(input, (relativePath, content) => persistDocumentMarkdown(input.rootId, relativePath, content, metadata))) } catch (error) { return toolFailure(error, 'DOCUMENT_FINALIZE_FAILED') }
}

async function exportDocumentWord(input = {}, metadata = {}) {
  const document = documentManager.get(input.documentId, input.rootId, true)
  if (!document) return failure('DOCUMENT_NOT_FOUND', '文档不存在或不属于当前项目。')
  if (document.status !== 'finalized') return failure('DOCUMENT_NOT_FINALIZED', '请先完成文档检查并定稿，再导出 Word。')
  if (!String(input.path || '').toLowerCase().endsWith('.docx')) return failure('INVALID_DOCUMENT_PATH', 'Word 导出路径必须使用 .docx 扩展名。')
  const resolved = await resolveWritablePath(input.rootId, input.path)
  if (!resolved.ok) return resolved
  const defaultTemplate = documentTemplateManager.getDefault(input.rootId)
  const templateId = input.templateId || document.reportSpec?.templateId || defaultTemplate?.id
  const template = templateId ? documentTemplateManager.getStored(templateId, input.rootId) : null
  if (!template) return failure('TEMPLATE_NOT_FOUND', '没有可用的 Word 模板，请先添加模板。')
  const root = getRoot(input.rootId)
  await fs.mkdir(DATA_DIR, { recursive: true })
  const inputFile = path.join(DATA_DIR, `docx-export-${crypto.randomUUID()}.json`)
  try {
    await fs.writeFile(inputFile, JSON.stringify({ document, projectRoot: root.path, author: String(input.author || '罗佳').slice(0, 200), date: String(input.date || new Date().toISOString().slice(0, 10)).slice(0, 40) }), 'utf8')
    const exported = await runDocxExporter(['export', '--template', template.storedPath, '--input-json', inputFile, '--output', resolved.data.filePath], 120_000, metadata.signal)
    return result({ rootId: input.rootId, documentId: document.id, path: input.path.split(path.sep).join('/'), size: exported.size, sections: exported.sections, template: { id: template.id, label: template.label }, taskId: metadata.taskId || null, runId: metadata.runId || null })
  } catch (error) { return failure(error.code || 'DOCX_EXPORT_FAILED', error.message) }
  finally { await fs.rm(inputFile, { force: true }).catch(() => {}) }
}

async function requestUserInput(input = {}, metadata = {}) {
  const question = String(input.question || '').trim().slice(0, 2000)
  if (!question) return failure('INVALID_USER_QUESTION', '询问内容不能为空。')
  const allowedKinds = new Set(['clarification', 'choice', 'review_checkpoint', 'authorization'])
  const options = Array.isArray(input.options) ? input.options.slice(0, 5).map(option => ({ label: String(option?.label || '').trim().slice(0, 120), value: String(option?.value || '').trim().slice(0, 500), description: String(option?.description || '').trim().slice(0, 500) })).filter(option => option.label && option.value) : []
  const allowFreeText = input.allowFreeText !== false
  if (!allowFreeText && !options.length) return failure('INVALID_USER_QUESTION', '禁用自由输入时必须提供至少一个选项。')
  return result({ id: crypto.randomUUID(), rootId: input.rootId, taskId: metadata.taskId || null, runId: metadata.runId || null, kind: allowedKinds.has(input.kind) ? input.kind : 'clarification', question, context: String(input.context || '').trim().slice(0, 2000), options, allowFreeText, status: 'pending', createdAt: new Date().toISOString() })
}

async function approveChange(changeId) {
  const change = pendingChanges.find(item => item.id === changeId)
  if (!change) return failure('CHANGE_NOT_FOUND', '修改提案不存在。')
  if (change.status !== 'pending') return failure('CHANGE_NOT_PENDING', '该修改提案已处理。')
  const resolved = await resolveWritablePath(change.rootId, change.path)
  if (!resolved.ok) return resolved
  const current = await fs.readFile(resolved.data.filePath, 'utf8').catch(error => error.code === 'ENOENT' ? '' : null)
  if (current === null) return failure('INTERNAL_ERROR', '无法读取当前文件以验证修改提案。')
  if (current !== change.beforeContent) return failure('CHANGE_CONFLICT', '文件在提案创建后发生变化，请重新生成提案。')
  await fs.writeFile(resolved.data.filePath, change.afterContent, 'utf8')
  change.status = 'applied'
  change.appliedAt = new Date().toISOString()
  await savePendingChanges()
  await reconcileProposalTask(change.rootId, change.taskId)
  return result(publicChange(change))
}

async function rejectChange(changeId) {
  const change = pendingChanges.find(item => item.id === changeId)
  if (!change) return failure('CHANGE_NOT_FOUND', '修改提案不存在。')
  if (change.status !== 'pending') return failure('CHANGE_NOT_PENDING', '该修改提案已处理。')
  change.status = 'rejected'
  change.rejectedAt = new Date().toISOString()
  await savePendingChanges()
  await reconcileProposalTask(change.rootId, change.taskId)
  return result(publicChange(change))
}

function commandRisk(command) {
  if (/\b(rm|rmdir|del|erase|remove-item|format|git\s+(reset|clean|push|commit))\b/i.test(command)) return 'destructive'
  if (/\b(curl|wget|npm\s+(install|publish)|pnpm\s+(add|publish)|yarn\s+(add|publish))\b/i.test(command)) return 'network_or_install'
  return 'execute'
}

function publicCommand(command) { return { ...command } }

const TERMINAL_COMMAND_STATUSES = new Set(['succeeded', 'failed', 'stopped', 'timed_out', 'rejected', 'cancelled', 'interrupted'])

function settleCommandWaiters(record) {
  const waiters = commandResultWaiters.get(record.id)
  if (!waiters?.size) return
  commandResultWaiters.delete(record.id)
  for (const waiter of waiters) {
    if (waiter.signal && waiter.onAbort) waiter.signal.removeEventListener('abort', waiter.onAbort)
    waiter.resolve(result(publicCommand(record)))
  }
}

function waitForCommandResult(record, signal) {
  if (TERMINAL_COMMAND_STATUSES.has(record.status)) return Promise.resolve(result(publicCommand(record)))
  return new Promise((resolve, reject) => {
    const waiters = commandResultWaiters.get(record.id) || new Set()
    const waiter = { resolve, reject, signal, onAbort: null }
    waiter.onAbort = () => {
      waiters.delete(waiter)
      if (!waiters.size) commandResultWaiters.delete(record.id)
      if (record.status === 'pending') {
        record.status = 'cancelled'
        record.cancelledAt = new Date().toISOString()
        saveCommands().then(() => reconcileProposalTask(record.rootId, record.taskId)).catch(() => {})
      } else if (record.status === 'running') {
        record.stopRequested = true
        const child = runningProcesses.get(record.id)
        if (child) terminateProcessTree(child)
      }
      const error = new Error('Agent 运行已取消。')
      error.code = 'ABORTED'
      reject(error)
    }
    waiters.add(waiter)
    commandResultWaiters.set(record.id, waiters)
    if (signal) {
      if (signal.aborted) waiter.onAbort()
      else signal.addEventListener('abort', waiter.onAbort, { once: true })
    }
  })
}

async function proposeCommand(input = {}, metadata = {}) {
  if (metadata.signal?.aborted) return failure('ABORTED', 'Agent 运行已取消。')
  if (typeof input.command !== 'string' || !input.command.trim()) return failure('INVALID_INPUT', 'command 必须是非空字符串。')
  if (input.command.length > 4000) return failure('INVALID_INPUT', 'command 不能超过 4000 个字符。')
  const resolved = await resolveProjectRoot(input.rootId)
  if (!resolved.ok) return resolved
  if (agentSettings.approvalMode === 'sandbox' && !commandSandbox.status().available) return failure('SANDBOX_UNAVAILABLE', commandSandbox.status().reason || 'Bubblewrap 沙箱不可用。')
  if (metadata.signal?.aborted) return failure('ABORTED', 'Agent 运行已取消。')
  const policyDecision = metadata.policyDecision || await toolPolicyEngine.evaluate({ toolName: 'propose_command', args: input, activeRootId: input.rootId, runId: metadata.runId, taskId: metadata.taskId, approvalMode: agentSettings.approvalMode })
  if (policyDecision.decision === 'deny') return failure('TOOL_POLICY_DENIED', policyDecision.reason, { risk: policyDecision.risk, rule: policyDecision.rule })
  const executionMode = agentSettings.approvalMode === 'sandbox' ? 'sandbox' : 'host'
  const record = { id: crypto.randomUUID(), rootId: input.rootId, command: input.command.trim(), risk: policyDecision.risk || commandRisk(input.command), policy: policyDecision, executionMode, sandbox: executionMode === 'sandbox' ? commandSandbox.status() : null, requiresApproval: policyDecision.decision === 'require_approval', status: 'pending', createdAt: new Date().toISOString(), output: '', outputTruncated: false, taskId: metadata.taskId || null, runId: metadata.runId || null }
  commands.unshift(record)
  await saveCommands()
  if (metadata.waitForResult) {
    const waiting = waitForCommandResult(record, metadata.signal)
    if (['auto', 'sandbox'].includes(agentSettings.approvalMode) && !record.requiresApproval) {
      const started = await approveCommand(record.id, { userApproved: false })
      if (!started.ok) {
        if (started.error?.code === 'TOOL_POLICY_APPROVAL_REQUIRED') {
          record.requiresApproval = true
          record.policy = started.error.details?.policy || record.policy
          await saveCommands()
          metadata.onEvent?.({ type: 'approval_required', approval: { kind: 'command', command: publicCommand(record) } })
          await runtimeLogger.log('command', 'approval_required', { id: record.id, rootId: record.rootId, command: record.command, risk: record.risk, policy: record.policy }, { runId: record.runId })
          return waiting
        }
        record.status = 'failed'; record.endedAt = new Date().toISOString(); record.error = started.error?.message || '自动执行命令失败。'
        await saveCommands(); settleCommandWaiters(record)
      }
      if (started.ok) {
        metadata.onEvent?.({ type: 'command_auto_started', command: publicCommand(record) })
        await runtimeLogger.log('command', 'auto_started', { id: record.id, rootId: record.rootId, command: record.command, risk: record.risk, policy: record.policy }, { runId: record.runId })
      }
    } else {
      metadata.onEvent?.({ type: 'approval_required', approval: { kind: 'command', command: publicCommand(record) } })
      await runtimeLogger.log('command', 'approval_required', { id: record.id, rootId: record.rootId, command: record.command, risk: record.risk }, { runId: record.runId })
    }
    return waiting
  }
  return result(publicCommand(record))
}

function appendCommandOutput(record, source, chunk) {
  const collector = commandOutputCollectors.get(record.id)
  if (!collector) return
  const decoded = collector.append(source, chunk)
  record.output = decoded.output
  record.outputTruncated = decoded.truncated
}

function terminateProcessTree(child) {
  if (!child?.pid) return
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' })
    killer.unref()
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      try { child.kill('SIGTERM') } catch {}
    }
  }
}

async function approveCommand(commandId, { userApproved = true } = {}) {
  const record = commands.find(command => command.id === commandId)
  if (!record) return failure('COMMAND_NOT_FOUND', '命令提案不存在。')
  if (record.status !== 'pending') return failure('COMMAND_NOT_PENDING', '该命令提案已处理。')
  if (commandAuthorizations.has(commandId)) return failure('COMMAND_AUTHORIZING', '该命令正在执行安全复核。')
  commandAuthorizations.add(commandId)
  try {
    const resolved = await resolveProjectRoot(record.rootId)
    if (!resolved.ok) return resolved
    const currentPolicy = await toolPolicyEngine.evaluate({ toolName: 'propose_command', args: { rootId: record.rootId, command: record.command }, activeRootId: record.rootId, runId: record.runId, taskId: record.taskId, approvalMode: 'manual' })
    if (record.status !== 'pending') return failure('COMMAND_NOT_PENDING', '命令在安全复核期间已被处理，未执行。')
    if (currentPolicy.decision === 'deny') {
      record.status = 'rejected'
      record.rejectedAt = new Date().toISOString()
      record.error = currentPolicy.reason
      record.policy = currentPolicy
      await saveCommands()
      await reconcileProposalTask(record.rootId, record.taskId)
      settleCommandWaiters(record)
      return failure('TOOL_POLICY_DENIED', currentPolicy.reason, { risk: currentPolicy.risk, rule: currentPolicy.rule })
    }
    if (currentPolicy.decision === 'require_approval' && !userApproved) return failure('TOOL_POLICY_APPROVAL_REQUIRED', currentPolicy.reason, { risk: currentPolicy.risk, rule: currentPolicy.rule, policy: currentPolicy })
    record.policy = currentPolicy
    record.status = 'running'
    record.startedAt = new Date().toISOString()
    record.output = ''
    record.outputEncoding = 'utf-8-or-gb18030'
    commandOutputCollectors.set(record.id, createCommandOutputCollector(MAX_COMMAND_OUTPUT))
    await saveCommands()
    await reconcileProposalTask(record.rootId, record.taskId)
    if (record.stopRequested) {
      commandOutputCollectors.delete(record.id)
      record.status = 'stopped'
      record.endedAt = new Date().toISOString()
      await saveCommands()
      await reconcileProposalTask(record.rootId, record.taskId)
      settleCommandWaiters(record)
      return result(publicCommand(record))
    }
    let child
    try {
      const command = process.platform === 'win32' ? `chcp 65001>nul & ${record.command}` : record.command
      const commandEnv = createCommandEnvironment()
      if (record.executionMode === 'sandbox') {
        const launch = commandSandbox.launch({ command, cwd: resolved.data.rootRealPath, commandEnv })
        record.sandbox = launch.profile
        child = spawn(launch.executable, launch.args, {
          cwd: resolved.data.rootRealPath,
          shell: false,
          detached: true,
          windowsHide: true,
          env: launch.env
        })
      } else {
        child = spawn(command, {
          cwd: resolved.data.rootRealPath,
          shell: process.platform === 'win32' ? true : (process.env.DASHOU_SHELL || '/bin/bash'),
          detached: process.platform !== 'win32',
          windowsHide: true,
          env: commandEnv
        })
      }
    } catch (error) {
      commandOutputCollectors.delete(record.id)
      record.status = 'failed'
      record.endedAt = new Date().toISOString()
      record.error = error.message
      await saveCommands()
      await reconcileProposalTask(record.rootId, record.taskId)
      settleCommandWaiters(record)
      return result(publicCommand(record))
    }
    runningProcesses.set(record.id, child)
    const timer = setTimeout(() => {
      if (record.status === 'running') {
        record.timedOut = true
        record.stopRequested = true
        terminateProcessTree(child)
      }
    }, COMMAND_TIMEOUT_MS)
    child.stdout?.on('data', chunk => appendCommandOutput(record, 'stdout', chunk))
    child.stderr?.on('data', chunk => appendCommandOutput(record, 'stderr', chunk))
    child.on('error', error => { record.error = error.message })
    child.on('close', async (exitCode, signal) => {
      clearTimeout(timer)
      runningProcesses.delete(record.id)
      const finalOutput = commandOutputCollectors.get(record.id)?.snapshot()
      commandOutputCollectors.delete(record.id)
      if (finalOutput) { record.output = finalOutput.output; record.outputTruncated = finalOutput.truncated }
      record.exitCode = exitCode
      record.signal = signal || null
      record.endedAt = new Date().toISOString()
      record.status = record.timedOut ? 'timed_out' : record.stopRequested ? 'stopped' : exitCode === 0 ? 'succeeded' : 'failed'
      await saveCommands().catch(error => console.error('Unable to save command result:', error.message))
      await reconcileProposalTask(record.rootId, record.taskId)
      settleCommandWaiters(record)
    })
    return result(publicCommand(record))
  } finally {
    commandAuthorizations.delete(commandId)
  }
}

async function stopCommand(commandId) {
  const record = commands.find(command => command.id === commandId)
  if (!record) return failure('COMMAND_NOT_FOUND', '命令运行记录不存在。')
  if (record.status !== 'running') return failure('COMMAND_NOT_RUNNING', '该命令当前未在运行。')
  const child = runningProcesses.get(commandId)
  record.stopRequested = true
  if (child) terminateProcessTree(child)
  await saveCommands()
  await reconcileProposalTask(record.rootId, record.taskId)
  return result(publicCommand(record))
}

async function rejectCommand(commandId) {
  const record = commands.find(command => command.id === commandId)
  if (!record) return failure('COMMAND_NOT_FOUND', '命令提案不存在。')
  if (record.status !== 'pending') return failure('COMMAND_NOT_PENDING', '该命令提案已处理。')
  record.status = 'rejected'
  record.rejectedAt = new Date().toISOString()
  await saveCommands()
  await reconcileProposalTask(record.rootId, record.taskId)
  settleCommandWaiters(record)
  return result(publicCommand(record))
}

const toolRegistry = createToolRegistry({
  getRoots: () => roots,
  handlers: {
    list_files: listDirectory,
    read_file: readFile,
    search_text: searchText,
    inspect_tabular_file: inspect => structuredDataManager.inspectTabular(inspect),
    read_tabular_data: input => structuredDataManager.readTabular(input),
    read_xml_records: input => structuredDataManager.inspectXml(input),
    evidence_graph_build: input => evidenceGraphManager.build(input),
    evidence_graph_update: input => evidenceGraphManager.update(input),
    evidence_graph_query: input => evidenceGraphManager.query(input),
    evidence_graph_validate: input => evidenceGraphManager.validate(input),
    write_file: writeFile,
    propose_command: (input, metadata) => proposeCommand(input, { ...metadata, waitForResult: true }),
    get_command_results: async (_input, context) => ({ ok: true, data: commands.filter(command => command.rootId === context.activeRootId).slice(0, 20).map(command => ({ ...publicCommand(command), output: String(command.output || '').slice(0, 8000) })) }),
    git_status: ({ rootId }) => gitManager.status(rootId).then(data => ({ ok: true, data })),
    git_diff: input => gitManager.diff(input.rootId, input).then(data => ({ ok: true, data })),
    git_checkpoint: (input, metadata) => gitManager.createCheckpoint(input.rootId, input.label, metadata).then(data => ({ ok: true, data })),
    oracle_database_info: (input, metadata) => oracleManager.databaseInfo(input, metadata),
    oracle_list_schemas: (input, metadata) => oracleManager.listSchemas(input, metadata),
    oracle_list_objects: (input, metadata) => oracleManager.listObjects(input, metadata),
    oracle_describe_object: (input, metadata) => oracleManager.describeObject(input, metadata),
    oracle_query_rows: (input, metadata) => oracleManager.query(input, metadata),
    oracle_aggregate_rows: (input, metadata) => oracleManager.aggregate(input, metadata),
    create_document: createDocument,
    write_document_section: writeDocumentSection,
    update_document_outline: updateDocumentOutline,
    reopen_document: reopenDocument,
    get_document: getDocument,
    read_docx: readDocx,
    finalize_document: finalizeDocument,
    set_analysis_matrix: setAnalysisMatrix,
    list_report_specs: () => ({ ok: true, data: reportSpecManager.list() }),
    validate_report_facts: validateReportFacts,
    apply_report_spec: applyReportSpec,
    list_document_templates: ({ rootId }) => ({ ok: true, data: { templates: documentTemplateManager.list(rootId), defaultTemplate: documentTemplateManager.getDefault(rootId) } }),
    export_document_word: exportDocumentWord,
    request_user_input: requestUserInput,
    update_plan_step: (input, context) => planLedger.update(context.runId, input),
    use_skill: async ({ skillId }, context) => {
      if (!context.enabledSkillIds.has(skillId)) return failure('SKILL_NOT_AVAILABLE', '该 Skill 不属于当前项目或未启用。')
      const skill = await skillManager.readEnabled(skillId)
      if (!skill) return failure('SKILL_NOT_FOUND', 'Skill 不存在、未启用或无法读取。')
      await runtimeLogger.log('skill', 'loaded', { id: skill.id, name: skill.name, scope: skill.scope }, { runId: context.runId })
      return result({ name: skill.name, scope: skill.scope, instructions: skill.content })
    }
  }
})
toolPolicyEngine = createToolPolicyEngine({ getRoots: () => roots, runPolicyHooks: context => hookManager.runPolicy(context), logger: runtimeLogger, toolRegistry })
const readOnlyAgent = createReadOnlyAgent({ toolRegistry, planLedger, getRoots: () => roots, getSettings: () => agentSettings, isOracleConfigured: () => oracleManager.configured(), getOracleConnections: () => oracleManager.list(), logger: runtimeLogger, runHooks: (event, context) => hookManager.run(event, context), evaluateToolPolicy: input => toolPolicyEngine.evaluate(input), requestToolApproval: (input, metadata) => toolApprovalManager.request({ rootId: input.rootId, runId: input.runId, taskId: input.taskId, toolCallId: input.toolCallId, toolName: input.toolName, arguments: sanitizedArguments(input.toolName, input.args).arguments, policy: input.policyDecision }, metadata) })
const roleRunner = createRoleRunner({ getSettings: () => agentSettings, logger: runtimeLogger, runHooks: (event, context) => hookManager.run(event, context) })
const multiRoleOrchestrator = createMultiRoleOrchestrator({ roleRunner, planLedger, logger: runtimeLogger, maxRevisions: 1, getSettings: () => agentSettings })

async function collectGitReviewEvidence(rootId) {
  try {
    const status = await gitManager.status(rootId)
    if (!status.initialized) return { initialized: false, changes: [] }
    const visibleChanges = status.changes.filter(item => item.path && !protectedPath(item.path) && !sensitivePath(item.path))
    const safePaths = visibleChanges.map(item => item.path).slice(0, 80)
    const [unstaged, staged] = await Promise.all([
      safePaths.length ? gitManager.diff(rootId, { paths: safePaths }).catch(error => ({ error: error.message, diff: '' })) : { diff: '' },
      safePaths.length ? gitManager.diff(rootId, { staged: true, paths: safePaths }).catch(error => ({ error: error.message, diff: '' })) : { diff: '' }
    ])
    const unstagedDiff = String(unstaged.diff || '')
    const stagedDiff = String(staged.diff || '')
    return {
      initialized: true,
      branch: status.branch,
      changes: visibleChanges.slice(0, 200),
      unstagedDiff: unstagedDiff.slice(0, 12_000),
      stagedDiff: stagedDiff.slice(0, 12_000),
      truncated: Boolean(unstaged.truncated || staged.truncated || unstagedDiff.length > 12_000 || stagedDiff.length > 12_000),
      omittedSensitivePaths: status.changes.length - visibleChanges.length,
      omittedDiffPaths: Math.max(0, visibleChanges.length - safePaths.length),
      error: [unstaged.error, staged.error].filter(Boolean).join('; ') || null
    }
  } catch (error) { return { initialized: false, error: error.message, changes: [] } }
}

async function collectReviewEvidence({ activeRootId, trace, baseline, signal }) {
  if (signal?.aborted) throw Object.assign(new Error('Agent 运行已取消。'), { code: 'ABORTED' })
  const currentGit = await collectGitReviewEvidence(activeRootId)
  const toolWrittenPaths = (trace || []).filter(item => ['write_file', 'create_document'].includes(item.name) && item.result?.ok && item.result?.data?.path).map(item => item.result.data.path)
  const gitChangedPaths = (currentGit.changes || []).filter(item => !item.ignored && item.index !== 'D' && item.worktree !== 'D' && !protectedPath(item.path) && !sensitivePath(item.path)).map(item => item.path)
  const allReviewPaths = [...new Set([...toolWrittenPaths, ...gitChangedPaths])]
  const writtenPaths = allReviewPaths.slice(0, 8)
  const writtenFiles = await Promise.all(writtenPaths.map(async filePath => {
    if (signal?.aborted) throw Object.assign(new Error('Agent 运行已取消。'), { code: 'ABORTED' })
    const file = await readFile({ rootId: activeRootId, path: filePath, maxChars: 8_000 })
    return file.ok ? { path: filePath, content: String(file.data.content || '').slice(0, 8_000), truncated: file.data.truncated } : { path: filePath, error: file.error?.message || '无法读取写入结果。' }
  }))
  const commandEntries = (trace || []).filter(item => item.name === 'propose_command')
  const commandSucceeded = item => item.result?.ok && item.result?.data?.status === 'succeeded' && item.result?.data?.exitCode === 0
  const isTestCommand = item => /\b(?:npm|pnpm|yarn)\s+(?:run\s+)?test\b|\bpytest\b|\bpython(?:3(?:\.\d+)?)?\s+-m\s+(?:pytest|unittest)\b|\b(?:vitest|jest|ctest)\b|\bcargo\s+test\b|\bgo\s+test\b|\b(?:mvn|gradle|gradlew)\b[^\r\n]*(?:\btest\b)|\bdotnet\s+test\b/i.test(String(item.result?.data?.command || ''))
  const successfulCommands = commandEntries.filter(commandSucceeded)
  const failedCommands = commandEntries.filter(item => !commandSucceeded(item))
  const testCommands = commandEntries.filter(isTestCommand)
  const limitations = []
  if (!currentGit.initialized && successfulCommands.length) limitations.push('项目未启用 Git；无法自动枚举终端命令造成的全部文件修改。若验收依赖这些修改，Reviewer 应返回 inconclusive。')
  if (allReviewPaths.length > writtenPaths.length) limitations.push(`有 ${allReviewPaths.length - writtenPaths.length} 个变更文件因审核快照数量上限未读取。`)
  if (currentGit.omittedSensitivePaths) limitations.push(`有 ${currentGit.omittedSensitivePaths} 个受保护或敏感路径未发送给 Reviewer。`)
  if (currentGit.omittedDiffPaths) limitations.push(`有 ${currentGit.omittedDiffPaths} 个普通变更路径因 Git diff 路径上限未展开。`)
  if (currentGit.truncated) limitations.push('Git diff 已截断；Reviewer 只能审核当前提供的部分。')
  return {
    git: { before: baseline, after: currentGit },
    commandSummary: { successful: successfulCommands.length, failed: failedCommands.length, testSuccessful: testCommands.filter(commandSucceeded).length, testFailed: testCommands.filter(item => !commandSucceeded(item)).length, lastExitCodes: commandEntries.slice(-12).map(item => item.result?.data?.exitCode ?? null) },
    writtenFiles,
    toolResults: (trace || []).slice(-24).map(item => ({ name: item.name, result: item.result })),
    limitations
  }
}

async function askAgent(input = {}, onEvent = null, signal = null) {
  if (typeof input.message !== 'string' || !input.message.trim()) { const error = new Error('用户消息不能为空。'); error.code = 'INVALID_INPUT'; throw error }
  if (input.message.length > MAX_USER_MESSAGE_CHARS) { const error = new Error(`用户消息不能超过 ${MAX_USER_MESSAGE_CHARS} 个字符。`); error.code = 'MESSAGE_TOO_LARGE'; throw error }
  const activeRoot = getRoot(input.activeRootId)
  if (!activeRoot || activeRoot.kind !== 'project') { const error = new Error('需要选择一个有效的项目代码目录。'); error.code = 'INVALID_ACTIVE_PROJECT'; throw error }
  if (!isModelConfigured(agentSettings)) { const error = new Error(modelConfigurationMessage(agentSettings)); error.code = 'MODEL_NOT_CONFIGURED'; throw error }
  if (signal?.aborted) { const error = new Error('Agent 运行已取消。'); error.code = 'ABORTED'; throw error }
  const runId = crypto.randomUUID()
  let turn = null
  await runtimeLogger.log('run', 'started', { activeRootId: input.activeRootId || null, forceNewGoal: Boolean(input.resetGoal), message: input.message }, { runId })
  try {
    const beforeRunHook = await hookManager.run('run.before', { rootId: input.activeRootId, runId })
    if (!beforeRunHook.ok) throw Object.assign(new Error(beforeRunHook.error.message), { code: beforeRunHook.error.code })
    let resumedInteraction = null
    let decision
    if (input.interactionId) {
      resumedInteraction = await taskManager.resolveInteraction(input.activeRootId, String(input.interactionId), input.message)
      turn = { task: resumedInteraction.task, state: resumedInteraction.state, goalChanged: false }
      decision = { action: 'continue_goal', goalSummary: resumedInteraction.state.goal?.summary || '', taskTitle: resumedInteraction.task.title, taskType: resumedInteraction.task.type || 'work', constraints: [], acceptanceCriteria: [], relevantTaskIds: [resumedInteraction.task.id], reason: 'user_answered_pending_interaction', confidence: 1 }
      onEvent?.({ type: 'context', runId, decision, taskState: resumedInteraction.state })
      await runtimeLogger.log('interaction', 'answered', { interactionId: resumedInteraction.interaction.id, taskId: resumedInteraction.task.id }, { runId })
    } else decision = await contextCompiler.classify(input.message, { forceNewGoal: Boolean(input.resetGoal), runId, activeRootId: input.activeRootId, signal })
    if (decision.action === 'note_only') {
      const recorded = await taskManager.recordNote(input.activeRootId, input.message, decision)
      onEvent?.({ type: 'context', runId, decision, taskState: recorded.state })
      onEvent?.({ type: 'assistant_delta', delta: recorded.answer })
      await runtimeLogger.log('memory', 'project_note_stored', { rootId: input.activeRootId, note: recorded.note }, { runId })
      memoryStore.remember({ text: input.message, rootId: input.activeRootId, kind: recorded.note.kind }).catch(error => runtimeLogger.log('memory', 'store_failed', { error: error.message }, { runId, level: 'warning' }).catch(() => {}))
      await runtimeLogger.log('run', 'finished', { rounds: 0, toolRounds: 0, usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }, noteOnly: true }, { runId })
      await hookManager.run('run.after', { rootId: input.activeRootId, runId, noteOnly: true })
      return { answer: recorded.answer, trace: [], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }, rounds: 0, toolRounds: 0, runId, contextDecision: decision, taskState: recorded.state }
    }
    if (!resumedInteraction) {
      turn = await taskManager.applyCompilation(input.message, decision, input.activeRootId)
      onEvent?.({ type: 'context', runId, decision, taskState: turn.state })
      await runtimeLogger.log('goal', turn.goalChanged ? 'created' : 'continued', { decision, goal: turn.state.goal }, { runId })
      await runtimeLogger.log('task', 'created', { task: turn.task }, { runId })
    }
    let compiledContext = await contextCompiler.build({ message: input.message, activeRootId: input.activeRootId, decision, runId, signal, currentTaskId: resumedInteraction?.task?.id || null })
    const contextHook = await hookManager.run('context.compiled', { rootId: input.activeRootId, runId, taskId: turn.task.id })
    if (!contextHook.ok) throw Object.assign(new Error(contextHook.error.message), { code: contextHook.error.code })
    if (resumedInteraction) compiledContext = { ...compiledContext, currentTask: turn.task, interaction: resumedInteraction.interaction }
    const taskRequest = resumedInteraction ? (turn.task.request || turn.task.title || input.message) : input.message
    compiledContext = {
      ...compiledContext,
      availableTools: toolRegistry.list({ enabledSkills: compiledContext.enabledSkills, activeRootId: input.activeRootId, oracleConfigured: oracleManager.configured(), oracleConnections: oracleManager.list().filter(item => item.configured) }).map(item => ({ name: item.name, description: item.description }))
    }
    const orchestrationMode = resumedInteraction ? (resumedInteraction.task?.orchestration?.mode || 'planned') : selectOrchestrationMode(taskRequest, compiledContext)
    const reviewBaseline = orchestrationMode === 'planned' ? await collectGitReviewEvidence(input.activeRootId) : null
    const response = await multiRoleOrchestrator.run({
      message: taskRequest,
      compiledContext,
      runId,
      taskId: turn.task.id,
      activeRootId: input.activeRootId,
      signal,
      onEvent,
      existingPlan: resumedInteraction?.task?.orchestration?.plan || null,
      existingOrchestration: resumedInteraction?.task?.orchestration || null,
      orchestrationMode,
      onPlanUpdate: (plan, live = {}) => taskManager.updateTaskOrchestration(input.activeRootId, turn.task.id, { mode: 'planned', phase: 'executing', plan, reviews: live.reviews || resumedInteraction?.task?.orchestration?.reviews || [], revisionCount: live.currentRevision ?? resumedInteraction?.task?.orchestration?.revisionCount ?? 0, currentRevision: live.currentRevision ?? resumedInteraction?.task?.orchestration?.currentRevision ?? 0, reviewFeedback: live.reviewFeedback || null, stopReason: null, updatedAt: new Date().toISOString() }),
      execute: ({ compiledContext: executorContext }) => readOnlyAgent.ask({ ...input, compiledContext: executorContext, runId, taskId: turn.task.id, onEvent, signal }),
      collectEvidence: evidenceInput => collectReviewEvidence({ ...evidenceInput, baseline: reviewBaseline })
    })
    const taskState = await taskManager.recordAgentResult(input.activeRootId, { taskId: turn.task.id, answer: response.answer, trace: response.trace, timeline: response.timeline, stopReason: response.stopReason, orchestration: response.orchestration })
    const finalTask = taskState.plan.find(task => task.id === turn.task.id)
    await runtimeLogger.log('task', response.stopReason === 'waiting_user' ? 'waiting_user' : response.stopReason === 'completed' ? 'finished' : 'blocked', { task: finalTask, toolCalls: response.trace.map(item => item.name), orchestration: response.orchestration }, { runId })
    await runtimeLogger.log('run', response.stopReason === 'waiting_user' ? 'waiting_user' : response.stopReason === 'completed' ? 'finished' : 'blocked', { rounds: response.rounds, toolRounds: response.toolRounds, usage: response.usage, answerLength: response.answer.length, stopReason: response.stopReason }, { runId })
    if (response.stopReason === 'completed' && !compiledContext.identityQuery) memoryStore.remember({ text: `任务：${taskRequest}\n结果：${response.answer}`, rootId: input.activeRootId || null }).then(saved => {
      if (saved) runtimeLogger.log('memory', 'stored', { rootId: input.activeRootId || null }, { runId }).catch(() => {})
    }).catch(error => runtimeLogger.log('memory', 'store_failed', { error: error.message }, { runId, level: 'warning' }).catch(() => {}))
    await hookManager.run('run.after', { rootId: input.activeRootId, runId, taskId: turn.task.id, stopReason: response.stopReason })
    return { ...response, runId, contextDecision: decision, taskState }
  } catch (error) {
    if (turn?.task?.id) {
      const failedState = await taskManager.recordAgentFailure(input.activeRootId, turn.task.id, error, { trace: error.agentTrace, timeline: error.agentTimeline }).catch(() => null)
      const failedTask = failedState?.plan?.find(task => task.id === turn.task.id)
      await runtimeLogger.log('task', 'failed', { task: failedTask || { id: turn.task.id }, error: error.message }, { runId, level: 'error' })
    }
    await runtimeLogger.log('run', 'failed', { error: error.message, code: error.code || null }, { runId, level: 'error' })
    await hookManager.run('run.failed', { rootId: input.activeRootId, runId, taskId: turn?.task?.id || null, errorCode: error.code || null }).catch(() => {})
    throw error
  }
}

function enqueueAgent(input, onEvent = null, signal = null) {
  return agentRunQueue.enqueue(input.activeRootId, () => askAgent(input, onEvent, signal))
}

function parseBody(request) {
  return new Promise((resolve, reject) => {
    let body = ''
    request.on('data', chunk => { body += chunk; if (body.length > 1024 * 1024) request.destroy(new Error('Request body too large')) })
    request.on('end', () => { try { resolve(body ? JSON.parse(body) : {}) } catch { reject(new Error('Invalid JSON')) } })
    request.on('error', reject)
  })
}

function readBinaryBody(request, maxBytes = MAX_WALLPAPER_BYTES) {
  return new Promise((resolve, reject) => {
    const declaredLength = Number(request.headers['content-length'] || 0)
    if (declaredLength > maxBytes) return reject(Object.assign(new Error('壁纸文件必须小于 100 MB。'), { code: 'WALLPAPER_TOO_LARGE' }))
    const chunks = []
    let total = 0
    request.on('data', chunk => {
      total += chunk.length
      if (total > maxBytes) {
        reject(Object.assign(new Error('壁纸文件必须小于 100 MB。'), { code: 'WALLPAPER_TOO_LARGE' }))
        request.destroy()
      } else chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks, total)))
    request.on('error', reject)
  })
}

function send(response, status, payload, headers = {}) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers })
  response.end(JSON.stringify(payload))
}

function requestAllowed(request, origin) {
  const token = request.headers['x-dashou-session']
  const requestOrigin = request.headers.origin
  return token === SESSION_TOKEN && (!requestOrigin || requestOrigin === origin)
}

function contentType(file) {
  return { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' }[path.extname(file)] || 'application/octet-stream'
}

async function serveStatic(request, response) {
  const url = new URL(request.url, 'http://local')
  const pathname = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)
  const candidate = path.resolve(DIST_DIR, `.${pathname}`)
  if (!isInside(DIST_DIR, candidate)) return send(response, 403, failure('FORBIDDEN', '无效的静态资源路径。'))
  let filePath = candidate
  try { await fs.access(filePath) } catch { filePath = path.join(DIST_DIR, 'index.html') }
  try {
    const body = await fs.readFile(filePath)
    response.writeHead(200, { 'Content-Type': contentType(filePath), 'Content-Security-Policy': "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'", 'X-Content-Type-Options': 'nosniff' })
    response.end(body)
  } catch { send(response, 503, failure('UI_NOT_BUILT', '找不到前端构建产物。请先运行 npm run build。')) }
}

async function handleWallpaperAsset(request, response, origin, url) {
  const requestOrigin = request.headers.origin
  const token = request.headers['x-dashou-session'] || url.searchParams.get('session')
  if (token !== SESSION_TOKEN || (requestOrigin && requestOrigin !== origin)) return send(response, 401, failure('UNAUTHORIZED', '本地会话无效。'))
  const id = decodeURIComponent(url.pathname.split('/').pop() || '')
  const asset = appearanceManager.resolveAsset(id)
  if (!asset) return send(response, 404, failure('WALLPAPER_NOT_FOUND', '壁纸不存在。'))
  const stat = await fs.stat(asset.path).catch(() => null)
  if (!stat?.isFile()) return send(response, 404, failure('WALLPAPER_NOT_FOUND', '壁纸文件不存在。'))
  const range = /^bytes=(\d*)-(\d*)$/i.exec(String(request.headers.range || ''))
  let start = 0
  let end = stat.size - 1
  if (range) {
    if (!range[1] && range[2]) {
      const suffixLength = Number(range[2])
      start = Number.isSafeInteger(suffixLength) && suffixLength > 0 ? Math.max(0, stat.size - suffixLength) : stat.size
    } else {
      start = range[1] ? Number(range[1]) : 0
      end = range[2] ? Math.min(Number(range[2]), end) : end
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= stat.size) {
      response.writeHead(416, { 'Content-Range': `bytes */${stat.size}` })
      return response.end()
    }
  }
  response.writeHead(range ? 206 : 200, {
    'Content-Type': asset.mime,
    'Content-Length': end - start + 1,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=3600',
    ...(range ? { 'Content-Range': `bytes ${start}-${end}/${stat.size}` } : {}),
    'X-Content-Type-Options': 'nosniff'
  })
  createReadStream(asset.path, { start, end }).pipe(response)
}

async function handleWallpaperUpload(request, response, origin) {
  if (!requestAllowed(request, origin)) return send(response, 401, failure('UNAUTHORIZED', '本地会话无效。'))
  try {
    const buffer = await readBinaryBody(request)
    const encodedName = String(request.headers['x-wallpaper-name'] || '')
    const name = decodeURIComponent(encodedName)
    const asset = await appearanceManager.addAsset({ name, mime: request.headers['content-type'], buffer })
    return send(response, 200, result(asset))
  } catch (error) {
    return send(response, 400, failure(error.code || 'INVALID_WALLPAPER', error.message))
  }
}

async function handleApi(request, response, origin) {
  if (!requestAllowed(request, origin)) return send(response, 401, failure('UNAUTHORIZED', '本地会话无效。'))
  const url = new URL(request.url, origin)
  let payload
  try { payload = request.method === 'GET' ? {} : await parseBody(request) } catch { return send(response, 400, failure('INVALID_INPUT', '请求体必须是 JSON。')) }
  if (request.method === 'POST' && url.pathname === '/api/v1/agent/stream') {
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
    const historyChars = Number(payload.historyChars) || 32_000
    const emit = event => {
      const publicEvent = event.taskState ? { ...event, taskState: taskStateForClient(payload.activeRootId, historyChars) } : event
      if (!response.writableEnded) response.write(`data: ${JSON.stringify(publicEvent)}\n\n`)
    }
    const heartbeat = setInterval(() => { if (!response.writableEnded) response.write(': heartbeat\n\n') }, 15_000)
    const controller = new AbortController()
    let finished = false
    const cancelRun = () => { if (!finished && !controller.signal.aborted) controller.abort(new Error('client disconnected')) }
    request.once('aborted', cancelRun)
    response.once('close', cancelRun)
    try {
      const data = await enqueueAgent(payload, emit, controller.signal)
      emit({ type: 'done', runId: data.runId, contextDecision: data.contextDecision, taskState: data.taskState, usage: data.usage, rounds: data.rounds, toolRounds: data.toolRounds })
    } catch (error) { emit({ type: 'error', code: error.code || 'AGENT_REQUEST_FAILED', message: error.message }) }
    finally {
      finished = true
      clearInterval(heartbeat)
      request.off('aborted', cancelRun)
      response.off('close', cancelRun)
      if (!response.writableEnded) response.end()
    }
    return
  }
  const routes = {
    'GET /api/v1/system/status': async () => result({ pid: process.pid, startedAt: CORE_STARTED_AT, shuttingDown }),
    'POST /api/v1/system/shutdown': async () => {
      const timer = setTimeout(() => {
        shutdown('API').catch(error => {
          console.error('Unable to stop Core through the local API:', error)
          process.exit(1)
        })
      }, 25)
      timer.unref()
      return result({ stopping: true, pid: process.pid })
    },
    'GET /api/v1/workspace/roots': async () => result(roots.map(publicRoot)),
    'POST /api/v1/workspace/roots': () => createRoot(payload),
    'POST /api/v1/workspace/list-directory': () => listDirectory(payload),
    'POST /api/v1/workspace/markdown-files': () => listMarkdownFiles(payload),
    'GET /api/v1/appearance': () => result(appearanceManager.snapshot(url.searchParams.get('rootId') || '')),
    'PUT /api/v1/appearance': () => updateAppearanceSettings(payload),
    'DELETE /api/v1/appearance/wallpapers': () => appearanceManager.removeAsset(url.searchParams.get('id'), url.searchParams.get('rootId') || '').then(result),
    'POST /api/v1/workspace/read-file': () => readFile(payload),
    'POST /api/v1/workspace/search-text': () => searchText(payload),
    'GET /api/v1/project-profile': () => {
      const profile = taskManager.getProjectProfile(url.searchParams.get('rootId'))
      return profile ? result(profile) : inspectProject(url.searchParams.get('rootId'))
    },
    'POST /api/v1/project-profile/refresh': () => inspectProject(payload.rootId),
    'DELETE /api/v1/workspace/roots': () => removeRoot(url.searchParams.get('rootId')),
    'GET /api/v1/changes': () => result(pendingChanges.map(publicChange)),
    'POST /api/v1/changes': () => proposeFileChange(payload),
    'POST /api/v1/changes/approve': () => approveChange(payload.id),
    'POST /api/v1/changes/reject': () => rejectChange(payload.id),
    'GET /api/v1/commands': () => result(commands.map(publicCommand)),
    'POST /api/v1/commands': () => proposeCommand(payload),
    'POST /api/v1/commands/approve': () => approveCommand(payload.id),
    'POST /api/v1/commands/reject': () => rejectCommand(payload.id),
    'POST /api/v1/commands/stop': () => stopCommand(payload.id),
    'GET /api/v1/tool-approvals': () => result(toolApprovalManager.list(url.searchParams.get('rootId'))),
    'POST /api/v1/tool-approvals/approve': () => toolApprovalManager.approve(payload.id),
    'POST /api/v1/tool-approvals/reject': () => toolApprovalManager.reject(payload.id),
    'GET /api/v1/task-state': () => result(taskStateForClient(url.searchParams.get('rootId'), url.searchParams.get('historyChars'))),
    'GET /api/v1/memory/status': () => result(memoryStore.status()),
    'GET /api/v1/skills': () => skillManager.list().then(result),
    'POST /api/v1/skills/install': () => skillManager.install(payload).then(result),
    'DELETE /api/v1/skills/install': () => skillManager.uninstall(url.searchParams.get('id')).then(result),
    'GET /api/v1/documents': () => {
      const rootId = url.searchParams.get('rootId')
      const documentId = url.searchParams.get('documentId')
      if (!documentId) return result(documentManager.list(rootId))
      const document = documentManager.get(documentId, rootId, true)
      if (!document) return failure('DOCUMENT_NOT_FOUND', '文档不存在或不属于当前项目。')
      const sectionId = url.searchParams.get('sectionId')
      if (sectionId) document.sections = document.sections.filter(section => section.id === sectionId)
      return result(document)
    },
    'POST /api/v1/documents/export-word': () => exportDocumentWord(payload),
    'GET /api/v1/report-specs': () => result(reportSpecManager.list()),
    'GET /api/v1/report-spec': () => {
      const spec = reportSpecManager.get(url.searchParams.get('id'))
      return spec ? result(spec) : failure('REPORT_SPEC_NOT_FOUND', '报告规范不存在。')
    },
    'POST /api/v1/report-specs/validate': () => validateReportFacts(payload),
    'POST /api/v1/report-specs/apply': () => applyReportSpec(payload),
    'GET /api/v1/document-templates': () => result({ templates: documentTemplateManager.list(url.searchParams.get('rootId')), defaultTemplate: documentTemplateManager.getDefault(url.searchParams.get('rootId')) }),
    'POST /api/v1/document-templates': () => documentTemplateManager.add(payload).then(result),
    'PUT /api/v1/document-templates/default': () => documentTemplateManager.setDefault(payload.rootId, payload.templateId).then(result),
    'DELETE /api/v1/document-templates': () => documentTemplateManager.remove(url.searchParams.get('id')).then(result),
    'PUT /api/v1/skills/enabled': () => skillManager.setEnabled(payload.id, Boolean(payload.enabled)).then(result),
    'GET /api/v1/hooks': () => result({ events: hookManager.events(), hooks: hookManager.list(url.searchParams.get('rootId')) }),
    'GET /api/v1/tools': () => result(toolRegistry.describe()),
    'GET /api/v1/tool-policy': () => result(toolPolicyEngine.describe()),
    'GET /api/v1/database/oracle/settings': () => result(publicOracleSettings(databaseSettings)),
    'PUT /api/v1/database/oracle/settings': () => updateDatabaseSettings(payload),
    'POST /api/v1/database/oracle/test': () => oracleManager.test(payload),
    'GET /api/v1/connectors/settings': () => result(serviceConnectorManager.status()),
    'PUT /api/v1/connectors/settings': () => updateServiceSettings(payload),
    'POST /api/v1/connectors/test': () => serviceConnectorManager.test(payload.id),
    'POST /api/v1/hooks': () => hookManager.add(payload).then(result),
    'PUT /api/v1/hooks': () => hookManager.update(payload.id, payload).then(result),
    'DELETE /api/v1/hooks': () => hookManager.remove(url.searchParams.get('id')).then(result),
    'GET /api/v1/git/status': () => gitManager.status(url.searchParams.get('rootId')).then(result),
    'GET /api/v1/git/diff': () => gitManager.diff(url.searchParams.get('rootId'), { staged: url.searchParams.get('staged') === 'true', path: url.searchParams.get('path') || '' }).then(result),
    'POST /api/v1/git/init': () => gitManager.initialize(payload.rootId).then(result),
    'POST /api/v1/git/checkpoints': () => gitManager.createCheckpoint(payload.rootId, payload.label).then(result),
    'POST /api/v1/git/checkpoints/restore': () => gitManager.restoreCheckpoint(payload.rootId, payload.id).then(result),
    'POST /api/v1/git/commit': () => gitManager.commit(payload.rootId, payload.message).then(result),
    'GET /api/v1/runtime/logs': () => result(runtimeLogger.list({ limit: url.searchParams.get('limit'), runId: url.searchParams.get('runId'), category: url.searchParams.get('category') })),
    'GET /api/v1/runtime/diagnostics': async () => result({ taskState: taskManager.snapshot(url.searchParams.get('rootId')), allProjects: taskManager.snapshotAll(), model: publicAgentSettings(), database: publicOracleSettings(databaseSettings), connectors: serviceConnectorManager.status(), memory: memoryStore.status(), skills: await skillManager.list(), hooks: hookManager.list(url.searchParams.get('rootId')), tools: toolRegistry.describe(), toolPolicy: toolPolicyEngine.describe(), toolApprovals: toolApprovalManager.list(url.searchParams.get('rootId')), documents: documentManager.list(url.searchParams.get('rootId')), documentTemplates: documentTemplateManager.list(url.searchParams.get('rootId')), recentLogs: runtimeLogger.list({ limit: 80 }) }),
    'POST /api/v1/task-state/status': () => taskManager.updateTaskStatus(payload.rootId, payload.id, payload.status).then(result),
    'GET /api/v1/agent/settings': () => result(publicAgentSettings()),
    'PUT /api/v1/agent/settings': () => updateAgentSettings(payload),
    'POST /api/v1/agent/ask': () => enqueueAgent(payload).then(result)
  }
  const action = routes[`${request.method} ${url.pathname}`]
  if (!action) return send(response, 404, failure('NOT_FOUND', 'API 不存在。'))
  try {
    return send(response, 200, await action())
  } catch (error) {
    const isAgentRoute = url.pathname.startsWith('/api/v1/agent/')
    const code = error.code || (isAgentRoute ? 'AGENT_REQUEST_FAILED' : 'INTERNAL_ERROR')
    const publicClientError = /^(INVALID_|TEMPLATE_|BUILTIN_|SKILL_|HOOK_|GIT_|TOOL_POLICY_|ORACLE_|CONNECTOR_|WALLPAPER_)/.test(error.code || '')
    const message = isAgentRoute ? `Agent 请求失败：${error.message}` : publicClientError ? error.message : '服务内部错误。'
    console.error(`[${code}] ${error.message}`)
    return send(response, isAgentRoute ? 502 : publicClientError ? 400 : 500, failure(code, message))
  }
}

function openBrowser(url) {
  const command = process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open'
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url]
  const child = spawn(command, args, { detached: true, stdio: 'ignore' })
  child.unref()
}

async function secureStateStorage() {
  await ensurePrivateDirectory(DATA_DIR)
  await Promise.all([
    GLOBAL_SKILLS_DIR,
    DOCUMENT_TEMPLATES_DIR,
    WALLPAPERS_DIR,
    path.dirname(RUNTIME_LOG_FILE)
  ].map(ensurePrivateDirectory))
  await Promise.all([
    ROOTS_FILE,
    SETTINGS_FILE,
    CHANGES_FILE,
    COMMANDS_FILE,
    TASK_STATE_FILE,
    MEMORIES_FILE,
    SKILL_SETTINGS_FILE,
    RUNTIME_LOG_FILE,
    DOCUMENTS_FILE,
    DOCUMENT_TEMPLATES_FILE,
    HOOKS_FILE,
    GIT_CHECKPOINTS_FILE,
    DATABASE_SETTINGS_FILE,
    SERVICE_SETTINGS_FILE,
    APPEARANCE_SETTINGS_FILE
  ].map(secureExistingFile))
}

async function shutdown(signal) {
  if (shuttingDown) return
  shuttingDown = true
  console.log(`收到 ${signal}，正在安全停止罗佳 Core…`)
  toolApprovalManager.cancelAll(`Core 收到 ${signal}，工具审批已取消。`)
  for (const [commandId, child] of runningProcesses) {
    const record = commands.find(command => command.id === commandId)
    if (record?.status === 'running') {
      record.stopRequested = true
      record.note = `Core 收到 ${signal}，命令已终止。`
    }
    terminateProcessTree(child)
  }
  await saveCommands().catch(error => console.error('Unable to save command state during shutdown:', error.message))
  const forceExit = setTimeout(() => {
    coreServer?.closeAllConnections?.()
    process.exit(1)
  }, 5_000)
  forceExit.unref()
  if (!coreServer) return process.exit(0)
  coreServer.close(() => {
    clearTimeout(forceExit)
    process.exit(0)
  })
}

async function main() {
  await secureStateStorage()
  await commandSandbox.initialize()
  await loadRoots()
  await loadAgentSettings()
  await loadDatabaseSettings()
  await loadServiceSettings()
  await appearanceManager.load()
  for (const definition of serviceConnectorManager.definitions()) toolRegistry.register(definition)
  await loadPendingChanges()
  await loadCommands()
  await taskManager.load()
  await documentManager.load()
  await documentTemplateManager.load()
  await reportSpecManager.load()
  await documentTemplateManager.installBuiltIn(BUILTIN_DOCUMENT_TEMPLATE).catch(error => console.warn('Unable to install built-in document template:', error.message))
  await documentTemplateManager.installBuiltIn(TEST_ANALYSIS_DOCUMENT_TEMPLATE, { id: 'test-analysis-report-v1', label: '标准测试分析报告', description: '与 test-analysis-v1 ReportSpec 配套，包含测试报告元数据、多级表头、动态判定汇总表和七章正文。' }).catch(error => console.warn('Unable to install test-analysis document template:', error.message))
  await backfillLegacyProposalTaskLinks()
  await memoryStore.load()
  await skillManager.load()
  await runtimeLogger.load()
  await hookManager.load()
  await gitManager.load()
  const server = http.createServer(async (request, response) => {
    const origin = `http://${HOST}:${server.address()?.port}`
    const url = new URL(request.url, origin)
    if (request.method === 'GET' && /^\/api\/v1\/appearance\/wallpapers\/[^/]+$/.test(url.pathname)) return handleWallpaperAsset(request, response, origin, url)
    if (request.method === 'POST' && url.pathname === '/api/v1/appearance/wallpapers') return handleWallpaperUpload(request, response, origin)
    if (request.url.startsWith('/api/')) return handleApi(request, response, origin)
    return serveStatic(request, response)
  })
  coreServer = server
  server.listen(PORT, HOST, () => {
    const origin = `http://${HOST}:${server.address().port}`
    const uiUrl = `${origin}/?session=${encodeURIComponent(SESSION_TOKEN)}`
    console.log(`罗佳 Core 已启动：${origin}`)
    console.log('仅绑定本机回环地址；按 Ctrl+C 停止服务。')
    if (process.env.DASHOU_NO_OPEN !== '1') openBrowser(uiUrl)
  })
}

process.once('SIGINT', () => { shutdown('SIGINT').catch(error => { console.error(error); process.exit(1) }) })
process.once('SIGTERM', () => { shutdown('SIGTERM').catch(error => { console.error(error); process.exit(1) }) })

main().catch(error => { console.error(error); process.exitCode = 1 })
