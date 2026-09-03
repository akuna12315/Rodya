const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const test = require('node:test')
const { RELEASE_CONTENTS, REQUIRED_RUNTIME_FILES, verifyRuntimeFiles } = require('../scripts/release-contents.cjs')
const { verifyOfflineRuntime, verifyStagingManifest } = require('../scripts/create-windows-portable.cjs')

test('release contents include every first-party runtime required by the core', async () => {
  assert.ok(RELEASE_CONTENTS.includes('extensions'))
  assert.ok(REQUIRED_RUNTIME_FILES.includes(path.join('extensions', 'evidence-graph', 'engine.cjs')))
  await verifyRuntimeFiles(path.resolve(__dirname, '..'), async target => fs.stat(target).then(() => true, () => false))
})

test('portable release refuses to build without every offline dependency', async t => {
  const root = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'rodya-portable-check-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await assert.rejects(() => verifyOfflineRuntime(root), /缺少离线运行依赖/)
})

test('portable release refuses stale or wrong-target staging manifests', async t => {
  const root = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'rodya-portable-manifest-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await fs.writeFile(path.join(root, 'MANIFEST.json'), JSON.stringify({ version: '0.9.0', target: 'Windows 10/11 x64' }))
  await assert.rejects(() => verifyStagingManifest(root, '1.0.0-beta.1', false), /版本陈旧/)
  await fs.writeFile(path.join(root, 'MANIFEST.json'), JSON.stringify({ version: '1.0.0-beta.1', target: 'Windows 10/11 x64' }))
  await assert.rejects(() => verifyStagingManifest(root, '1.0.0-beta.1', true), /目标不匹配/)
})
