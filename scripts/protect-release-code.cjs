const fs = require('node:fs/promises')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const JavaScriptObfuscator = require('javascript-obfuscator')

const JAVASCRIPT_EXTENSIONS = new Set(['.cjs', '.js'])
const PYTHON_EXTENSION = '.py'

async function exists(target) {
  return fs.stat(target).then(() => true, () => false)
}

async function collectFiles(root, predicate) {
  const output = []
  async function visit(current) {
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      const target = path.join(current, entry.name)
      if (entry.isDirectory()) await visit(target)
      else if (entry.isFile() && predicate(target)) output.push(target)
    }
  }
  if (await exists(root)) await visit(root)
  return output.sort((left, right) => left.localeCompare(right))
}

function splitShebang(source) {
  if (!source.startsWith('#!')) return { shebang: '', body: source }
  const newline = source.indexOf('\n')
  return newline < 0
    ? { shebang: `${source}\n`, body: '' }
    : { shebang: source.slice(0, newline + 1), body: source.slice(newline + 1) }
}

async function obfuscateJavaScript(files) {
  for (const file of [...new Set(files)]) {
    const { shebang, body } = splitShebang(await fs.readFile(file, 'utf8'))
    if (!body.trim()) continue
    const protectedSource = JavaScriptObfuscator.obfuscate(body, {
      target: 'node',
      compact: true,
      simplify: true,
      identifierNamesGenerator: 'hexadecimal',
      renameGlobals: true,
      stringArray: true,
      stringArrayEncoding: ['base64'],
      // Release verification must be deterministic: leaving a random 25% of
      // string literals in plaintext made protected builds occasionally leak
      // recognizable implementation markers and made the test flaky.
      stringArrayThreshold: 1,
      rotateStringArray: true,
      shuffleStringArray: true,
      splitStrings: false,
      controlFlowFlattening: false,
      deadCodeInjection: false,
      selfDefending: false,
      disableConsoleOutput: false,
      sourceMap: false
    }).getObfuscatedCode()
    await fs.writeFile(file, `${shebang}${protectedSource}\n`, 'utf8')
  }
  return files.length
}

function runChecked(command, args, description) {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true })
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || `${description}失败`)
}

async function compilePython(files, python) {
  const compiler = [
    'import pathlib, py_compile, sys',
    'source = pathlib.Path(sys.argv[1])',
    'target = pathlib.Path(sys.argv[2])',
    "py_compile.compile(str(source), cfile=str(target), dfile='<rodya>/services/' + source.name, doraise=True, optimize=2)"
  ].join('; ')
  for (const file of files) {
    const target = `${file}c`
    runChecked(python.command, [...(python.args || []), '-OO', '-c', compiler, file, target], `编译 ${path.basename(file)}`)
    await fs.rm(file, { force: true })
  }
  return files.length
}

async function verifyJavaScript(files, nodeExecutable) {
  for (const file of files) runChecked(nodeExecutable, ['--check', file], `校验 ${path.basename(file)}`)
}

async function protectReleaseCode(options) {
  const appRoot = path.resolve(options.appRoot)
  const javascriptRoots = (options.javascriptRoots || [path.join(appRoot, 'core'), path.join(appRoot, 'connectors')]).map(root => path.resolve(root))
  const javascriptFiles = []
  for (const root of javascriptRoots) {
    javascriptFiles.push(...await collectFiles(root, file => JAVASCRIPT_EXTENSIONS.has(path.extname(file).toLowerCase())))
  }
  for (const file of options.additionalJavaScript || []) {
    if (await exists(file)) javascriptFiles.push(path.resolve(file))
  }
  const uniqueJavaScriptFiles = [...new Set(javascriptFiles)]
  const pythonFiles = await collectFiles(path.join(appRoot, 'services'), file => path.extname(file).toLowerCase() === PYTHON_EXTENSION)

  await obfuscateJavaScript(uniqueJavaScriptFiles)
  if (options.nodeExecutable) await verifyJavaScript(uniqueJavaScriptFiles, options.nodeExecutable)
  if (!options.python?.command) throw new Error('受保护发行构建需要与目标运行时版本一致的 Python 编译器。')
  await compilePython(pythonFiles, options.python)

  const remainingPython = await collectFiles(path.join(appRoot, 'services'), file => path.extname(file).toLowerCase() === PYTHON_EXTENSION)
  if (remainingPython.length) throw new Error(`受保护发行目录仍包含 Python 源码：${remainingPython.join(', ')}`)
  return {
    mode: 'obfuscated-js-and-python-bytecode',
    javascriptFiles: uniqueJavaScriptFiles.length,
    pythonFiles: pythonFiles.length,
    limitations: 'Deters casual source inspection; it is not cryptographic protection against skilled reverse engineering.'
  }
}

function resolvePython38Compiler() {
  const configured = String(process.env.DASHOU_PYTHON38_EXECUTABLE || '').trim()
  const candidates = configured
    ? [{ command: configured, args: [] }]
    : process.platform === 'win32'
      ? [
          { command: 'py.exe', args: ['-3.8'] },
          { command: 'python3.8.exe', args: [] },
          { command: 'python.exe', args: [] }
        ]
      : [
          { command: 'python3.8', args: [] },
          { command: 'python3', args: [] }
        ]
  for (const candidate of candidates) {
    const result = spawnSync(candidate.command, [...candidate.args, '-c', 'import sys; print("%d.%d" % sys.version_info[:2])'], { encoding: 'utf8', windowsHide: true })
    if (result.status === 0 && String(result.stdout).trim() === '3.8') return candidate
  }
  throw new Error('未找到 Python 3.8 编译器。请安装 Python 3.8，或设置 DASHOU_PYTHON38_EXECUTABLE。')
}

module.exports = { protectReleaseCode, resolvePython38Compiler }
