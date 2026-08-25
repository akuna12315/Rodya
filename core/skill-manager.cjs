const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { ensurePrivateDirectory, secureExistingFile, writePrivateFile } = require('./secure-storage.cjs')

const SKILL_FILE = 'SKILL.md'
const MAX_SKILL_BYTES = 64 * 1024
const INSTALL_MANIFEST = '.dashou-install.json'
const MAX_INSTALL_BYTES = 5 * 1024 * 1024
const MAX_INSTALL_FILES = 200
const MAX_INSTALL_FILE_BYTES = 1024 * 1024

function isInside(parent, candidate) {
  const relative = path.relative(parent, candidate)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

function parseFrontmatter(content, fallbackName) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  const metadata = {}
  if (match) {
    for (const line of match[1].split(/\r?\n/)) {
      const separator = line.indexOf(':')
      if (separator > 0) metadata[line.slice(0, separator).trim().toLowerCase()] = line.slice(separator + 1).trim().replace(/^['"]|['"]$/g, '')
    }
  }
  const body = content.slice(match ? match[0].length : 0).trim()
  return {
    name: (metadata.name || fallbackName).slice(0, 80),
    description: (metadata.description || body.split(/\r?\n/).find(line => line.trim()) || 'No description provided.').slice(0, 240),
    body
  }
}

function skillFolderName(value) {
  const normalized = String(value || '').normalize('NFKC').trim().replace(/\s+/g, '-').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 80)
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('.')) throw Object.assign(new Error('Skill 目录名称无效。'), { code: 'INVALID_SKILL_NAME' })
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(normalized)) throw Object.assign(new Error('Skill 目录名称是 Windows 保留名称。'), { code: 'INVALID_SKILL_NAME' })
  return normalized
}

async function readInstallManifest(directory) {
  try {
    const value = JSON.parse(await fs.readFile(path.join(directory, INSTALL_MANIFEST), 'utf8'))
    return value?.managedBy === 'dashou' ? value : null
  } catch { return null }
}

async function collectInstallFiles(sourceDirectory) {
  const files = []
  let totalBytes = 0
  async function visit(directory, relativeDirectory = '') {
    const entries = await fs.readdir(directory, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '__pycache__') continue
      const absolute = path.join(directory, entry.name)
      const relative = path.join(relativeDirectory, entry.name)
      const stat = await fs.lstat(absolute)
      if (stat.isSymbolicLink()) throw Object.assign(new Error(`Skill 包含符号链接，拒绝安装：${relative}`), { code: 'SKILL_SYMLINK_NOT_ALLOWED' })
      if (stat.isDirectory()) { await visit(absolute, relative); continue }
      if (!stat.isFile()) throw Object.assign(new Error(`Skill 包含不支持的文件类型：${relative}`), { code: 'INVALID_SKILL_PACKAGE' })
      if (stat.size > MAX_INSTALL_FILE_BYTES) throw Object.assign(new Error(`Skill 文件超过 1 MB：${relative}`), { code: 'SKILL_FILE_TOO_LARGE' })
      totalBytes += stat.size
      files.push({ absolute, relative })
      if (files.length > MAX_INSTALL_FILES || totalBytes > MAX_INSTALL_BYTES) throw Object.assign(new Error('Skill 安装包不能超过 200 个文件或 5 MB。'), { code: 'SKILL_PACKAGE_TOO_LARGE' })
    }
  }
  await visit(sourceDirectory)
  return files
}

function createSkillManager({ filePath, globalDirectory, bundledDirectory = null, getRoots }) {
  let enabled = {}
  let saveQueue = Promise.resolve()

  async function load() {
    try { enabled = JSON.parse(await fs.readFile(filePath, 'utf8')) } catch (error) { if (error.code !== 'ENOENT') console.warn('Unable to load skill settings:', error.message) }
    if (!enabled || typeof enabled !== 'object' || Array.isArray(enabled)) enabled = {}
  }

  async function save() {
    const serialized = JSON.stringify(enabled, null, 2)
    saveQueue = saveQueue.catch(() => {}).then(async () => {
      const temporary = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`
      await writePrivateFile(filePath, serialized, temporary)
    })
    await saveQueue
  }

  async function discoverDirectory(directory, scope, rootId = null) {
    const base = await fs.realpath(directory).catch(() => null)
    if (!base) return []
    const children = await fs.readdir(base, { withFileTypes: true }).catch(() => [])
    const skills = []
    for (const child of children) {
      if (!child.isDirectory() || child.name.startsWith('.')) continue
      const candidate = path.join(base, child.name, SKILL_FILE)
      const realPath = await fs.realpath(candidate).catch(() => null)
      if (!realPath || !isInside(base, realPath)) continue
      const stat = await fs.stat(realPath).catch(() => null)
      if (!stat?.isFile() || stat.size > MAX_SKILL_BYTES) continue
      const content = await fs.readFile(realPath, 'utf8').catch(() => null)
      if (!content) continue
      const id = crypto.createHash('sha256').update(`${scope}:${rootId || ''}:${realPath}`).digest('hex').slice(0, 20)
      const parsed = parseFrontmatter(content, child.name)
      const manifest = await readInstallManifest(path.dirname(realPath))
      skills.push({ id, name: parsed.name, description: parsed.description, scope, rootId, path: realPath, enabled: Boolean(enabled[id]), managed: Boolean(manifest), ...(manifest ? { installedAt: manifest.installedAt, sourcePath: manifest.sourcePath } : {}) })
    }
    return skills.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  }

  async function list() {
    const globalSkills = await discoverDirectory(globalDirectory, 'global')
    const bundledSkills = bundledDirectory ? await discoverDirectory(bundledDirectory, 'global') : []
    const projectSkills = await Promise.all(getRoots().filter(root => root.kind === 'project').map(root => discoverDirectory(path.join(root.path, '.dashou', 'skills'), 'project', root.id)))
    return [...bundledSkills, ...globalSkills, ...projectSkills.flat()]
  }

  async function setEnabled(id, value) {
    const skill = (await list()).find(item => item.id === id)
    if (!skill) { const error = new Error('SKILL_NOT_FOUND'); error.code = 'SKILL_NOT_FOUND'; throw error }
    if (value) enabled[id] = true
    else delete enabled[id]
    await save()
    return { ...skill, enabled: Boolean(value) }
  }

  async function readEnabled(id) {
    const skill = (await list()).find(item => item.id === id && item.enabled)
    if (!skill) return null
    const content = await fs.readFile(skill.path, 'utf8').catch(() => null)
    if (!content || Buffer.byteLength(content, 'utf8') > MAX_SKILL_BYTES) return null
    return { ...skill, content: parseFrontmatter(content, path.basename(path.dirname(skill.path))).body }
  }

  function installBase(input) {
    if (input.scope !== 'project') return { scope: 'global', rootId: null, directory: globalDirectory }
    const root = getRoots().find(item => item.id === input.rootId && item.kind === 'project')
    if (!root) throw Object.assign(new Error('当前项目不存在，不能安装项目 Skill。'), { code: 'SKILL_PROJECT_NOT_FOUND' })
    return { scope: 'project', rootId: root.id, directory: path.join(root.path, '.dashou', 'skills') }
  }

  async function install(input = {}) {
    const requestedSource = String(input.sourcePath || '').trim()
    if (!requestedSource || !path.isAbsolute(requestedSource)) throw Object.assign(new Error('请输入 Skill 目录或 SKILL.md 的绝对路径。'), { code: 'INVALID_SKILL_SOURCE' })
    const sourceReal = await fs.realpath(requestedSource).catch(() => null)
    if (!sourceReal) throw Object.assign(new Error('Skill 来源路径不存在。'), { code: 'SKILL_SOURCE_NOT_FOUND' })
    const sourceStat = await fs.stat(sourceReal)
    const sourceDirectory = sourceStat.isDirectory() ? sourceReal : path.basename(sourceReal).toLowerCase() === SKILL_FILE.toLowerCase() ? path.dirname(sourceReal) : null
    if (!sourceDirectory) throw Object.assign(new Error('请选择包含 SKILL.md 的目录，或直接选择 SKILL.md。'), { code: 'INVALID_SKILL_SOURCE' })
    const skillPath = path.join(sourceDirectory, SKILL_FILE)
    const skillStat = await fs.stat(skillPath).catch(() => null)
    if (!skillStat?.isFile() || skillStat.size > MAX_SKILL_BYTES) throw Object.assign(new Error('Skill 必须包含不超过 64 KB 的 SKILL.md。'), { code: 'INVALID_SKILL_PACKAGE' })
    const parsed = parseFrontmatter(await fs.readFile(skillPath, 'utf8'), path.basename(sourceDirectory))
    const folderName = skillFolderName(input.folderName || path.basename(sourceDirectory) || parsed.name)
    const target = installBase(input)
    if (target.scope === 'global') await ensurePrivateDirectory(target.directory)
    else await fs.mkdir(target.directory, { recursive: true })
    const baseReal = await fs.realpath(target.directory)
    const destination = path.join(baseReal, folderName)
    if (!isInside(baseReal, destination) || destination === baseReal) throw Object.assign(new Error('Skill 安装目标越过了允许目录。'), { code: 'SKILL_PATH_OUTSIDE_SCOPE' })
    if (path.resolve(sourceDirectory) === path.resolve(destination)) throw Object.assign(new Error('该 Skill 已位于目标目录中，无需重复安装。'), { code: 'SKILL_ALREADY_INSTALLED' })
    if (await fs.stat(destination).catch(() => null)) throw Object.assign(new Error(`Skill 目录已存在：${folderName}`), { code: 'SKILL_ALREADY_EXISTS' })
    const files = await collectInstallFiles(sourceDirectory)
    const temporary = path.join(baseReal, `.install-${crypto.randomUUID()}`)
    try {
      if (target.scope === 'global') await ensurePrivateDirectory(temporary)
      else await fs.mkdir(temporary)
      for (const file of files) {
        const currentStat = await fs.lstat(file.absolute)
        const currentReal = await fs.realpath(file.absolute)
        if (currentStat.isSymbolicLink() || !currentStat.isFile() || !isInside(sourceDirectory, currentReal)) throw Object.assign(new Error(`Skill 来源文件在安装期间发生了不安全变化：${file.relative}`), { code: 'INVALID_SKILL_PACKAGE' })
        const output = path.join(temporary, file.relative)
        if (!isInside(temporary, output)) throw Object.assign(new Error('Skill 包含非法相对路径。'), { code: 'INVALID_SKILL_PACKAGE' })
        if (target.scope === 'global') await ensurePrivateDirectory(path.dirname(output))
        else await fs.mkdir(path.dirname(output), { recursive: true })
        await fs.copyFile(file.absolute, output)
        if (target.scope === 'global') await secureExistingFile(output)
      }
      const manifestPath = path.join(temporary, INSTALL_MANIFEST)
      const manifest = JSON.stringify({ managedBy: 'dashou', version: 1, sourcePath: sourceReal, installedAt: new Date().toISOString() }, null, 2)
      if (target.scope === 'global') await writePrivateFile(manifestPath, manifest)
      else await fs.writeFile(manifestPath, manifest, 'utf8')
      await fs.rename(temporary, destination)
    } catch (error) { await fs.rm(temporary, { recursive: true, force: true }).catch(() => {}); throw error }
    const destinationReal = await fs.realpath(destination)
    const installed = (await list()).find(skill => path.resolve(path.dirname(skill.path)) === path.resolve(destinationReal))
    if (!installed) throw Object.assign(new Error('Skill 已复制，但注册扫描失败。'), { code: 'SKILL_REGISTRATION_FAILED' })
    return input.enable === false ? installed : setEnabled(installed.id, true)
  }

  async function uninstall(id) {
    const skill = (await list()).find(item => item.id === id)
    if (!skill) throw Object.assign(new Error('Skill 不存在。'), { code: 'SKILL_NOT_FOUND' })
    if (!skill.managed) throw Object.assign(new Error('只能从界面卸载由罗佳安装的 Skill；手工目录请由用户自行管理。'), { code: 'SKILL_NOT_MANAGED' })
    const target = installBase({ scope: skill.scope, rootId: skill.rootId })
    const baseReal = await fs.realpath(target.directory)
    const directory = await fs.realpath(path.dirname(skill.path))
    if (!isInside(baseReal, directory) || directory === baseReal || !(await readInstallManifest(directory))) throw Object.assign(new Error('Skill 卸载路径校验失败。'), { code: 'SKILL_PATH_OUTSIDE_SCOPE' })
    await fs.rm(directory, { recursive: true, force: true })
    delete enabled[id]
    await save()
    return { id, name: skill.name, scope: skill.scope, rootId: skill.rootId }
  }

  return { install, load, list, readEnabled, setEnabled, uninstall }
}

module.exports = { createSkillManager }
