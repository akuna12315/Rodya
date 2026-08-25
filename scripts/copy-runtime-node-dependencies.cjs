const fs = require('node:fs/promises')
const path = require('node:path')

const RUNTIME_PACKAGES = ['oracledb', 'exceljs', 'fast-xml-parser']

async function exists(target) { return fs.stat(target).then(() => true, () => false) }

function packageDirectory(nodeModules, name) { return path.join(nodeModules, ...name.split('/')) }

async function resolvePackageDirectory(name, paths) {
  let manifest
  try { manifest = require.resolve(`${name}/package.json`, { paths }) } catch {
    for (const searchPath of paths) {
      let current = path.resolve(searchPath)
      while (current !== path.dirname(current)) {
        const candidate = packageDirectory(path.join(current, 'node_modules'), name)
        if (await exists(path.join(candidate, 'package.json'))) return candidate
        current = path.dirname(current)
      }
    }
    throw new Error(`无法定位运行依赖 ${name}。`)
  }
  return path.dirname(manifest)
}

async function collectRuntimePackages(repository, roots = RUNTIME_PACKAGES) {
  const nodeModules = path.join(repository, 'node_modules')
  const collected = new Map()
  async function visit(name, searchPaths = [repository]) {
    const directory = await resolvePackageDirectory(name, searchPaths)
    const relative = path.relative(nodeModules, directory)
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error(`运行依赖位于项目 node_modules 之外：${directory}`)
    if (collected.has(relative)) return
    const manifestPath = path.join(directory, 'package.json')
    collected.set(relative, { name, directory, relative })
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'))
    for (const dependency of Object.keys({ ...(manifest.dependencies || {}), ...(manifest.optionalDependencies || {}) }).sort()) {
      try { await visit(dependency, [directory]) } catch (error) {
        if (manifest.optionalDependencies?.[dependency]) continue
        throw error
      }
    }
  }
  for (const root of roots) await visit(root)
  return [...collected.values()].sort((a, b) => a.relative.localeCompare(b.relative))
}

async function copyRuntimeNodeDependencies(repository, destination, roots = RUNTIME_PACKAGES) {
  const packages = await collectRuntimePackages(repository, roots)
  for (const item of packages) {
    const source = item.directory
    const target = path.join(destination, item.relative)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.cp(source, target, { recursive: true, force: true, filter: item => !['test', 'tests', 'example', 'examples', '.github'].includes(path.basename(item)) })
  }
  return packages.map(item => item.relative.replaceAll('\\', '/'))
}

module.exports = { RUNTIME_PACKAGES, collectRuntimePackages, copyRuntimeNodeDependencies }
