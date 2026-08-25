const fs = require('node:fs/promises')
const path = require('node:path')
const crypto = require('node:crypto')

const PRIVATE_DIRECTORY_MODE = 0o700
const PRIVATE_FILE_MODE = 0o600

async function applyMode(target, mode) {
  if (process.platform === 'win32') return
  try { await fs.chmod(target, mode) } catch (error) {
    if (!['ENOENT', 'EPERM', 'ENOTSUP'].includes(error.code)) throw error
  }
}

async function ensurePrivateDirectory(directory) {
  await fs.mkdir(directory, { recursive: true, mode: PRIVATE_DIRECTORY_MODE })
  await applyMode(directory, PRIVATE_DIRECTORY_MODE)
}

async function writePrivateFile(filePath, content, temporaryPath) {
  temporaryPath ||= `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`
  await ensurePrivateDirectory(path.dirname(filePath))
  await fs.writeFile(temporaryPath, content, { encoding: 'utf8', mode: PRIVATE_FILE_MODE })
  await applyMode(temporaryPath, PRIVATE_FILE_MODE)
  await fs.rename(temporaryPath, filePath)
  await applyMode(filePath, PRIVATE_FILE_MODE)
}

async function appendPrivateFile(filePath, content) {
  await ensurePrivateDirectory(path.dirname(filePath))
  await fs.appendFile(filePath, content, { encoding: 'utf8', mode: PRIVATE_FILE_MODE })
  await applyMode(filePath, PRIVATE_FILE_MODE)
}

async function secureExistingFile(filePath) {
  await applyMode(filePath, PRIVATE_FILE_MODE)
}

module.exports = {
  PRIVATE_DIRECTORY_MODE,
  PRIVATE_FILE_MODE,
  ensurePrivateDirectory,
  writePrivateFile,
  appendPrivateFile,
  secureExistingFile
}
