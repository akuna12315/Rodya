const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { ensurePrivateDirectory, writePrivateFile } = require('./secure-storage.cjs')

const MAX_WALLPAPER_BYTES = 100 * 1024 * 1024
const BUILTIN_WALLPAPER_ID = 'builtin:rodya-winter'
const FORMATS = new Map([
  ['image/jpeg', { extension: '.jpg', type: 'image' }],
  ['image/png', { extension: '.png', type: 'image' }],
  ['image/webp', { extension: '.webp', type: 'image' }],
  ['image/gif', { extension: '.gif', type: 'image' }],
  ['video/mp4', { extension: '.mp4', type: 'video' }],
  ['video/webm', { extension: '.webm', type: 'video' }]
])

const DEFAULT_APPEARANCE = Object.freeze({
  type: 'image',
  assetId: BUILTIN_WALLPAPER_ID,
  fit: 'cover',
  position: 'center',
  filter: { blur: 0, brightness: 100, contrast: 100, saturation: 100 },
  overlay: { color: '#101814', opacity: 0, vignette: 0 },
  surface: { sidebarOpacity: 72, chatOpacity: 58, workbenchOpacity: 70, glassBlur: 4 },
  performance: { pauseWhenHidden: true, reducedMotion: true }
})

function numberIn(value, fallback, minimum, maximum) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(minimum, Math.min(number, maximum)) : fallback
}
function color(value, fallback) { return /^#[0-9a-f]{6}$/i.test(String(value || '')) ? String(value) : fallback }
function normalizeConfig(input = {}) {
  const defaults = DEFAULT_APPEARANCE
  return {
    type: ['default', 'image', 'video'].includes(input.type) ? input.type : defaults.type,
    assetId: typeof input.assetId === 'string' ? input.assetId.slice(0, 100) : defaults.assetId,
    fit: ['cover', 'contain', 'fill', 'none'].includes(input.fit) ? input.fit : defaults.fit,
    position: ['center', 'top', 'bottom', 'left', 'right'].includes(input.position) ? input.position : defaults.position,
    filter: {
      blur: numberIn(input.filter?.blur, defaults.filter.blur, 0, 40),
      brightness: numberIn(input.filter?.brightness, defaults.filter.brightness, 20, 150),
      contrast: numberIn(input.filter?.contrast, defaults.filter.contrast, 50, 150),
      saturation: numberIn(input.filter?.saturation, defaults.filter.saturation, 0, 200)
    },
    overlay: {
      color: color(input.overlay?.color, defaults.overlay.color),
      opacity: numberIn(input.overlay?.opacity, defaults.overlay.opacity, 0, 90),
      vignette: numberIn(input.overlay?.vignette, defaults.overlay.vignette, 0, 80)
    },
    surface: {
      sidebarOpacity: numberIn(input.surface?.sidebarOpacity, defaults.surface.sidebarOpacity, 35, 100),
      chatOpacity: numberIn(input.surface?.chatOpacity, defaults.surface.chatOpacity, 35, 100),
      workbenchOpacity: numberIn(input.surface?.workbenchOpacity, defaults.surface.workbenchOpacity, 35, 100),
      glassBlur: numberIn(input.surface?.glassBlur, defaults.surface.glassBlur, 0, 30)
    },
    performance: {
      pauseWhenHidden: input.performance?.pauseWhenHidden !== false,
      reducedMotion: input.performance?.reducedMotion !== false
    }
  }
}

function migrateConfig(input, version) {
  const config = normalizeConfig(input)
  if (Number(version || 1) >= 2) return config
  if (config.filter.brightness === 80) config.filter.brightness = 100
  if (config.overlay.opacity === 18) config.overlay.opacity = 0
  if (config.surface.sidebarOpacity === 94) config.surface.sidebarOpacity = 72
  if (config.surface.chatOpacity === 92) config.surface.chatOpacity = 58
  if (config.surface.workbenchOpacity === 94) config.surface.workbenchOpacity = 70
  if (config.surface.glassBlur === 10) config.surface.glassBlur = 4
  return config
}

function safeName(value) {
  return String(value || '壁纸').replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').trim().slice(0, 120) || '壁纸'
}

function matchesFormat(buffer, mime) {
  if (mime === 'image/jpeg') return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
  if (mime === 'image/png') return buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  if (mime === 'image/gif') return /^GIF8[79]a$/.test(buffer.subarray(0, 6).toString('ascii'))
  if (mime === 'image/webp') return buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  if (mime === 'video/mp4') return buffer.subarray(4, 8).toString('ascii') === 'ftyp'
  if (mime === 'video/webm') return buffer.length >= 4 && buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3
  return false
}

function createAppearanceManager({ filePath, wallpapersDirectory }) {
  let state = { version: 2, global: normalizeConfig(), projects: {}, assets: [] }

  async function save() { await writePrivateFile(filePath, JSON.stringify(state, null, 2)) }
  async function load() {
    await ensurePrivateDirectory(path.dirname(filePath))
    await ensurePrivateDirectory(wallpapersDirectory)
    try {
      const parsed = JSON.parse(await fs.readFile(filePath, 'utf8'))
      state = {
        version: 2,
        global: migrateConfig(parsed.global, parsed.version),
        projects: Object.fromEntries(Object.entries(parsed.projects || {}).map(([id, config]) => [id, migrateConfig(config, parsed.version)])),
        assets: Array.isArray(parsed.assets) ? parsed.assets.filter(asset => asset?.id && FORMATS.has(asset.mime)).map(asset => ({ ...asset, name: safeName(asset.name) })) : []
      }
      if (Number(parsed.version || 1) < 2) await save()
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('Unable to load appearance settings:', error.message)
    }
  }
  function snapshot(rootId = '') {
    const project = rootId && state.projects[rootId] ? state.projects[rootId] : null
    return { version: 2, global: state.global, project, effective: project || state.global, assets: state.assets.map(({ fileName, ...asset }) => asset) }
  }
  async function update({ scope = 'global', rootId = '', inheritGlobal = false, config = {} } = {}) {
    if (scope === 'project') {
      if (!rootId) throw Object.assign(new Error('项目外观必须指定 rootId。'), { code: 'INVALID_APPEARANCE' })
      if (inheritGlobal) delete state.projects[rootId]
      else state.projects[rootId] = normalizeConfig(config)
    } else state.global = normalizeConfig(config)
    await save()
    return snapshot(rootId)
  }
  async function addAsset({ name, mime, buffer }) {
    const format = FORMATS.get(String(mime || '').toLowerCase())
    if (!format) throw Object.assign(new Error('仅支持 JPG、PNG、WebP、GIF、MP4 和 WebM 壁纸。'), { code: 'INVALID_WALLPAPER_TYPE' })
    if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > MAX_WALLPAPER_BYTES) throw Object.assign(new Error('壁纸文件必须小于 100 MB。'), { code: 'WALLPAPER_TOO_LARGE' })
    if (!matchesFormat(buffer, String(mime).toLowerCase())) throw Object.assign(new Error('壁纸文件内容与声明格式不一致。'), { code: 'INVALID_WALLPAPER_CONTENT' })
    const id = crypto.randomUUID()
    const fileName = `${id}${format.extension}`
    await fs.writeFile(path.join(wallpapersDirectory, fileName), buffer, { flag: 'wx', mode: 0o600 })
    const asset = { id, name: safeName(name), fileName, type: format.type, mime: String(mime).toLowerCase(), size: buffer.length, createdAt: new Date().toISOString() }
    state.assets.unshift(asset)
    await save()
    return { ...asset, fileName: undefined }
  }
  async function removeAsset(id, rootId = '') {
    const index = state.assets.findIndex(asset => asset.id === id)
    if (index < 0) throw Object.assign(new Error('壁纸不存在。'), { code: 'WALLPAPER_NOT_FOUND' })
    const [asset] = state.assets.splice(index, 1)
    if (state.global.assetId === id) state.global = normalizeConfig({ ...state.global, type: 'default', assetId: '' })
    for (const [rootId, config] of Object.entries(state.projects)) {
      if (config.assetId === id) state.projects[rootId] = normalizeConfig({ ...config, type: 'default', assetId: '' })
    }
    await fs.rm(path.join(wallpapersDirectory, asset.fileName), { force: true })
    await save()
    return snapshot(rootId)
  }
  function resolveAsset(id) {
    const asset = state.assets.find(item => item.id === id)
    return asset ? { ...asset, path: path.join(wallpapersDirectory, asset.fileName) } : null
  }
  return { load, snapshot, update, addAsset, removeAsset, resolveAsset, normalizeConfig, maxBytes: MAX_WALLPAPER_BYTES }
}

module.exports = { createAppearanceManager, normalizeAppearanceConfig: normalizeConfig, DEFAULT_APPEARANCE, BUILTIN_WALLPAPER_ID, MAX_WALLPAPER_BYTES }
