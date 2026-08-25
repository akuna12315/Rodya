const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const test = require('node:test')
const { protectReleaseCode } = require('../scripts/protect-release-code.cjs')

test('protected release obscures first-party JavaScript and removes Python source', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rodya-protected-release-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const core = path.join(root, 'core')
  const services = path.join(root, 'services')
  await fs.mkdir(core, { recursive: true })
  await fs.mkdir(services, { recursive: true })
  await fs.writeFile(path.join(core, 'feature.cjs'), "const confidentialImplementationName = 'plain-release-marker'; module.exports = () => confidentialImplementationName\n")
  await fs.writeFile(path.join(services, 'worker.py'), "print('protected-python-worker')\n")

  const result = await protectReleaseCode({
    appRoot: root,
    nodeExecutable: process.execPath,
    python: { command: process.env.PYTHON || 'python', args: [] }
  })

  const protectedJavaScript = await fs.readFile(path.join(core, 'feature.cjs'), 'utf8')
  assert.equal(protectedJavaScript.includes('confidentialImplementationName'), false)
  assert.equal(protectedJavaScript.includes('plain-release-marker'), false)
  assert.equal(await fs.stat(path.join(services, 'worker.py')).then(() => true, () => false), false)
  assert.equal(await fs.stat(path.join(services, 'worker.pyc')).then(() => true, () => false), true)
  assert.equal(result.javascriptFiles, 1)
  assert.equal(result.pythonFiles, 1)

  const loaded = spawnSync(process.execPath, ['-e', `process.stdout.write(require(${JSON.stringify(path.join(core, 'feature.cjs'))})())`], { encoding: 'utf8' })
  assert.equal(loaded.status, 0, loaded.stderr)
  assert.equal(loaded.stdout, 'plain-release-marker')
  const python = spawnSync(process.env.PYTHON || 'python', [path.join(services, 'worker.pyc')], { encoding: 'utf8', windowsHide: true })
  assert.equal(python.status, 0, python.stderr)
  assert.equal(python.stdout.trim(), 'protected-python-worker')
})
