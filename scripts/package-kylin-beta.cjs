const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { copyRuntimeNodeDependencies } = require('./copy-runtime-node-dependencies.cjs')
const { protectReleaseCode, resolvePython38Compiler } = require('./protect-release-code.cjs')
const { RELEASE_CONTENTS, verifyRuntimeFiles } = require('./release-contents.cjs')

const repository = path.resolve(__dirname, '..')
const packageJson = require(path.join(repository, 'package.json'))
const version = packageJson.version
const nodeVersion = process.env.DASHOU_NODE_VERSION || '24.18.0'
const releaseName = `dashou-${version}-kylin-v10-hygon-x86_64`
const outputDirectory = path.join(repository, 'release')
const cacheDirectory = path.join(repository, '.cache', 'kylin-runtime')
const workDirectory = path.join(outputDirectory, '.package-work')
const runtimeRoot = path.join(workDirectory, releaseName)
const nodeArchiveName = `node-v${nodeVersion}-linux-x64.tar.xz`
const nodeArchive = process.env.DASHOU_NODE_ARCHIVE
  ? path.resolve(process.env.DASHOU_NODE_ARCHIVE)
  : path.join(cacheDirectory, nodeArchiveName)
const wheelDirectory = process.env.DASHOU_PYTHON_WHEELHOUSE
  ? path.resolve(process.env.DASHOU_PYTHON_WHEELHOUSE)
  : path.join(repository, '.cache', 'python-wheels-cp38-pypi')
const pythonWheels = [
  { project: 'lxml', version: '6.1.1', file: 'lxml-6.1.1-cp38-cp38-manylinux2014_x86_64.manylinux_2_17_x86_64.whl', sha256: 'bdebcc8a75d38c7598dfb2c9ed852d7a9eb4a10d6e2d0764b919b802bf32ac88' },
  { project: 'python-docx', version: '1.1.2', file: 'python_docx-1.1.2-py3-none-any.whl', sha256: '08c20d6058916fb19853fcf080f7f42b6270d89eac9fa5f8c15f691c0017fabe' },
  { project: 'typing-extensions', version: '4.13.2', file: 'typing_extensions-4.13.2-py3-none-any.whl', sha256: 'a439e7c04b49fec3e5d3e2beaa21755cadbbdc391694e28ccdd36ca4a1408f8c' }
]

async function exists(target) {
  return fs.stat(target).then(() => true, () => false)
}

async function download(url, target) {
  const response = await fetch(url, { redirect: 'follow' })
  if (!response.ok) throw new Error(`下载失败 ${response.status}：${url}`)
  const temporary = `${target}.${process.pid}.tmp`
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(temporary, Buffer.from(await response.arrayBuffer()))
  await fs.rename(temporary, target)
}

async function sha256(target) {
  const content = await fs.readFile(target)
  return crypto.createHash('sha256').update(content).digest('hex')
}

async function hashTree(root, relative = '') {
  const hash = crypto.createHash('sha256')
  async function visit(current, prefix) {
    const entries = (await fs.readdir(current, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name
      const target = path.join(current, entry.name)
      if (entry.isDirectory()) await visit(target, nextPrefix)
      else if (entry.isFile()) {
        hash.update(nextPrefix)
        hash.update('\0')
        hash.update(await fs.readFile(target))
        hash.update('\0')
      }
    }
  }
  await visit(root, relative)
  return hash.digest('hex')
}

function gitCommit() {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repository, encoding: 'utf8', windowsHide: true })
  return result.status === 0 ? result.stdout.trim() : ''
}

async function ensureNodeRuntime() {
  if (!await exists(nodeArchive)) {
    if (process.env.DASHOU_OFFLINE === '1') {
      throw new Error(`离线模式下缺少 Node.js 运行时：${nodeArchive}`)
    }
    console.log(`下载 Node.js v${nodeVersion} Linux x64 运行时…`)
    await download(`https://nodejs.org/dist/v${nodeVersion}/${nodeArchiveName}`, nodeArchive)
  }
  const checksumsUrl = `https://nodejs.org/dist/v${nodeVersion}/SHASUMS256.txt`
  let expected = process.env.DASHOU_NODE_SHA256 || ''
  if (!expected && process.env.DASHOU_OFFLINE !== '1') {
    const response = await fetch(checksumsUrl)
    if (!response.ok) throw new Error(`无法读取 Node.js 校验和：${response.status}`)
    const line = (await response.text()).split(/\r?\n/).find(item => item.endsWith(`  ${nodeArchiveName}`))
    expected = line?.split(/\s+/)[0] || ''
  }
  if (!expected) throw new Error('没有 Node.js SHA-256；请设置 DASHOU_NODE_SHA256。')
  const actual = await sha256(nodeArchive)
  if (actual.toLowerCase() !== expected.toLowerCase()) {
    throw new Error(`Node.js 运行时校验失败：期望 ${expected}，实际 ${actual}`)
  }
  return actual
}

async function ensureDocxWheels() {
  await fs.mkdir(wheelDirectory, { recursive: true })
  const wheelDigests = {}
  for (const wheel of pythonWheels) {
    const target = path.join(wheelDirectory, wheel.file)
    if (!await exists(target)) {
      if (process.env.DASHOU_OFFLINE === '1') throw new Error(`离线模式下缺少 Python wheel：${target}`)
      const metadataResponse = await fetch(`https://pypi.org/pypi/${wheel.project}/${wheel.version}/json`)
      if (!metadataResponse.ok) throw new Error(`无法读取 PyPI 元数据：${wheel.project} ${wheel.version}`)
      const metadata = await metadataResponse.json()
      const release = metadata.urls.find(item => item.filename === wheel.file)
      if (!release?.url || release.digests?.sha256 !== wheel.sha256) throw new Error(`PyPI wheel 元数据校验失败：${wheel.file}`)
      await download(release.url, target)
    }
    const digest = await sha256(target)
    if (digest !== wheel.sha256) throw new Error(`Python wheel 校验失败：${wheel.file}`)
    wheelDigests[wheel.file] = digest
  }
  return wheelDigests
}

async function copyEntry(sourceRelative, destinationRelative = sourceRelative) {
  const source = path.join(repository, sourceRelative)
  if (!await exists(source)) throw new Error(`发布内容不存在：${sourceRelative}`)
  const destination = path.join(runtimeRoot, 'app', destinationRelative)
  await fs.mkdir(path.dirname(destination), { recursive: true })
  await fs.cp(source, destination, {
    recursive: true,
    force: true,
    filter: item => !['__pycache__', '.pytest_cache'].includes(path.basename(item)) && !item.endsWith('.pyc')
  })
}

function createTar(archive, parent, folder) {
  const result = spawnSync('tar', ['-czf', archive, '-C', parent, folder], {
    cwd: repository,
    encoding: 'utf8',
    windowsHide: true
  })
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || 'tar 执行失败')
}

async function writeChecksum(archive) {
  const digest = await sha256(archive)
  await fs.writeFile(`${archive}.sha256`, `${digest}  ${path.basename(archive)}\n`, 'utf8')
  return digest
}

async function makeRuntimeBundle(nodeDigest, wheelDigests) {
  const appRoot = path.join(runtimeRoot, 'app')
  await fs.rm(workDirectory, { recursive: true, force: true })
  await fs.mkdir(path.join(runtimeRoot, 'vendor'), { recursive: true })
  await fs.cp(path.join(repository, 'deploy', 'kylin'), runtimeRoot, { recursive: true })
  await fs.writeFile(path.join(runtimeRoot, 'VERSION'), `${version}\n`, 'utf8')
  await fs.copyFile(nodeArchive, path.join(runtimeRoot, 'vendor', 'node-linux-x64.tar.xz'))
  await fs.mkdir(path.join(runtimeRoot, 'vendor', 'python-wheels'), { recursive: true })
  for (const wheel of pythonWheels) {
    await fs.copyFile(path.join(wheelDirectory, wheel.file), path.join(runtimeRoot, 'vendor', 'python-wheels', wheel.file))
  }
  for (const entry of RELEASE_CONTENTS) {
    await copyEntry(entry)
  }
  await verifyRuntimeFiles(appRoot, exists)
  const runtimeNodePackages = await copyRuntimeNodeDependencies(repository, path.join(appRoot, 'node_modules'))
  const codeProtection = await protectReleaseCode({
    appRoot,
    python: resolvePython38Compiler()
  })
  const appDigest = await hashTree(path.join(runtimeRoot, 'app'))
  const deploymentDigest = await hashTree(path.join(repository, 'deploy', 'kylin'))
  const buildId = crypto.createHash('sha256')
    .update(JSON.stringify({ version, appDigest, deploymentDigest, nodeDigest, wheelDigests }))
    .digest('hex')
    .slice(0, 12)
  await fs.writeFile(path.join(runtimeRoot, 'BUILD_ID'), `${buildId}\n`, 'utf8')
  await fs.writeFile(path.join(runtimeRoot, 'MANIFEST.json'), JSON.stringify({
    product: 'Rodya · 罗佳',
    version,
    buildId,
    gitCommit: gitCommit(),
    target: 'Kylin V10 / Hygon x86_64',
    appSha256: appDigest,
    deploymentSha256: deploymentDigest,
    node: { version: nodeVersion, sha256: nodeDigest },
    python: { version: '3.8 (Kylin system runtime)' },
    docx: { pythonDocx: '1.1.2', lxml: '6.1.1', wheels: wheelDigests },
    database: { driver: 'node-oracledb 6.10.0 Thin', compatibility: 'Oracle Database' },
    structuredData: { formats: ['xlsx', 'csv', 'tsv', 'xml'], packages: runtimeNodePackages },
    codeProtection,
    builtAt: new Date().toISOString()
  }, null, 2), 'utf8')
  const archive = path.join(outputDirectory, `${releaseName}.tar.gz`)
  await fs.rm(archive, { force: true })
  createTar(archive, workDirectory, releaseName)
  return { archive, digest: await writeChecksum(archive) }
}

async function validateDeploymentInputs() {
  const scripts = ['install.sh', 'dashouctl', 'doctor.sh', 'uninstall.sh', 'acceptance-test.sh']
  for (const name of scripts) {
    const content = await fs.readFile(path.join(repository, 'deploy', 'kylin', name), 'utf8')
    if (!content.startsWith('#!/usr/bin/env bash\n')) throw new Error(`${name} 缺少 Bash shebang 或使用了 CRLF`)
    if (content.includes('\r')) throw new Error(`${name} 包含 CRLF，传到麒麟后将无法直接执行`)
  }
}

async function makeSourceBundle() {
  const sourceName = `dashou-${version}-source`
  const sourceRoot = path.join(workDirectory, sourceName)
  await fs.mkdir(sourceRoot, { recursive: true })
  const entries = [
    'core', 'connectors', 'deploy', 'docs', 'public', 'report-specs', 'scripts', 'services', 'src', 'templates', 'tests',
    '.gitignore', 'index.html', 'logo-removebg.png', 'logo.png', 'package-lock.json',
    'package.json', 'README.md', 'LICENSE', 'NOTICE', 'vite.config.mjs'
  ]
  for (const entry of entries) {
    const source = path.join(repository, entry)
    if (!await exists(source)) continue
    await fs.cp(source, path.join(sourceRoot, entry), {
      recursive: true,
      force: true,
      filter: item => !['__pycache__', '.pytest_cache'].includes(path.basename(item)) && !item.endsWith('.pyc')
    })
  }
  const archive = path.join(outputDirectory, `${sourceName}.tar.gz`)
  await fs.rm(archive, { force: true })
  createTar(archive, workDirectory, sourceName)
  return { archive, digest: await writeChecksum(archive) }
}

async function removeSourceBundles() {
  const entries = await fs.readdir(outputDirectory, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isFile() || !/^dashou-.*-source\.tar\.gz(?:\.sha256)?$/.test(entry.name)) continue
    await fs.rm(path.join(outputDirectory, entry.name), { force: true })
  }
}

async function main() {
  if (!/^\d+\.\d+\.\d+-beta\.\d+$/.test(version)) {
    throw new Error(`package.json 版本不是 Beta 版本：${version}`)
  }
  if (!await exists(path.join(repository, 'dist', 'index.html'))) {
    throw new Error('缺少 dist/index.html，请先执行 npm run build。')
  }
  await validateDeploymentInputs()
  await fs.mkdir(outputDirectory, { recursive: true })
  const nodeDigest = await ensureNodeRuntime()
  const wheelDigests = await ensureDocxWheels()
  const runtime = await makeRuntimeBundle(nodeDigest, wheelDigests)
  const source = process.env.DASHOU_INCLUDE_SOURCE_BUNDLE === '1' ? await makeSourceBundle() : null
  if (!source) {
    await removeSourceBundles()
  }
  await fs.rm(workDirectory, { recursive: true, force: true })
  console.log(`运行包：${runtime.archive}`)
  console.log(`  SHA-256 ${runtime.digest}`)
  if (source) {
    console.log(`源码包：${source.archive}`)
    console.log(`  SHA-256 ${source.digest}`)
  } else {
    console.log('源码包：未生成（仅在 DASHOU_INCLUDE_SOURCE_BUNDLE=1 时生成）')
  }
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
