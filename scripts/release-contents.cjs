const path = require('node:path')

const RELEASE_CONTENTS = Object.freeze([
  'core',
  'connectors',
  'extensions',
  'dist',
  'services',
  'templates',
  'skills',
  'report-specs',
  'logo-removebg.png',
  'README.md',
  'LICENSE',
  'NOTICE'
])

const REQUIRED_RUNTIME_FILES = Object.freeze([
  path.join('core', 'server.cjs'),
  path.join('core', 'evidence-graph-manager.cjs'),
  path.join('extensions', 'evidence-graph', 'engine.cjs')
])

async function verifyRuntimeFiles(appRoot, exists) {
  for (const relativePath of REQUIRED_RUNTIME_FILES) {
    if (!await exists(path.join(appRoot, relativePath))) {
      throw new Error(`发布包缺少运行时依赖：${relativePath}`)
    }
  }
}

module.exports = { RELEASE_CONTENTS, REQUIRED_RUNTIME_FILES, verifyRuntimeFiles }
