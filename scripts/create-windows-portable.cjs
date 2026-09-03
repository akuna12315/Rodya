const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

async function exists(target) {
  return fs.stat(target).then(() => true, () => false)
}

async function sha256(target) {
  return crypto.createHash('sha256').update(await fs.readFile(target)).digest('hex')
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', windowsHide: true, stdio: 'pipe' })
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || `${command} 执行失败（${result.status}）`)
}

async function verifyOfflineRuntime(stagingDirectory) {
  const required = [
    'dashou.cmd',
    'dashouctl.cjs',
    'dashou-open.vbs',
    'MANIFEST.json',
    path.join('runtime', 'node', 'node.exe'),
    path.join('runtime', 'git', 'cmd', 'git.exe'),
    path.join('runtime', 'python', 'python.exe'),
    path.join('runtime', 'python', 'Lib', 'site-packages', 'docx'),
    path.join('runtime', 'python', 'Lib', 'site-packages', 'lxml'),
    path.join('app', 'dist', 'index.html'),
    path.join('app', 'core', 'server.cjs'),
    path.join('app', 'extensions', 'evidence-graph', 'engine.cjs'),
    path.join('app', 'node_modules', 'oracledb')
  ]
  for (const relativePath of required) {
    if (!await exists(path.join(stagingDirectory, relativePath))) {
      throw new Error(`便携版缺少离线运行依赖：${relativePath}`)
    }
  }
}

async function verifyStagingManifest(stagingDirectory, version, windows7) {
  let manifest
  try { manifest = JSON.parse(await fs.readFile(path.join(stagingDirectory, 'MANIFEST.json'), 'utf8')) } catch {
    throw new Error('便携版暂存目录的 MANIFEST.json 无效，请先重新构建安装包。')
  }
  if (manifest.version !== version) throw new Error(`便携版暂存目录版本陈旧：期望 ${version}，实际 ${manifest.version || '未知'}。`)
  const expectedTarget = windows7 ? 'Windows 7 SP1 x64 compatibility build' : 'Windows 10/11 x64'
  if (manifest.target !== expectedTarget) throw new Error(`便携版暂存目录目标不匹配：期望 ${expectedTarget}，实际 ${manifest.target || '未知'}。`)
}

async function createWindowsPortable({ stagingDirectory, outputDirectory, version, windows7 = false }) {
  if (process.platform !== 'win32') throw new Error('Windows 便携包必须在 Windows 构建机上生成。')
  await verifyOfflineRuntime(stagingDirectory)
  await verifyStagingManifest(stagingDirectory, version, windows7)

  const targetName = windows7 ? 'windows7-x64' : 'windows-x64'
  const folderName = `Rodya-${version}-${targetName}-portable`
  const workRoot = path.join(path.dirname(stagingDirectory), '.portable')
  const portableRoot = path.join(workRoot, folderName)
  const archive = path.join(outputDirectory, `${folderName}.zip`)

  await fs.rm(workRoot, { recursive: true, force: true })
  await fs.mkdir(workRoot, { recursive: true })
  await fs.cp(stagingDirectory, portableRoot, { recursive: true, force: true })
  await fs.writeFile(path.join(portableRoot, 'Start-Rodya.cmd'), '@echo off\r\ncall "%~dp0dashou.cmd" open\r\n', 'utf8')
  await fs.writeFile(path.join(portableRoot, 'Diagnose-Rodya.cmd'), '@echo off\r\ncall "%~dp0dashou.cmd" doctor\r\npause\r\n', 'utf8')
  await fs.writeFile(path.join(portableRoot, 'Stop-Rodya.cmd'), '@echo off\r\ncall "%~dp0dashou.cmd" stop\r\n', 'utf8')
  await fs.writeFile(path.join(portableRoot, 'README-PORTABLE.txt'), `\ufeffRodya · 罗佳 ${version} 离线便携版\r\n\r\n1. 将整个文件夹解压到本地磁盘。\r\n2. 双击“Start-Rodya.cmd”启动。\r\n3. 如无法启动，双击“Diagnose-Rodya.cmd”诊断。\r\n4. 需要停止后台服务时，双击“Stop-Rodya.cmd”。\r\n\r\n本包已内置 Node.js、Git、Python、Word 导出依赖和应用运行依赖。\r\n目标电脑无需联网，无需运行 npm install 或 pip install。\r\n请勿只复制单个启动脚本，必须保留整个目录结构。\r\n`, 'utf8')

  await fs.rm(archive, { force: true })
  run('tar.exe', ['-a', '-cf', archive, '-C', workRoot, folderName], outputDirectory)
  const digest = await sha256(archive)
  await fs.writeFile(`${archive}.sha256`, `${digest}  ${path.basename(archive)}\n`, 'utf8')
  return { archive, digest, folderName }
}

async function main() {
  const repository = path.resolve(__dirname, '..')
  const packageJson = require(path.join(repository, 'package.json'))
  const windows7 = process.env.DASHOU_WINDOWS7 === '1'
  const outputDirectory = path.join(repository, 'release')
  const stagingDirectory = path.join(outputDirectory, windows7 ? '.windows7-package' : '.windows-package', 'Dashou')
  const result = await createWindowsPortable({ stagingDirectory, outputDirectory, version: packageJson.version, windows7 })
  console.log(`Windows 离线便携包：${result.archive}`)
  console.log(`  SHA-256 ${result.digest}`)
}

if (require.main === module) main().catch(error => {
  console.error(error.stack || error.message)
  process.exitCode = 1
})

module.exports = { createWindowsPortable, verifyOfflineRuntime, verifyStagingManifest }
