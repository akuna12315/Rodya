const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { ensurePrivateDirectory, secureExistingFile, writePrivateFile } = require('./secure-storage.cjs')

function clone(value) { return JSON.parse(JSON.stringify(value)) }
function compact(value, max = 240) { return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max) }

function createDocumentTemplateManager({ filePath, directory, inspectTemplate }) {
  let state = { templates: [], defaults: {} }
  let saveQueue = Promise.resolve()

  async function load() {
    try { state = JSON.parse(await fs.readFile(filePath, 'utf8')) } catch (error) { if (error.code !== 'ENOENT') console.warn('Unable to load document templates:', error.message) }
    if (!Array.isArray(state.templates)) state.templates = []
    if (!state.defaults || typeof state.defaults !== 'object') state.defaults = {}
  }

  async function save() {
    const serialized = JSON.stringify(state, null, 2)
    saveQueue = saveQueue.catch(() => {}).then(async () => {
      const temporary = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`
      await writePrivateFile(filePath, serialized, temporary)
    })
    await saveQueue
  }

  function publicTemplate(template) { const { storedPath, ...visible } = template; return clone(visible) }
  function list(rootId) { return state.templates.filter(template => template.scope === 'global' || template.rootId === rootId).map(publicTemplate) }
  function find(id, rootId) { return state.templates.find(template => template.id === id && (template.scope === 'global' || template.rootId === rootId)) || null }
  function getStored(id, rootId) { const template = find(id, rootId); return template ? clone(template) : null }
  function getDefault(rootId) {
    const preferred = state.defaults[rootId] || state.defaults.global
    const template = (preferred && find(preferred, rootId)) || state.templates.find(template => template.builtIn) || state.templates.find(template => template.scope === 'global' || template.rootId === rootId) || null
    return template ? publicTemplate(template) : null
  }

  async function add(input) {
    const sourcePath = path.resolve(String(input.sourcePath || ''))
    if (path.extname(sourcePath).toLowerCase() !== '.docx') throw Object.assign(new Error('模板必须是 .docx 文件。'), { code: 'INVALID_TEMPLATE_PATH' })
    const stat = await fs.stat(sourcePath).catch(() => null)
    if (!stat?.isFile()) throw Object.assign(new Error('Word 模板文件不存在。'), { code: 'TEMPLATE_NOT_FOUND' })
    if (stat.size > 20 * 1024 * 1024) throw Object.assign(new Error('模板不能超过 20 MB。'), { code: 'TEMPLATE_TOO_LARGE' })
    const scope = input.scope === 'project' ? 'project' : 'global'
    if (scope === 'project' && !input.rootId) throw Object.assign(new Error('项目模板必须指定 rootId。'), { code: 'INVALID_TEMPLATE_SCOPE' })
    await ensurePrivateDirectory(directory)
    const id = crypto.randomUUID()
    const storedPath = path.join(directory, `${id}.docx`)
    await fs.copyFile(sourcePath, storedPath)
    await secureExistingFile(storedPath)
    let inspection
    try { inspection = await inspectTemplate(storedPath) } catch (error) { await fs.rm(storedPath, { force: true }); throw error }
    if (!inspection.hasContentSlot) { await fs.rm(storedPath, { force: true }); throw Object.assign(new Error('模板缺少 {{content}} 内容槽位。'), { code: 'TEMPLATE_CONTENT_SLOT_MISSING' }) }
    const now = new Date().toISOString()
    const template = { id, label: compact(input.label || inspection.name || path.basename(sourcePath, '.docx'), 160), description: compact(input.description, 500), scope, rootId: scope === 'project' ? input.rootId : null, storedPath, originalName: path.basename(sourcePath), inspection, createdAt: now, updatedAt: now, builtIn: false }
    state.templates.unshift(template)
    if (!state.defaults[scope === 'project' ? input.rootId : 'global']) state.defaults[scope === 'project' ? input.rootId : 'global'] = id
    await save()
    return publicTemplate(template)
  }

  async function installBuiltIn(sourcePath, options = {}) {
    const id = compact(options.id || 'standard-technical-report', 100)
    const existing = state.templates.find(template => template.id === id)
    const stat = await fs.stat(sourcePath).catch(() => null)
    if (!stat?.isFile()) return null
    await ensurePrivateDirectory(directory)
    const storedPath = path.join(directory, `${id}.docx`)
    await fs.copyFile(sourcePath, storedPath)
    await secureExistingFile(storedPath)
    const inspection = await inspectTemplate(storedPath)
    const template = { id, label: compact(options.label || '标准技术报告', 160), description: compact(options.description || '罗佳内置的中文技术报告模板，包含封面、页眉页脚、多级标题、正文、列表、表格和代码样式。', 500), scope: 'global', rootId: null, storedPath, originalName: path.basename(sourcePath), inspection, createdAt: existing?.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString(), builtIn: true }
    state.templates = [template, ...state.templates.filter(item => item.id !== id)]
    if (!state.defaults.global) state.defaults.global = id
    await save()
    return publicTemplate(template)
  }

  async function setDefault(rootId, templateId) {
    const template = find(templateId, rootId)
    if (!template) throw Object.assign(new Error('模板不存在或不属于当前项目。'), { code: 'TEMPLATE_NOT_FOUND' })
    state.defaults[rootId || 'global'] = templateId
    await save()
    return publicTemplate(template)
  }

  async function remove(id) {
    const template = state.templates.find(item => item.id === id)
    if (!template) throw Object.assign(new Error('模板不存在。'), { code: 'TEMPLATE_NOT_FOUND' })
    if (template.builtIn) throw Object.assign(new Error('不能删除内置标准模板。'), { code: 'BUILTIN_TEMPLATE' })
    state.templates = state.templates.filter(item => item.id !== id)
    for (const key of Object.keys(state.defaults)) if (state.defaults[key] === id) delete state.defaults[key]
    await save()
    await fs.rm(template.storedPath, { force: true })
    return publicTemplate(template)
  }

  return { add, getDefault, getStored, installBuiltIn, list, load, remove, setDefault }
}

module.exports = { createDocumentTemplateManager }
