const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { createCommandOutputCollector } = require('./command-output-decoder.cjs')
const { createCommandEnvironment } = require('./command-environment.cjs')
const { writePrivateFile } = require('./secure-storage.cjs')

const MAX_GIT_OUTPUT = 1024 * 1024

function gitError(code, message, details) { return Object.assign(new Error(message), { code, details }) }
function isInside(parent, candidate) { const relative = path.relative(parent, candidate); return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative)) }
async function resolveGitExecutable(source = process.env, excludedRoots = []) {
  const explicit = String(source.DASHOU_GIT_BIN || '').trim()
  if (explicit) {
    if (!path.isAbsolute(explicit)) throw gitError('GIT_NOT_AVAILABLE', 'DASHOU_GIT_BIN 必须是绝对路径。')
    const resolved = await fs.realpath(explicit).catch(() => null)
    const stat = resolved && await fs.stat(resolved).catch(() => null)
    if (!stat?.isFile()) throw gitError('GIT_NOT_AVAILABLE', 'DASHOU_GIT_BIN 指向的 Git 不存在。')
    return resolved
  }
  const excluded = (await Promise.all((excludedRoots || []).map(root => fs.realpath(root).catch(() => null)))).filter(Boolean)
  const names = process.platform === 'win32' ? ['git.exe'] : ['git']
  for (const rawEntry of String(source.PATH || '').split(path.delimiter).filter(Boolean)) {
    const entry = rawEntry.trim().replace(/^"|"$/g, '')
    if (!path.isAbsolute(entry)) continue
    for (const name of names) {
      const resolved = await fs.realpath(path.join(entry, name)).catch(() => null)
      const stat = resolved && await fs.stat(resolved).catch(() => null)
      if (stat?.isFile() && !excluded.some(root => isInside(root, resolved))) return resolved
    }
  }
  throw gitError('GIT_NOT_AVAILABLE', '无法从可信的绝对 PATH 目录定位 Git。')
}
function terminateGitProcess(child) {
  if (!child?.pid) return
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' })
    killer.unref()
    return
  }
  try { process.kill(-child.pid, 'SIGTERM') } catch { try { child.kill('SIGTERM') } catch {} }
}

function createGitManager({ filePath, getRoots, logger, runHooks }) {
  let checkpoints = []
  let saveQueue = Promise.resolve()
  let gitExecutablePromise = null

  async function enforceHook(event, context) {
    const outcome = await runHooks?.(event, context)
    if (outcome && !outcome.ok) throw gitError(outcome.error?.code || 'HOOK_BLOCKED', outcome.error?.message || 'Git 操作被 Hook 阻止。', outcome.error?.details)
  }

  async function load() {
    try { const parsed = JSON.parse(await fs.readFile(filePath, 'utf8')); checkpoints = Array.isArray(parsed) ? parsed : [] }
    catch (error) { if (error.code !== 'ENOENT') console.warn('Unable to load Git checkpoints:', error.message); checkpoints = [] }
  }

  async function save() {
    saveQueue = saveQueue.then(async () => {
      const temporary = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`
      await writePrivateFile(filePath, JSON.stringify(checkpoints, null, 2), temporary)
    })
    return saveQueue
  }

  function project(rootId) {
    const root = getRoots().find(item => item.id === rootId && item.kind === 'project')
    if (!root) throw gitError('GIT_PROJECT_NOT_FOUND', 'Git 操作需要有效的项目目录。')
    return root
  }

  async function runGit(cwd, args, { env = {}, timeoutMs = 60_000, allowFailure = false } = {}) {
    gitExecutablePromise ||= resolveGitExecutable(process.env, getRoots().filter(root => root.kind === 'project').map(root => root.path))
    const executable = await gitExecutablePromise.catch(error => { gitExecutablePromise = null; throw error })
    return new Promise((resolve, reject) => {
      const stdoutCollector = createCommandOutputCollector(MAX_GIT_OUTPUT)
      const stderrCollector = createCommandOutputCollector(64 * 1024)
      const hardenedArgs = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=', '-c', 'commit.gpgSign=false', ...args]
      const child = spawn(executable, hardenedArgs, {
        cwd,
        env: { ...createCommandEnvironment(), GIT_TERMINAL_PROMPT: '0', ...env },
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe']
      })
      let settled = false
      const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(value) }
      const timer = setTimeout(() => { terminateGitProcess(child); finish(gitError('GIT_TIMEOUT', 'Git 操作超时。')) }, timeoutMs)
      child.stdout.on('data', chunk => stdoutCollector.append('stdout', chunk))
      child.stderr.on('data', chunk => stderrCollector.append('stdout', chunk))
      child.once('error', error => finish(gitError('GIT_NOT_AVAILABLE', `无法启动 Git：${error.message}`)))
      child.once('close', exitCode => {
        const stdout = stdoutCollector.snapshot()
        const stderr = stderrCollector.snapshot()
        const value = { exitCode, output: stdout.output.replace(/[\r\n]+$/, ''), stderr: stderr.output.trim(), truncated: stdout.truncated || stderr.truncated }
        if (exitCode !== 0 && !allowFailure) finish(gitError('GIT_COMMAND_FAILED', value.stderr || value.output || `Git 命令失败（${exitCode}）。`, value))
        else finish(null, value)
      })
    })
  }

  async function repository(rootId, { allowMissing = false } = {}) {
    const root = project(rootId)
    const rootReal = await fs.realpath(root.path)
    const probe = await runGit(rootReal, ['rev-parse', '--show-toplevel'], { allowFailure: true })
    if (probe.exitCode !== 0) {
      if (allowMissing) return { root, directory: rootReal, initialized: false }
      throw gitError('GIT_NOT_INITIALIZED', '当前项目还不是 Git 仓库。')
    }
    const topLevel = await fs.realpath(probe.output)
    if (!isInside(rootReal, topLevel) || path.relative(rootReal, topLevel) !== '') {
      if (allowMissing) return { root, directory: rootReal, initialized: false, parentRepository: true }
      throw gitError('GIT_ROOT_OUTSIDE_PROJECT', 'Git 仓库根目录必须与当前项目根目录一致，避免操作到未授权的父目录。')
    }
    return { root, directory: topLevel, initialized: true }
  }

  async function initialize(rootId) {
    const repo = await repository(rootId, { allowMissing: true })
    if (!repo.initialized) await runGit(repo.directory, ['init'])
    await logger?.log('git', 'git.initialized', { rootId })
    return status(rootId)
  }

  function parseStatus(output) {
    return output.split('\0').filter(Boolean).map(record => {
      if (record.startsWith('? ')) return { path: record.slice(2), index: '?', worktree: '?', untracked: true }
      if (record.startsWith('! ')) return { path: record.slice(2), index: '!', worktree: '!', ignored: true }
      if (record.length >= 4 && record[2] === ' ') return { path: record.slice(3), index: record[0], worktree: record[1] }
      return { path: record, index: '', worktree: '' }
    })
  }

  async function status(rootId) {
    const repo = await repository(rootId, { allowMissing: true })
    if (!repo.initialized) return { initialized: false, rootId, branch: null, changes: [], checkpoints: checkpoints.filter(item => item.rootId === rootId).slice().reverse() }
    const [branch, porcelain] = await Promise.all([
      runGit(repo.directory, ['branch', '--show-current'], { allowFailure: true }),
      runGit(repo.directory, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
    ])
    return { initialized: true, rootId, branch: branch.output || '(detached HEAD)', changes: parseStatus(`${porcelain.output}${porcelain.output ? '\0' : ''}`), checkpoints: checkpoints.filter(item => item.rootId === rootId).slice().reverse() }
  }

  async function diff(rootId, input = {}) {
    const repo = await repository(rootId)
    const args = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', ...(input.staged ? ['--cached'] : [])]
    const requestedPaths = Array.isArray(input.paths) ? input.paths : input.path ? [input.path] : []
    if (requestedPaths.length) {
      const relativePaths = requestedPaths.map(value => {
        const candidate = path.resolve(repo.directory, String(value))
        if (!isInside(repo.directory, candidate)) throw gitError('GIT_PATH_OUTSIDE_PROJECT', 'Git Diff 路径超出当前项目。')
        return path.relative(repo.directory, candidate)
      })
      args.push('--', ...relativePaths)
    }
    const response = await runGit(repo.directory, args)
    return { rootId, staged: Boolean(input.staged), path: input.path || null, paths: requestedPaths, diff: response.output, truncated: response.truncated }
  }

  async function createCheckpoint(rootId, label = '', metadata = {}) {
    const repo = await repository(rootId)
    await enforceHook('git.before_checkpoint', { rootId, runId: metadata.runId, taskId: metadata.taskId })
    const head = await runGit(repo.directory, ['rev-parse', '--verify', 'HEAD'], { allowFailure: true })
    if (head.exitCode !== 0) throw gitError('GIT_NO_COMMITS', '创建检查点前，仓库至少需要一个初始提交。')
    const id = crypto.randomUUID()
    const indexPath = path.join(path.dirname(filePath), `git-index-${id}.tmp`)
    const ref = `refs/dashou/checkpoints/${id}`
    const env = { GIT_INDEX_FILE: indexPath, GIT_AUTHOR_NAME: 'Rodya', GIT_AUTHOR_EMAIL: 'rodya@local', GIT_COMMITTER_NAME: 'Rodya', GIT_COMMITTER_EMAIL: 'rodya@local' }
    try {
      await fs.mkdir(path.dirname(filePath), { recursive: true })
      await runGit(repo.directory, ['read-tree', 'HEAD'], { env })
      await runGit(repo.directory, ['add', '-A', '--', '.'], { env })
      const tree = await runGit(repo.directory, ['write-tree'], { env })
      const commit = await runGit(repo.directory, ['commit-tree', tree.output, '-p', head.output, '-m', `Rodya checkpoint: ${String(label || '未命名检查点').slice(0, 120)}`], { env })
      await runGit(repo.directory, ['update-ref', ref, commit.output])
      const checkpoint = { id, rootId, ref, commit: commit.output, label: String(label || '未命名检查点').slice(0, 120), createdAt: new Date().toISOString(), runId: metadata.runId || null, taskId: metadata.taskId || null }
      checkpoints.push(checkpoint)
      await save()
      await logger?.log('git', 'git.checkpoint_created', checkpoint, { runId: metadata.runId || null })
      await runHooks?.('git.checkpoint_created', { rootId, runId: metadata.runId, taskId: metadata.taskId, checkpointId: id })
      return checkpoint
    } finally { await fs.rm(indexPath, { force: true }).catch(() => {}) }
  }

  async function restoreCheckpoint(rootId, id) {
    const checkpoint = checkpoints.find(item => item.id === id && item.rootId === rootId)
    if (!checkpoint) throw gitError('GIT_CHECKPOINT_NOT_FOUND', 'Git 检查点不存在或不属于当前项目。')
    const repo = await repository(rootId)
    await enforceHook('git.before_restore', { rootId, checkpointId: id })
    const safety = await createCheckpoint(rootId, `恢复 ${checkpoint.label} 前的自动检查点`)
    await runGit(repo.directory, ['restore', `--source=${checkpoint.commit}`, '--worktree', '--', '.'])
    await runGit(repo.directory, ['reset', '--mixed', 'HEAD'])
    await logger?.log('git', 'git.restored', { rootId, checkpointId: id, safetyCheckpointId: safety.id })
    await runHooks?.('git.restored', { rootId, checkpointId: id, safetyCheckpointId: safety.id })
    return { restored: checkpoint, safetyCheckpoint: safety, note: '已恢复检查点中的已跟踪内容；为避免误删，检查点之外的当前未跟踪文件会保留。' }
  }

  async function commit(rootId, message) {
    const repo = await repository(rootId)
    const safeMessage = String(message || '').trim()
    if (!safeMessage || safeMessage.length > 500) throw gitError('INVALID_GIT_MESSAGE', '提交说明不能为空且不能超过 500 个字符。')
    await enforceHook('git.before_commit', { rootId })
    await runGit(repo.directory, ['add', '-A', '--', '.'])
    const [configuredName, configuredEmail] = await Promise.all([
      runGit(repo.directory, ['config', '--get', 'user.name'], { allowFailure: true }),
      runGit(repo.directory, ['config', '--get', 'user.email'], { allowFailure: true })
    ])
    const identity = {
      ...(!configuredName.output ? { GIT_AUTHOR_NAME: 'Rodya', GIT_COMMITTER_NAME: 'Rodya' } : {}),
      ...(!configuredEmail.output ? { GIT_AUTHOR_EMAIL: 'rodya@local', GIT_COMMITTER_EMAIL: 'rodya@local' } : {})
    }
    const committed = await runGit(repo.directory, ['commit', '-m', safeMessage], { env: identity })
    const revision = await runGit(repo.directory, ['rev-parse', 'HEAD'])
    const data = { rootId, commit: revision.output, message: safeMessage, output: committed.output }
    await logger?.log('git', 'git.committed', data)
    await runHooks?.('git.committed', { rootId, commit: revision.output })
    return data
  }

  return { commit, createCheckpoint, diff, initialize, load, restoreCheckpoint, status }
}

module.exports = { createGitManager, resolveGitExecutable }
