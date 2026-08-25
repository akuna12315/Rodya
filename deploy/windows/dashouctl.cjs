const crypto = require('node:crypto')
const fs = require('node:fs')
const fsPromises = require('node:fs/promises')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')

const installRoot = path.resolve(__dirname)
const nodeExecutable = path.join(installRoot, 'runtime', 'node', 'node.exe')
const pythonExecutable = path.join(installRoot, 'runtime', 'python', 'python.exe')
const gitDirectory = path.join(installRoot, 'runtime', 'git')
const gitExecutable = path.join(gitDirectory, 'cmd', 'git.exe')
const appDirectory = path.join(installRoot, 'app')
const configDirectory = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Dashou')
const stateDirectory = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Dashou')
const dataDirectory = path.join(stateDirectory, 'Data')
const configFile = path.join(configDirectory, 'dashou.env')
const pidFile = path.join(stateDirectory, 'dashou.pid')
const startLockFile = path.join(stateDirectory, 'dashou.start.lock')
const logFile = path.join(stateDirectory, 'core.log')

function parseEnvironment(content) {
  const result = {}
  for (const rawLine of String(content || '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const separator = line.indexOf('=')
    if (separator < 1) continue
    result[line.slice(0, separator).trim()] = line.slice(separator + 1).trim()
  }
  return result
}

async function ensureConfiguration() {
  await fsPromises.mkdir(configDirectory, { recursive: true })
  await fsPromises.mkdir(stateDirectory, { recursive: true })
  await fsPromises.mkdir(dataDirectory, { recursive: true })
  try {
    await fsPromises.access(configFile)
  } catch {
    const token = crypto.randomBytes(32).toString('hex')
    const lines = [
      'DASHOU_PORT=3210',
      `DASHOU_DATA_DIR=${dataDirectory}`,
      `DASHOU_SESSION_TOKEN=${token}`,
      'DASHOU_LLM_BASE_URL=',
      'DASHOU_LLM_API_KEY=',
      'DASHOU_LLM_MODEL=',
      'DASHOU_BROWSER=',
      ''
    ]
    await fsPromises.writeFile(configFile, lines.join('\r\n'), { encoding: 'utf8', mode: 0o600 })
  }
  return parseEnvironment(await fsPromises.readFile(configFile, 'utf8'))
}

function runtimeEnvironment(configuration) {
  const pathEntries = [
    path.dirname(nodeExecutable),
    path.dirname(gitExecutable),
    path.join(gitDirectory, 'mingw64', 'bin'),
    path.join(gitDirectory, 'usr', 'bin'),
    process.env.PATH
  ].filter(Boolean)
  return {
    ...process.env,
    ...configuration,
    DASHOU_NO_OPEN: '1',
    DASHOU_DOCX_PYTHON: pythonExecutable,
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    PATH: pathEntries.join(path.delimiter)
  }
}

function coreRequest(configuration, pathname = '/api/v1/system/status', { method = 'GET', timeoutMs = 1500 } = {}) {
  return new Promise(resolve => {
    const request = http.request({
      host: '127.0.0.1',
      port: Number(configuration.DASHOU_PORT || 3210),
      path: pathname,
      method,
      headers: { 'X-Dashou-Session': configuration.DASHOU_SESSION_TOKEN || '' },
      timeout: timeoutMs
    }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.once('end', () => {
        if (response.statusCode < 200 || response.statusCode >= 300) return resolve(null)
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch { resolve(null) }
      })
    })
    request.once('timeout', () => { request.destroy(); resolve(null) })
    request.once('error', () => resolve(null))
    request.end()
  })
}

async function coreStatus(configuration) {
  const payload = await coreRequest(configuration)
  return payload?.ok && Number(payload.data?.pid) > 0 ? payload.data : null
}

async function waitForCore(configuration, attempts = 50) {
  while (attempts-- > 0) {
    const status = await coreStatus(configuration)
    if (status) return status
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  return null
}

async function acquireStartLock(configuration) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const handle = await fsPromises.open(startLockFile, 'wx')
      await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }), 'utf8')
      return handle
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      const status = await coreStatus(configuration)
      if (status) return null
      try {
        const stat = await fsPromises.stat(startLockFile)
        if (Date.now() - stat.mtimeMs > 15_000) {
          await fsPromises.rm(startLockFile, { force: true })
          continue
        }
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 200))
    }
  }
  throw new Error('另一个罗佳启动操作长时间未完成，请稍后重试。')
}

async function releaseStartLock(handle) {
  if (!handle) return
  await handle.close().catch(() => {})
  await fsPromises.rm(startLockFile, { force: true }).catch(() => {})
}

async function startCore(configuration) {
  if (await coreStatus(configuration)) {
    console.log('罗佳已经在运行。')
    return
  }
  await fsPromises.mkdir(stateDirectory, { recursive: true })
  const lock = await acquireStartLock(configuration)
  if (!lock) {
    console.log('罗佳已经在运行。')
    return
  }
  try {
    if (await coreStatus(configuration)) {
      console.log('罗佳已经在运行。')
      return
    }
    const output = fs.openSync(logFile, 'a')
    const child = spawn(nodeExecutable, [path.join(appDirectory, 'core', 'server.cjs')], {
      cwd: appDirectory,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', output, output],
      env: runtimeEnvironment(configuration)
    })
    fs.closeSync(output)
    child.unref()
    const status = await waitForCore(configuration)
    if (!status || status.pid !== child.pid) {
      try { process.kill(child.pid, 0); spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }) } catch {}
      throw new Error(`Core 未能在 10 秒内完成受管启动，请查看日志：${logFile}`)
    }
    await fsPromises.writeFile(pidFile, String(child.pid), 'utf8')
    console.log(`罗佳已启动，PID ${child.pid}。`)
  } finally {
    await releaseStartLock(lock)
  }
}

async function stopCore(configuration) {
  const status = await coreStatus(configuration)
  if (!status) {
    await fsPromises.rm(pidFile, { force: true })
    console.log('罗佳当前没有运行。')
    return
  }
  const pid = status.pid
  const response = await coreRequest(configuration, '/api/v1/system/shutdown', { method: 'POST', timeoutMs: 2000 })
  if (!response?.ok || Number(response.data?.pid) !== pid) {
    throw new Error('Core 拒绝了受认证的停止请求，本次未执行不安全的 PID 终止。')
  }
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (!await coreStatus(configuration)) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  if (await coreStatus(configuration)) {
    const killed = spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, encoding: 'utf8' })
    if (killed.status !== 0) throw new Error(`Core 优雅退出超时，强制终止也失败：${killed.stderr || killed.stdout}`)
  }
  if (await coreStatus(configuration)) {
    throw new Error('Core 停止后仍可访问，已保留 PID 文件以便诊断。')
  }
  await fsPromises.rm(pidFile, { force: true })
  console.log('罗佳已停止。')
}

function runVersion(executable, args) {
  const result = spawnSync(executable, args, {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
  })
  return result.status === 0 ? String(result.stdout || result.stderr).trim() : ''
}

async function doctor(configuration) {
  const checks = []
  const check = (name, value) => {
    checks.push(Boolean(value))
    console.log(`  [${value ? '通过' : '失败'}] ${name}${typeof value === 'string' ? `：${value}` : ''}`)
  }
  console.log('罗佳 Windows 环境诊断')
  check('内置 Node.js', runVersion(nodeExecutable, ['--version']))
  check('内置 Git', runVersion(gitExecutable, ['--version']))
  check('内置 Python', runVersion(pythonExecutable, ['--version']))
  check('Word 导出依赖', runVersion(pythonExecutable, ['-c', 'import docx,lxml; print(f"python-docx {docx.__version__}, lxml {lxml.__version__}")']))
  check('用户配置文件', fs.existsSync(configFile))
  check('Core API', await coreStatus(configuration))
  if (checks.some(item => !item)) process.exitCode = 1
}

async function openApplication(configuration) {
  await startCore(configuration)
  const url = `http://127.0.0.1:${Number(configuration.DASHOU_PORT || 3210)}/?session=${encodeURIComponent(configuration.DASHOU_SESSION_TOKEN || '')}`
  const configuredBrowser = String(configuration.DASHOU_BROWSER || '').trim()
  const windows7 = process.platform === 'win32' && /^6\.1(?:\.|$)/.test(os.release())
  const browserCandidates = [
    configuredBrowser,
    ...(windows7 ? [
      path.join(process.env.LOCALAPPDATA || '', 'Supermium', 'chrome.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Supermium', 'chrome.exe'),
      path.join(process.env.ProgramFiles || '', 'Supermium', 'chrome.exe'),
      path.join(process.env['ProgramFiles(x86)'] || '', 'Supermium', 'chrome.exe')
    ] : [])
  ].filter(Boolean)
  const browser = browserCandidates.find(candidate => {
    try { return fs.statSync(candidate).isFile() } catch { return false }
  })
  const executable = browser || 'rundll32.exe'
  const args = browser ? [url] : ['url.dll,FileProtocolHandler', url]
  const child = spawn(executable, args, {
    detached: true,
    windowsHide: true,
    stdio: 'ignore'
  })
  child.unref()
}

async function showLogs() {
  await fsPromises.mkdir(stateDirectory, { recursive: true })
  if (!fs.existsSync(logFile)) await fsPromises.writeFile(logFile, '', 'utf8')
  const child = spawn('notepad.exe', [logFile], { detached: true, windowsHide: false, stdio: 'ignore' })
  child.unref()
}

async function main() {
  const command = String(process.argv[2] || 'open').toLowerCase()
  const configuration = await ensureConfiguration()
  if (command === 'start') return startCore(configuration)
  if (command === 'stop') return stopCore(configuration)
  if (command === 'restart') { await stopCore(configuration); return startCore(configuration) }
  if (command === 'open') return openApplication(configuration)
  if (command === 'status') {
    const running = await coreStatus(configuration)
    console.log(running ? '罗佳正在运行。' : '罗佳未运行。')
    process.exitCode = running ? 0 : 3
    return
  }
  if (command === 'logs') return showLogs()
  if (command === 'doctor' || command === 'acceptance') {
    await startCore(configuration)
    return doctor(configuration)
  }
  throw new Error('用法：dashou {open|start|stop|restart|status|logs|doctor|acceptance}')
}

main().catch(error => {
  console.error(`错误：${error.message}`)
  process.exitCode = 1
})
