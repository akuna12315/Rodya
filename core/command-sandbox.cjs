const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

const SYSTEM_MOUNTS = ['/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc', '/opt']

function isInside(parent, candidate) {
  const relative = path.relative(parent, candidate)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function executableCandidates(env = process.env) {
  const explicit = String(env.DASHOU_BWRAP_BIN || '').trim()
  if (explicit) return [explicit]
  return String(env.PATH || '').split(path.delimiter).filter(Boolean).map(directory => path.join(directory, 'bwrap'))
}

async function findBubblewrap(env = process.env) {
  for (const candidate of executableCandidates(env)) {
    if (!path.isAbsolute(candidate)) continue
    try {
      await fsp.access(candidate, fs.constants.X_OK)
      return await fsp.realpath(candidate)
    } catch {}
  }
  return null
}

function probe(executable, spawnImpl = spawn) {
  return new Promise(resolve => {
    let settled = false
    const child = spawnImpl(executable, ['--die-with-parent', '--unshare-all', '--ro-bind', '/', '/', '--', '/bin/true'], {
      stdio: 'ignore', windowsHide: true
    })
    const finish = (available, reason = '') => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ available, reason })
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
      finish(false, 'Bubblewrap 可执行性检测超时。')
    }, 3_000)
    child.once('error', error => finish(false, `无法启动 Bubblewrap：${error.message}`))
    child.once('close', code => finish(code === 0, code === 0 ? '' : `Bubblewrap 自检失败（退出码 ${code}）。`))
  })
}

function uniqueMounts(values) {
  const normalized = [...new Set(values.filter(Boolean).map(value => path.resolve(value)).filter(value => value !== path.parse(value).root).filter(fs.existsSync))]
    .sort((left, right) => left.length - right.length)
  return normalized.filter((candidate, index) => !normalized.slice(0, index).some(parent => isInside(parent, candidate)))
}

function parentDirectories(target) {
  const output = []
  let current = path.dirname(target)
  while (current && current !== path.dirname(current)) {
    output.unshift(current)
    current = path.dirname(current)
  }
  return output
}

function buildBubblewrapArgs({ command, cwd, env = process.env, appRoot = path.resolve(__dirname, '..'), executablePath = process.execPath }) {
  const projectRoot = path.resolve(cwd)
  const home = os.homedir()
  const resolvedExecutable = path.resolve(executablePath)
  const executableIsSystem = SYSTEM_MOUNTS.some(mount => isInside(path.resolve(mount), resolvedExecutable))
  const userRuntimeMounts = [
    appRoot,
    executableIsSystem ? null : path.resolve(resolvedExecutable, '..', '..', '..'),
    path.join(home, '.local', 'bin'),
    path.join(home, '.local', 'opt')
  ]
  const readOnlyMounts = uniqueMounts([...SYSTEM_MOUNTS, ...userRuntimeMounts])
    .filter(mount => !isInside(projectRoot, mount))
  const directories = [...new Set([...readOnlyMounts, projectRoot].flatMap(parentDirectories))]
  const args = ['--die-with-parent', '--new-session', '--unshare-all']
  for (const directory of directories) args.push('--dir', directory)
  for (const mount of readOnlyMounts) args.push('--ro-bind', mount, mount)
  args.push('--bind', projectRoot, projectRoot)
  args.push('--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp')
  args.push('--setenv', 'HOME', '/tmp/dashou-home', '--setenv', 'XDG_CACHE_HOME', '/tmp/dashou-home/.cache')
  args.push('--dir', '/tmp/dashou-home', '--chdir', projectRoot)
  const shell = env.DASHOU_SHELL || '/bin/bash'
  args.push('--', shell, '-lc', command)
  return args
}

function createCommandSandbox({ platform = process.platform, env = process.env, spawnImpl = spawn } = {}) {
  let state = {
    supported: platform === 'linux',
    available: false,
    backend: platform === 'linux' ? 'bubblewrap' : null,
    executable: null,
    networkIsolated: true,
    writableScope: 'active_project_and_tmp',
    reason: platform === 'linux' ? '尚未完成 Bubblewrap 检测。' : '沙箱模式目前仅支持 Linux/银河麒麟/Ubuntu。'
  }

  return {
    async initialize() {
      if (platform !== 'linux') return { ...state }
      const executable = await findBubblewrap(env)
      if (!executable) {
        state = { ...state, reason: '未安装 Bubblewrap（bwrap）。' }
        return { ...state }
      }
      const checked = await probe(executable, spawnImpl)
      state = { ...state, available: checked.available, executable, reason: checked.reason }
      return { ...state }
    },
    status() { return { ...state } },
    launch({ command, cwd, commandEnv }) {
      if (!state.available || !state.executable) {
        const error = new Error(state.reason || 'Bubblewrap 沙箱不可用。')
        error.code = 'SANDBOX_UNAVAILABLE'
        throw error
      }
      return {
        executable: state.executable,
        args: buildBubblewrapArgs({ command, cwd, env: commandEnv }),
        env: commandEnv,
        profile: { backend: 'bubblewrap', network: 'isolated', writable: [path.resolve(cwd), '/tmp'] }
      }
    }
  }
}

module.exports = { buildBubblewrapArgs, createCommandSandbox, findBubblewrap }
