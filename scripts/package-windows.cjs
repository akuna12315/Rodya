const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { copyRuntimeNodeDependencies } = require('./copy-runtime-node-dependencies.cjs')
const { protectReleaseCode } = require('./protect-release-code.cjs')
const { RELEASE_CONTENTS, verifyRuntimeFiles } = require('./release-contents.cjs')
const { createWindowsPortable } = require('./create-windows-portable.cjs')

const repository = path.resolve(__dirname, '..')
const packageJson = require(path.join(repository, 'package.json'))
const version = packageJson.version
const windows7 = process.env.DASHOU_WINDOWS7 === '1'
const outputDirectory = path.join(repository, 'release')
const cacheDirectory = path.join(repository, '.cache', windows7 ? 'windows7-runtime' : 'windows-runtime')
const workDirectory = path.join(outputDirectory, windows7 ? '.windows7-package' : '.windows-package')
const stagingDirectory = path.join(workDirectory, 'Dashou')
const nodeVersion = windows7 ? '12.22.12' : '24.18.0'
const pythonVersion = windows7 ? '3.8.5' : '3.11.9'
const gitVersion = windows7 ? '2.46.2' : '2.55.0.3'

const artifacts = {
  node: {
    file: `node-v${nodeVersion}-win-x64.zip`,
    url: `https://nodejs.org/dist/v${nodeVersion}/node-v${nodeVersion}-win-x64.zip`,
    sha256: windows7 ? '09639bac66d4dc4dd52179968209413ad4b7360e917dcbe8834052a4b936a087' : '0ae68406b42d7725661da979b1403ec9926da205c6770827f33aac9d8f26e821'
  },
  python: {
    file: windows7 ? `python-${pythonVersion}-embed-amd64.zip` : `python-${pythonVersion}-embeddable-amd64.zip`,
    url: `https://www.python.org/ftp/python/${pythonVersion}/python-${pythonVersion}-${windows7 ? 'embed' : 'embeddable'}-amd64.zip`,
    sha256: windows7 ? 'de59a3544c17dd091c08a6a061fb2660d3bdbd667ed6617b01189a86c18ac2c0' : '33b448f95fecb7c6f802157dbd5e6b40a2ad9bfc8b95ca634a06ba4073ad1ac0'
  },
  git: {
    file: `MinGit-${gitVersion}-64-bit.zip`,
    url: windows7 ? `https://github.com/git-for-windows/git/releases/download/v2.46.2.windows.1/MinGit-${gitVersion}-64-bit.zip` : `https://github.com/git-for-windows/git/releases/download/v2.55.0.windows.3/MinGit-${gitVersion}-64-bit.zip`,
    sha256: windows7 ? '0dca60869825ceb8b6108be69f0c536174fbca45e11300f2c14c34632d8238ed' : 'f48e2d2dc74a24454adc6d8fd0ac25bf9c2386f19cfb06202b9465aaad4f9f05'
  },
  oracleLegacy: {
    file: 'oracledb-5.5.0.tgz',
    url: 'https://registry.npmjs.org/oracledb/-/oracledb-5.5.0.tgz',
    sha256: '8926ee5e73e25c40cf62baf1533e17c2a73c0061310177cfdf9732dad86ba305'
  },
  ucrtWin7: {
    file: 'Windows6.1-KB3118401-x64.msu',
    url: 'https://download.microsoft.com/download/d/1/0/d107eb4d-2295-4127-a187-97fb290d7a3f/Windows6.1-KB3118401-x64.msu',
    sha256: '145623e0b85037b90e1ef5c45aee1aaa4120c4d12a388d94c48cfbb083e914e4'
  },
  servicingStackWin7: {
    file: 'Windows6.1-KB4490628-x64.msu',
    url: 'https://catalog.s.download.windowsupdate.com/c/msdownload/update/software/secu/2019/03/windows6.1-kb4490628-x64_d3de52d6987f7c8bdc2c015dca69eac96047c76e.msu',
    sha256: '8075f6d889bcb27be6f52ed47081675e5bb8a5390f2f5bfe4ec27a2bb70cbf5e'
  },
  sha2Win7: {
    file: 'Windows6.1-KB4474419-v3-x64.msu',
    url: 'https://catalog.s.download.windowsupdate.com/c/msdownload/update/software/secu/2019/09/windows6.1-kb4474419-v3-x64_b5614c6cea5cb4e198717789633dca16308ef79c.msu',
    sha256: '99312df792b376f02e25607d2eb3355725c47d124d8da253193195515fe90213'
  }
}

const pythonWheels = [
  {
    file: windows7 ? 'lxml-4.9.4-cp38-cp38-win_amd64.whl' : 'lxml-6.1.1-cp311-cp311-win_amd64.whl',
    url: windows7 ? 'https://files.pythonhosted.org/packages/43/a0/353f386013fb53575f1b23ac443e77fd4689a20ca2b8faa9649ba6663f0d/lxml-4.9.4-cp38-cp38-win_amd64.whl' : 'https://files.pythonhosted.org/packages/61/9d/2e2f7d876349f45e0f3e29f72da311668853d59b58d473a2dea4f0160135/lxml-6.1.1-cp311-cp311-win_amd64.whl',
    sha256: windows7 ? '701847a7aaefef121c5c0d855b2affa5f9bd45196ef00266724a80e439220e46' : 'abbefa31eee84842140f67acef1c828e28bba8bbf0c3bc6e5492a9af88152c28'
  },
  {
    file: 'python_docx-1.1.2-py3-none-any.whl',
    url: 'https://files.pythonhosted.org/packages/3e/3d/330d9efbdb816d3f60bf2ad92f05e1708e4a1b9abe80461ac3444c83f749/python_docx-1.1.2-py3-none-any.whl',
    sha256: '08c20d6058916fb19853fcf080f7f42b6270d89eac9fa5f8c15f691c0017fabe'
  },
  {
    file: 'typing_extensions-4.13.2-py3-none-any.whl',
    url: 'https://files.pythonhosted.org/packages/8b/54/b1ae86c0973cc6f0210b53d508ca3641fb6d0c56823f288d108bc7ab3cc8/typing_extensions-4.13.2-py3-none-any.whl',
    sha256: 'a439e7c04b49fec3e5d3e2beaa21755cadbbdc391694e28ccdd36ca4a1408f8c'
  }
]

async function exists(target) {
  return fs.stat(target).then(() => true, () => false)
}

async function sha256(target) {
  return crypto.createHash('sha256').update(await fs.readFile(target)).digest('hex')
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

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: repository,
    encoding: 'utf8',
    windowsHide: true,
    stdio: options.capture ? 'pipe' : 'inherit'
  })
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || `${command} 执行失败（${result.status}）`)
  }
  return result
}

async function ensureArtifact(spec, override = '') {
  if (override) {
    const source = path.resolve(override)
    if (!await exists(source)) throw new Error(`指定的离线文件不存在：${source}`)
    const digest = await sha256(source)
    if (digest !== spec.sha256) throw new Error(`${spec.file} 校验失败：${digest}`)
    return source
  }
  await fs.mkdir(cacheDirectory, { recursive: true })
  const target = path.join(cacheDirectory, spec.file)
  if (await exists(target)) {
    const digest = await sha256(target)
    if (digest === spec.sha256) return target
    await fs.rm(target, { force: true })
  }
  if (process.env.DASHOU_OFFLINE === '1') throw new Error(`离线模式缺少：${target}`)
  const partial = `${target}.part`
  let lastError
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt === 1) {
      console.warn(`${spec.file} 的断点缓存无效，删除后执行一次干净下载。`)
      await fs.rm(partial, { force: true })
    }
    try {
      console.log(`下载 ${spec.file}…`)
      run('curl.exe', ['-fL', '--retry', '8', '--retry-all-errors', '-C', '-', '-o', partial, spec.url])
      const digest = await sha256(partial)
      if (digest !== spec.sha256) throw new Error(`${spec.file} 校验失败：期望 ${spec.sha256}，实际 ${digest}`)
      await fs.rename(partial, target)
      return target
    } catch (error) {
      lastError = error
    }
  }
  throw lastError
}

async function extractZip(archive, destination) {
  await fs.mkdir(destination, { recursive: true })
  run('tar.exe', ['-xf', archive, '-C', destination])
}

async function copyApp(legacyOracleArchive = null) {
  const appRoot = path.join(stagingDirectory, 'app')
  await fs.mkdir(appRoot, { recursive: true })
  for (const entry of RELEASE_CONTENTS) {
    const source = path.join(repository, entry)
    if (!await exists(source)) throw new Error(`缺少发布内容：${entry}`)
    await fs.cp(source, path.join(appRoot, entry), {
      recursive: true,
      force: true,
      filter: item => !['__pycache__', '.pytest_cache'].includes(path.basename(item)) && !item.endsWith('.pyc')
    })
  }
  await verifyRuntimeFiles(appRoot, exists)
  await copyRuntimeNodeDependencies(repository, path.join(appRoot, 'node_modules'))
  if (windows7) {
    const oracleDirectory = path.join(appRoot, 'node_modules', 'oracledb')
    const oracleExtract = path.join(workDirectory, 'oracle-legacy')
    await fs.rm(oracleDirectory, { recursive: true, force: true })
    await fs.mkdir(oracleExtract, { recursive: true })
    run('tar.exe', ['-xzf', legacyOracleArchive, '-C', oracleExtract])
    await fs.cp(path.join(oracleExtract, 'package'), oracleDirectory, { recursive: true, force: true })
    const babel = require('@babel/core')
    const coreDirectory = path.join(appRoot, 'core')
    for (const entry of await fs.readdir(coreDirectory)) {
      if (!entry.endsWith('.cjs')) continue
      const target = path.join(coreDirectory, entry)
      const source = (await fs.readFile(target, 'utf8'))
        .replace(/require\((['"])node:/g, 'require($1')
        .replace(/require\((['"])fs\/promises\1\)/g, "require('fs').promises")
      const transformed = babel.transformSync(source, {
        filename: target,
        babelrc: false,
        configFile: false,
        sourceType: 'script',
        presets: [[require('@babel/preset-env'), { targets: { node: '12.22' }, modules: 'commonjs', bugfixes: true }]],
        comments: true,
        compact: false
      })
      await fs.writeFile(target, transformed.code, 'utf8')
    }
  }
}

async function installNode(nodeArchive) {
  const target = path.join(stagingDirectory, 'runtime', 'node')
  const localNode = process.env.DASHOU_WINDOWS_NODE_EXE
  await fs.mkdir(target, { recursive: true })
  if (localNode) {
    const executable = path.resolve(localNode)
    const output = spawnSync(executable, ['--version'], { encoding: 'utf8', windowsHide: true })
    const expectedMajor = windows7 ? 12 : 24
    if (output.status !== 0 || Number(String(output.stdout).match(/^v(\d+)/)?.[1]) !== expectedMajor) {
      throw new Error(`DASHOU_WINDOWS_NODE_EXE 必须指向 Node.js ${expectedMajor}.x。`)
    }
    const license = process.env.DASHOU_WINDOWS_NODE_LICENSE
      ? path.resolve(process.env.DASHOU_WINDOWS_NODE_LICENSE)
      : path.join(path.dirname(executable), 'LICENSE')
    if (!await exists(license)) {
      throw new Error('本机 Node.js 覆盖缺少 LICENSE；请设置 DASHOU_WINDOWS_NODE_LICENSE。')
    }
    await fs.copyFile(executable, path.join(target, 'node.exe'))
    await fs.copyFile(license, path.join(target, 'LICENSE'))
    return { version: String(output.stdout).trim(), sha256: await sha256(executable), source: 'local-override' }
  }
  const temporary = path.join(workDirectory, 'node-extract')
  await extractZip(nodeArchive, temporary)
  const folders = await fs.readdir(temporary, { withFileTypes: true })
  const root = folders.find(item => item.isDirectory())?.name
  if (!root) throw new Error('Node.js 压缩包结构无效。')
  await fs.cp(path.join(temporary, root), target, { recursive: true, force: true })
  return { version: `v${nodeVersion}`, sha256: artifacts.node.sha256, source: artifacts.node.file }
}

async function installPython(pythonArchive, wheels) {
  const target = path.join(stagingDirectory, 'runtime', 'python')
  const sitePackages = path.join(target, 'Lib', 'site-packages')
  await extractZip(pythonArchive, target)
  await fs.mkdir(sitePackages, { recursive: true })
  for (const wheel of wheels) await extractZip(wheel, sitePackages)
  const pthFile = path.join(target, windows7 ? 'python38._pth' : 'python311._pth')
  let pth = await fs.readFile(pthFile, 'utf8')
  if (!pth.includes('Lib\\site-packages')) pth += '\nLib\\site-packages\n'
  pth = pth.replace(/^#import site$/m, 'import site')
  await fs.writeFile(pthFile, pth.replace(/\r?\n/g, '\r\n'), 'utf8')
}

async function installGit(gitArchive) {
  const target = path.join(stagingDirectory, 'runtime', 'git')
  const localGit = process.env.DASHOU_WINDOWS_GIT_DIR
  if (localGit) {
    const source = path.resolve(localGit)
    for (const entry of ['bin', 'cmd', 'etc', 'mingw64', 'usr', 'LICENSE.txt']) {
      const item = path.join(source, entry)
      if (!await exists(item)) throw new Error(`本机 Git 目录缺少：${item}`)
      await fs.cp(item, path.join(target, entry), { recursive: true, force: true })
    }
    const versionOutput = spawnSync(path.join(target, 'cmd', 'git.exe'), ['--version'], {
      encoding: 'utf8',
      windowsHide: true
    })
    if (versionOutput.status !== 0) throw new Error('本机 Git 运行时复制后无法执行。')
    return { version: String(versionOutput.stdout).trim(), sha256: await hashTree(target), source: 'local-override' }
  }
  await extractZip(gitArchive, target)
  const versionOutput = spawnSync(path.join(target, 'cmd', 'git.exe'), ['--version'], {
    encoding: 'utf8',
    windowsHide: true
  })
  if (versionOutput.status !== 0) throw new Error('MinGit 解压后无法执行。')
  return { version: String(versionOutput.stdout).trim(), sha256: artifacts.git.sha256, source: artifacts.git.file }
}

async function findInnoCompiler() {
  const candidates = [
    process.env.INNO_SETUP_COMPILER,
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Inno Setup 6', 'ISCC.exe'),
    'C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe',
    'C:\\Program Files\\Inno Setup 6\\ISCC.exe'
  ].filter(Boolean)
  for (const candidate of candidates) if (await exists(candidate)) return candidate
  throw new Error('未找到 Inno Setup 6。请安装后设置 INNO_SETUP_COMPILER，或执行 winget install JRSoftware.InnoSetup。')
}

async function findSignTool() {
  if (process.env.DASHOU_WINDOWS_SIGNTOOL && await exists(process.env.DASHOU_WINDOWS_SIGNTOOL)) {
    return process.env.DASHOU_WINDOWS_SIGNTOOL
  }
  const kits = path.join(process.env['ProgramFiles(x86)'] || '', 'Windows Kits', '10', 'bin')
  if (!await exists(kits)) return ''
  const versions = (await fs.readdir(kits, { withFileTypes: true }))
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
  for (const versionDirectory of versions) {
    const candidate = path.join(kits, versionDirectory, 'x64', 'signtool.exe')
    if (await exists(candidate)) return candidate
  }
  return ''
}

async function signInstaller(installer) {
  const thumbprint = String(process.env.DASHOU_WINDOWS_CERT_THUMBPRINT || '').replace(/\s+/g, '')
  if (!thumbprint) {
    if (process.env.DASHOU_REQUIRE_SIGNING === '1') {
      throw new Error('正式发布要求签名，但没有设置 DASHOU_WINDOWS_CERT_THUMBPRINT。')
    }
    return false
  }
  const signtool = await findSignTool()
  if (!signtool) throw new Error('已配置签名证书，但没有找到 Windows SDK signtool.exe。')
  const timestamp = process.env.DASHOU_WINDOWS_TIMESTAMP_URL || 'http://timestamp.digicert.com'
  run(signtool, ['sign', '/sha1', thumbprint, '/fd', 'SHA256', '/tr', timestamp, '/td', 'SHA256', installer])
  run(signtool, ['verify', '/pa', '/v', installer])
  return true
}

function innoPath(value) {
  return String(value).replace(/\\/g, '\\\\')
}

async function prepareInstaller(iconFile, iscc) {
  const template = await fs.readFile(path.join(repository, 'deploy', 'windows', 'installer.iss.in'), 'utf8')
  const outputName = `dashou-coding-agent-${version}-${windows7 ? 'windows7' : 'windows'}-x64-setup`
  const numeric = version.match(/^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/)
  if (!numeric) throw new Error(`无法转换 Windows 版本号：${version}`)
  const numericVersion = `${numeric[1]}.${numeric[2]}.${numeric[3]}.${numeric[4] || 0}`
  const rendered = template
    .replaceAll('@VERSION@', version)
    .replaceAll('@NUMERIC_VERSION@', numericVersion)
    .replaceAll('@OUTPUT_DIR@', innoPath(outputDirectory))
    .replaceAll('@OUTPUT_NAME@', outputName)
    .replaceAll('@ICON_FILE@', innoPath(iconFile))
    .replaceAll('@STAGING_DIR@', innoPath(stagingDirectory))
    .replaceAll('@PRIVILEGES_REQUIRED@', windows7 ? 'admin' : 'lowest')
    .replace('@WIN7_UCRT_RUN@', windows7
      ? [
          'Filename: "{sys}\\wusa.exe"; Parameters: """{app}\\prerequisites\\Windows6.1-KB4490628-x64.msu"" /quiet /norestart"; StatusMsg: "正在安装 Windows 7 服务堆栈更新…"; Flags: waituntilterminated',
          'Filename: "{sys}\\wusa.exe"; Parameters: """{app}\\prerequisites\\Windows6.1-KB4474419-v3-x64.msu"" /quiet /norestart"; StatusMsg: "正在安装 Windows 7 SHA-2 支持…"; Flags: waituntilterminated',
          'Filename: "{sys}\\wusa.exe"; Parameters: """{app}\\prerequisites\\Windows6.1-KB3118401-x64.msu"" /quiet /norestart"; StatusMsg: "正在安装 Windows 7 Universal C Runtime…"; Flags: waituntilterminated; Check: NeedsWin7Ucrt'
        ].join('\n')
      : '')
    .replace('ArchitecturesAllowed=x64compatible', `MinVersion=${windows7 ? '6.1sp1' : '10.0'}\nArchitecturesAllowed=x64compatible`)
    .replace(windows7 ? 'AppId={{C61FDF4A-3F74-4C49-9B33-0DAA889BC34E}' : '__no_win7_appid__', 'AppId={{9F6F19D6-57C3-4D75-B21B-B3A7E5AB88E7}')
    .replace(windows7 ? '#define MyAppName "Rodya · 罗佳"' : '__no_win7_name__', '#define MyAppName "Rodya · 罗佳（Win7兼容版）"')
    .replace(windows7 ? 'DefaultDirName={localappdata}\\Programs\\Dashou' : '__no_win7_dir__', 'DefaultDirName={autopf}\\Rodya-Win7')
    .replaceAll(windows7 ? '{autodesktop}' : '__no_win7_desktop__', '{commondesktop}')
    .replaceAll(windows7 ? '{userstartup}' : '__no_win7_startup__', '{commonstartup}')
  const script = path.join(workDirectory, 'dashou-installer.iss')
  await fs.writeFile(script, rendered, 'utf8')
  run(iscc, [script])
  const installer = path.join(outputDirectory, `${outputName}.exe`)
  const signed = await signInstaller(installer)
  const digest = await sha256(installer)
  await fs.writeFile(`${installer}.sha256`, `${digest}  ${path.basename(installer)}\n`, 'utf8')
  return { installer, digest, signed }
}

async function main() {
  if (process.platform !== 'win32') throw new Error('Windows 安装包必须在 Windows x64 构建机上生成。')
  await fs.rm(workDirectory, { recursive: true, force: true })
  await fs.mkdir(stagingDirectory, { recursive: true })

  const pythonArchive = await ensureArtifact(artifacts.python, process.env.DASHOU_WINDOWS_PYTHON_ARCHIVE)
  const gitArchive = process.env.DASHOU_WINDOWS_GIT_DIR
    ? null
    : await ensureArtifact(artifacts.git, process.env.DASHOU_WINDOWS_GIT_ARCHIVE)
  const nodeArchive = process.env.DASHOU_WINDOWS_NODE_EXE
    ? null
    : await ensureArtifact(artifacts.node, process.env.DASHOU_WINDOWS_NODE_ARCHIVE)
  const wheels = []
  for (const wheel of pythonWheels) wheels.push(await ensureArtifact(wheel))

  const legacyOracleArchive = windows7 ? await ensureArtifact(artifacts.oracleLegacy, process.env.DASHOU_WINDOWS7_ORACLE_ARCHIVE) : null
  const win7Prerequisites = windows7
    ? [
        [artifacts.servicingStackWin7, process.env.DASHOU_WINDOWS7_SERVICING_STACK_MSU],
        [artifacts.sha2Win7, process.env.DASHOU_WINDOWS7_SHA2_MSU],
        [artifacts.ucrtWin7, process.env.DASHOU_WINDOWS7_UCRT_MSU]
      ]
    : []
  const prerequisiteArchives = []
  for (const [artifact, override] of win7Prerequisites) {
    prerequisiteArchives.push([artifact, await ensureArtifact(artifact, override)])
  }
  await copyApp(legacyOracleArchive)
  const nodeRuntime = await installNode(nodeArchive)
  await installPython(pythonArchive, wheels)
  const gitRuntime = await installGit(gitArchive)
  await fs.cp(path.join(repository, 'deploy', 'windows'), stagingDirectory, {
    recursive: true,
    filter: item => !item.endsWith('.in')
  })
  if (prerequisiteArchives.length) {
    const prerequisiteDirectory = path.join(stagingDirectory, 'prerequisites')
    await fs.mkdir(prerequisiteDirectory, { recursive: true })
    for (const [artifact, archive] of prerequisiteArchives) {
      await fs.copyFile(archive, path.join(prerequisiteDirectory, artifact.file))
    }
  }
  if (windows7) {
    const controller = path.join(stagingDirectory, 'dashouctl.cjs')
    let source = (await fs.readFile(controller, 'utf8'))
      .replace(/require\((['"])node:/g, 'require($1')
      .replace(/require\((['"])fs\/promises\1\)/g, "require('fs').promises")
    source = source.replace("path.join(appDirectory, 'core', 'server.cjs')", "path.join(appDirectory, 'core', 'win7-bootstrap.cjs')")
    source = source.replace("const logFile = path.join(stateDirectory, 'core.log')", "const logFile = path.join(stateDirectory, 'core.log')\nif (!fsPromises.rm) fsPromises.rm = async (target, options = {}) => { try { const stat = await fsPromises.lstat(target); if (stat.isDirectory()) return fsPromises.rmdir(target, { recursive: Boolean(options.recursive) }); return fsPromises.unlink(target) } catch (error) { if (options.force && error.code === 'ENOENT') return; throw error } }")
    const transformed = require('@babel/core').transformSync(source, { filename: controller, babelrc: false, configFile: false, sourceType: 'script', presets: [[require('@babel/preset-env'), { targets: { node: '12.22' }, modules: 'commonjs', bugfixes: true }]] })
    await fs.writeFile(controller, transformed.code, 'utf8')
  }
  const codeProtection = await protectReleaseCode({
    appRoot: path.join(stagingDirectory, 'app'),
    additionalJavaScript: [path.join(stagingDirectory, 'dashouctl.cjs')],
    nodeExecutable: path.join(stagingDirectory, 'runtime', 'node', 'node.exe'),
    python: { command: path.join(stagingDirectory, 'runtime', 'python', 'python.exe'), args: [] }
  })
  await fs.copyFile(path.join(repository, 'deploy', 'windows', 'dashou.ico'), path.join(stagingDirectory, 'dashou.ico'))
  const appDigest = await hashTree(path.join(stagingDirectory, 'app'))
  const buildId = crypto.createHash('sha256')
    .update(JSON.stringify({
      version,
      appDigest,
      node: nodeRuntime.sha256,
      python: artifacts.python.sha256,
      git: gitRuntime.sha256,
      wheels: pythonWheels.map(wheel => wheel.sha256)
    }))
    .digest('hex')
    .slice(0, 12)
  await fs.writeFile(path.join(stagingDirectory, 'MANIFEST.json'), JSON.stringify({
    product: 'Rodya · 罗佳',
    version,
    buildId,
    gitCommit: gitCommit(),
    target: windows7 ? 'Windows 7 SP1 x64 compatibility build' : 'Windows 10/11 x64',
    appSha256: appDigest,
    node: nodeRuntime,
    python: { version: pythonVersion, sha256: artifacts.python.sha256 },
    git: gitRuntime,
    codeProtection,
    prerequisites: windows7 ? {
      servicingStack: { kb: 'KB4490628', sha256: artifacts.servicingStackWin7.sha256, bundled: true },
      sha2CodeSigning: { kb: 'KB4474419', sha256: artifacts.sha2Win7.sha256, bundled: true },
      universalCrt: { kb: 'KB3118401', sha256: artifacts.ucrtWin7.sha256, bundled: true }
    } : {},
    docx: { pythonDocx: '1.1.2', lxml: windows7 ? '4.9.4' : '6.1.1', wheels: Object.fromEntries(pythonWheels.map(wheel => [wheel.file, wheel.sha256])) },
    database: windows7 ? { driver: 'node-oracledb 5.5.0 Thick', compatibility: 'Oracle Database', requirement: 'Oracle Instant Client must be installed separately' } : { driver: 'node-oracledb 6.10.0 Thin', compatibility: 'Oracle Database' },
    builtAt: new Date().toISOString()
  }, null, 2), 'utf8')

  const pythonCheck = run(path.join(stagingDirectory, 'runtime', 'python', 'python.exe'), [
    '-c', 'import docx,lxml; print(docx.__version__, lxml.__version__)'
  ], { capture: true })
  if (!pythonCheck.stdout.includes(`1.1.2 ${windows7 ? '4.9.4' : '6.1.1'}`)) throw new Error(`Word 依赖验收失败：${pythonCheck.stdout}`)
  const pythonVersionCheck = run(path.join(stagingDirectory, 'runtime', 'python', 'python.exe'), ['--version'], { capture: true })
  if (!String(pythonVersionCheck.stdout || pythonVersionCheck.stderr).includes(`Python ${pythonVersion}`)) throw new Error(`Python 版本验收失败：必须为 ${pythonVersion}`)
  const gitCheck = run(path.join(stagingDirectory, 'runtime', 'git', 'cmd', 'git.exe'), ['--version'], { capture: true })
  if (!gitCheck.stdout.includes(`git version ${windows7 ? '2.46.2' : '2.55.0'}`)) throw new Error(`便携 Git 版本验收失败：${gitCheck.stdout}`)
  if (windows7) {
    const syntaxCheck = run(path.join(stagingDirectory, 'runtime', 'node', 'node.exe'), ['--check', path.join(stagingDirectory, 'app', 'core', 'win7-bootstrap.cjs')], { capture: true })
    if (syntaxCheck.status !== 0) throw new Error('Node 12 兼容入口语法验收失败。')
    run(path.join(stagingDirectory, 'runtime', 'node', 'node.exe'), ['--check', path.join(stagingDirectory, 'dashouctl.cjs')], { capture: true })
  }

  const iscc = await findInnoCompiler()
  const icon = path.join(repository, 'deploy', 'windows', 'dashou.ico')
  const result = await prepareInstaller(icon, iscc)
  console.log(`Windows 一键安装包：${result.installer}`)
  console.log(`  SHA-256 ${result.digest}`)
  console.log(`  Authenticode ${result.signed ? '已签名并验证' : '未签名（Beta）'}`)
  const portable = await createWindowsPortable({ stagingDirectory, outputDirectory, version, windows7 })
  console.log(`Windows 离线便携包：${portable.archive}`)
  console.log(`  SHA-256 ${portable.digest}`)
}

main().catch(error => {
  console.error(error.stack || error.message)
  process.exitCode = 1
})
