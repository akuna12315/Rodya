const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const zlib = require('node:zlib')
const { spawnSync } = require('node:child_process')
const { copyRuntimeNodeDependencies } = require('./copy-runtime-node-dependencies.cjs')
const { protectReleaseCode, resolvePython38Compiler } = require('./protect-release-code.cjs')
const { RELEASE_CONTENTS, verifyRuntimeFiles } = require('./release-contents.cjs')

const repository = path.resolve(__dirname, '..')
const packageJson = require(path.join(repository, 'package.json'))
const version = packageJson.version
const debVersion = version.replace(/-/, '~')
const nodeVersion = process.env.DASHOU_NODE_VERSION || '24.18.0'
const nodeArchiveName = `node-v${nodeVersion}-linux-x64.tar.xz`
const nodeArchive = process.env.DASHOU_NODE_ARCHIVE
  ? path.resolve(process.env.DASHOU_NODE_ARCHIVE)
  : path.join(repository, '.cache', 'kylin-runtime', nodeArchiveName)
const wheelDirectory = process.env.DASHOU_PYTHON_WHEELHOUSE
  ? path.resolve(process.env.DASHOU_PYTHON_WHEELHOUSE)
  : path.join(repository, '.cache', 'python-wheels-cp38-pypi')
const pythonWheels = [
  { file: 'lxml-6.1.1-cp38-cp38-manylinux2014_x86_64.manylinux_2_17_x86_64.whl', sha256: 'bdebcc8a75d38c7598dfb2c9ed852d7a9eb4a10d6e2d0764b919b802bf32ac88' },
  { file: 'python_docx-1.1.2-py3-none-any.whl', sha256: '08c20d6058916fb19853fcf080f7f42b6270d89eac9fa5f8c15f691c0017fabe' },
  { file: 'typing_extensions-4.13.2-py3-none-any.whl', sha256: 'a439e7c04b49fec3e5d3e2beaa21755cadbbdc391694e28ccdd36ca4a1408f8c' }
]
const outputDirectory = path.join(repository, 'release')
const workDirectory = path.join(outputDirectory, '.deb-work')
const dataRoot = path.join(workDirectory, 'data')
const controlRoot = path.join(workDirectory, 'control')
const outputFile = path.join(outputDirectory, `dashou-coding-agent_${debVersion}_amd64.deb`)
const executableDataPaths = new Set([
  'opt/dashou/bin/dashouctl',
  'opt/dashou/bin/doctor.sh',
  'opt/dashou/bin/acceptance-test.sh',
  'opt/dashou/app/services/docx_exporter.pyc',
  'opt/dashou/app/services/docx_reader.pyc',
  'usr/bin/dashou'
])

async function exists(target) {
  return fs.stat(target).then(() => true, () => false)
}

async function copy(source, destination) {
  await fs.mkdir(path.dirname(destination), { recursive: true })
  await fs.cp(source, destination, {
    recursive: true,
    force: true,
    filter: item => !['__pycache__', '.pytest_cache'].includes(path.basename(item)) && !item.endsWith('.pyc')
  })
}

function putString(buffer, offset, length, value) {
  Buffer.from(value).copy(buffer, offset, 0, length)
}

function putOctal(buffer, offset, length, value) {
  const encoded = Math.max(0, value).toString(8).padStart(length - 1, '0')
  putString(buffer, offset, length, `${encoded}\0`)
}

function splitTarPath(value) {
  if (Buffer.byteLength(value) <= 100) return { name: value, prefix: '' }
  for (let index = value.length - 1; index > 0; index--) {
    if (value[index] !== '/') continue
    const prefix = value.slice(0, index)
    const name = value.slice(index + 1)
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) return { name, prefix }
  }
  throw new Error(`DEB 路径超过 ustar 限制：${value}`)
}

function tarHeader(name, size, mode, type, mtime) {
  const header = Buffer.alloc(512)
  const split = splitTarPath(name)
  putString(header, 0, 100, split.name)
  putOctal(header, 100, 8, mode)
  putOctal(header, 108, 8, 0)
  putOctal(header, 116, 8, 0)
  putOctal(header, 124, 12, size)
  putOctal(header, 136, 12, mtime)
  header.fill(0x20, 148, 156)
  putString(header, 156, 1, type)
  putString(header, 257, 6, 'ustar\0')
  putString(header, 263, 2, '00')
  putString(header, 265, 32, 'root')
  putString(header, 297, 32, 'root')
  if (split.prefix) putString(header, 345, 155, split.prefix)
  const checksum = header.reduce((sum, byte) => sum + byte, 0)
  putString(header, 148, 8, `${checksum.toString(8).padStart(6, '0')}\0 `)
  return header
}

async function collectTarEntries(root, relative = '') {
  const directory = path.join(root, relative)
  const names = (await fs.readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
  const output = []
  for (const entry of names) {
    const next = relative ? `${relative}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      output.push({ name: `./${next}/`, type: '5', mode: 0o755, content: Buffer.alloc(0) })
      output.push(...await collectTarEntries(root, next))
    } else if (entry.isFile()) {
      output.push({
        name: `./${next}`,
        type: '0',
        mode: executableDataPaths.has(next) || ['postinst', 'prerm', 'postrm'].includes(next) ? 0o755 : 0o644,
        content: await fs.readFile(path.join(root, ...next.split('/')))
      })
    } else {
      throw new Error(`DEB 暂不支持此文件类型：${next}`)
    }
  }
  return output
}

async function createTarGz(root, output) {
  const chunks = []
  const mtime = Number(process.env.SOURCE_DATE_EPOCH) || Math.floor(Date.now() / 1000)
  for (const entry of await collectTarEntries(root)) {
    chunks.push(tarHeader(entry.name, entry.content.length, entry.mode, entry.type, mtime))
    if (entry.content.length) {
      chunks.push(entry.content)
      const padding = (512 - (entry.content.length % 512)) % 512
      if (padding) chunks.push(Buffer.alloc(padding))
    }
  }
  chunks.push(Buffer.alloc(1024))
  await fs.writeFile(output, zlib.gzipSync(Buffer.concat(chunks), { level: 9, mtime: 0 }))
}

function arHeader(name, size, mode = 0o100644) {
  const field = (value, width) => String(value).padEnd(width, ' ').slice(0, width)
  return Buffer.from(
    field(`${name}/`, 16) +
    field(0, 12) +
    field(0, 6) +
    field(0, 6) +
    field(mode.toString(8), 8) +
    field(size, 10) +
    '`\n',
    'ascii'
  )
}

async function createAr(output, members) {
  const chunks = [Buffer.from('!<arch>\n', 'ascii')]
  for (const member of members) {
    const content = await fs.readFile(member.path)
    chunks.push(arHeader(member.name, content.length), content)
    if (content.length % 2) chunks.push(Buffer.from('\n'))
  }
  await fs.writeFile(output, Buffer.concat(chunks))
}

async function directorySize(root) {
  let size = 0
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    const target = path.join(root, entry.name)
    if (entry.isDirectory()) size += await directorySize(target)
    else if (entry.isFile()) size += (await fs.stat(target)).size
  }
  return size
}

async function hashTree(root) {
  const hash = crypto.createHash('sha256')
  async function visit(current, prefix = '') {
    const entries = (await fs.readdir(current, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const target = path.join(current, entry.name)
      const name = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) await visit(target, name)
      else if (entry.isFile()) {
        hash.update(name)
        hash.update('\0')
        hash.update(await fs.readFile(target))
        hash.update('\0')
      }
    }
  }
  await visit(root)
  return hash.digest('hex')
}

function gitCommit() {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repository, encoding: 'utf8', windowsHide: true })
  return result.status === 0 ? result.stdout.trim() : ''
}

async function main() {
  if (!await exists(nodeArchive)) throw new Error(`缺少 Node.js Linux 运行时：${nodeArchive}`)
  const nodeDigest = crypto.createHash('sha256').update(await fs.readFile(nodeArchive)).digest('hex')
  const wheelDigests = {}
  for (const wheel of pythonWheels) {
    const source = path.join(wheelDirectory, wheel.file)
    if (!await exists(source)) throw new Error(`缺少 Python 3.8 wheel：${source}`)
    const digest = crypto.createHash('sha256').update(await fs.readFile(source)).digest('hex')
    if (digest !== wheel.sha256) throw new Error(`Python wheel 校验失败：${wheel.file}`)
    wheelDigests[wheel.file] = digest
  }
  if (!await exists(path.join(repository, 'dist', 'index.html'))) throw new Error('缺少 dist，请先执行 npm run build')
  await fs.rm(workDirectory, { recursive: true, force: true })
  await fs.mkdir(dataRoot, { recursive: true })
  await fs.mkdir(controlRoot, { recursive: true })

  for (const entry of RELEASE_CONTENTS) {
    await copy(path.join(repository, entry), path.join(dataRoot, 'opt', 'dashou', 'app', entry))
  }
  await verifyRuntimeFiles(path.join(dataRoot, 'opt', 'dashou', 'app'), exists)
  const runtimeNodePackages = await copyRuntimeNodeDependencies(repository, path.join(dataRoot, 'opt', 'dashou', 'app', 'node_modules'))
  const codeProtection = await protectReleaseCode({
    appRoot: path.join(dataRoot, 'opt', 'dashou', 'app'),
    python: resolvePython38Compiler()
  })
  await copy(nodeArchive, path.join(dataRoot, 'opt', 'dashou', 'vendor', 'node-linux-x64.tar.xz'))
  for (const wheel of pythonWheels) {
    await copy(path.join(wheelDirectory, wheel.file), path.join(dataRoot, 'opt', 'dashou', 'vendor', 'python-wheels', wheel.file))
  }
  for (const [source, name] of [
    ['dashouctl', 'dashouctl'],
    ['doctor.sh', 'doctor.sh'],
    ['acceptance-test.sh', 'acceptance-test.sh']
  ]) {
    await copy(path.join(repository, 'deploy', 'kylin', source), path.join(dataRoot, 'opt', 'dashou', 'bin', name))
  }
  await copy(path.join(repository, 'deploy', 'kylin', 'deb', 'dashou'), path.join(dataRoot, 'usr', 'bin', 'dashou'))
  await copy(path.join(repository, 'deploy', 'kylin', 'deb', 'dashou.service'), path.join(dataRoot, 'usr', 'lib', 'systemd', 'user', 'dashou.service'))
  await copy(path.join(repository, 'deploy', 'kylin', 'deb', 'dashou.desktop'), path.join(dataRoot, 'usr', 'share', 'applications', 'dashou.desktop'))
  await copy(path.join(repository, 'logo-removebg.png'), path.join(dataRoot, 'usr', 'share', 'pixmaps', 'dashou.png'))
  await copy(path.join(repository, 'deploy', 'kylin', 'deb', 'copyright'), path.join(dataRoot, 'usr', 'share', 'doc', 'dashou-coding-agent', 'copyright'))
  await fs.writeFile(path.join(dataRoot, 'opt', 'dashou', 'VERSION'), `${version}\n`, 'utf8')
  const appDigest = await hashTree(path.join(dataRoot, 'opt', 'dashou', 'app'))
  const buildId = crypto.createHash('sha256')
    .update(JSON.stringify({ version, appDigest, nodeDigest, wheelDigests }))
    .digest('hex')
    .slice(0, 12)
  await fs.writeFile(path.join(dataRoot, 'opt', 'dashou', 'BUILD_ID'), `${buildId}\n`, 'utf8')
  await fs.writeFile(path.join(dataRoot, 'opt', 'dashou', 'MANIFEST.json'), JSON.stringify({
    product: 'Rodya · 罗佳',
    version,
    buildId,
    gitCommit: gitCommit(),
    target: 'Kylin V10 / Hygon x86_64',
    appSha256: appDigest,
    node: { version: nodeVersion, sha256: nodeDigest },
    python: { version: '3.8 (Kylin system runtime)' },
    docx: { pythonDocx: '1.1.2', lxml: '6.1.1', wheels: wheelDigests },
    database: { driver: 'node-oracledb 6.10.0 Thin', compatibility: 'Oracle Database' },
    structuredData: { formats: ['xlsx', 'csv', 'tsv', 'xml'], packages: runtimeNodePackages },
    codeProtection,
    builtAt: new Date().toISOString()
  }, null, 2), 'utf8')

  for (const name of ['postinst', 'prerm', 'postrm']) {
    await copy(path.join(repository, 'deploy', 'kylin', 'deb', name), path.join(controlRoot, name))
  }
  const installedSize = Math.ceil(await directorySize(dataRoot) / 1024)
  const control = [
    'Package: dashou-coding-agent',
    `Version: ${debVersion}`,
    'Section: devel',
    'Priority: optional',
    'Architecture: amd64',
    'Maintainer: Rodya Development Team',
    `X-Dashou-Build-ID: ${buildId}`,
    'Depends: bash, bubblewrap, curl, git, libc6 (>= 2.28), libstdc++6, python3 (>= 3.8), python3 (<< 3.9), tar, unzip, xz-utils',
    `Installed-Size: ${installedSize}`,
    'Description: Rodya local coding and document agent',
    ' Browser-based UI with a local Node.js Core for authorized workspaces.',
    ''
  ].join('\n')
  await fs.writeFile(path.join(controlRoot, 'control'), control, 'utf8')

  const debianBinary = path.join(workDirectory, 'debian-binary')
  const controlArchive = path.join(workDirectory, 'control.tar.gz')
  const dataArchive = path.join(workDirectory, 'data.tar.gz')
  await fs.writeFile(debianBinary, '2.0\n', 'ascii')
  await createTarGz(controlRoot, controlArchive)
  await createTarGz(dataRoot, dataArchive)
  await createAr(outputFile, [
    { name: 'debian-binary', path: debianBinary },
    { name: 'control.tar.gz', path: controlArchive },
    { name: 'data.tar.gz', path: dataArchive }
  ])
  const digest = crypto.createHash('sha256').update(await fs.readFile(outputFile)).digest('hex')
  await fs.writeFile(`${outputFile}.sha256`, `${digest}  ${path.basename(outputFile)}\n`, 'utf8')
  await fs.rm(workDirectory, { recursive: true, force: true })
  console.log(`一键安装包：${outputFile}`)
  console.log(`  SHA-256 ${digest}`)
}

main().catch(error => {
  console.error(error.stack || error.message)
  process.exitCode = 1
})
