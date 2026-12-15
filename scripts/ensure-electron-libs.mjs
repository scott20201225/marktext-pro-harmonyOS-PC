#!/usr/bin/env node
import { execSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const repoRoot = path.resolve(__dirname, '..')
const libsDir = path.join(repoRoot, 'electron', 'libs', 'arm64-v8a')

const requiredFiles = [
  'libadapter.so',
  'libc++_shared.so',
  'libelectron.so',
  'libextractor.so',
  'libffmpeg.so'
]

const missing = requiredFiles.filter((name) => !fs.existsSync(path.join(libsDir, name)))
if (missing.length === 0) {
  console.log('[ensure-electron-libs] All HarmonyOS Electron .so files are present.')
  process.exit(0)
}

const repoSlug =
  process.env.GITHUB_REPOSITORY ||
  'scott20201225/marktext-pro-harmonyOS-PC'
const tag = process.env.OHOS_ELECTRON_LIBS_TAG || 'electron-runtime-arm64-v1'
const assetName = 'electron-libs-arm64-v8a.tar.gz'
const archivePath = path.join(repoRoot, assetName)

fs.mkdirSync(libsDir, { recursive: true })
console.log(`[ensure-electron-libs] Missing ${missing.join(', ')}; downloading ${assetName} from ${repoSlug}@${tag}...`)

const downloadUrl = `https://github.com/${repoSlug}/releases/download/${tag}/${assetName}`
try {
  execSync(`curl -fsSL -o "${archivePath}" "${downloadUrl}"`, { stdio: 'inherit' })
} catch {
  execSync(`gh release download "${tag}" -R "${repoSlug}" -p "${assetName}" -D "${repoRoot}" --clobber`, {
    stdio: 'inherit'
  })
}

execSync(`tar -xzf "${archivePath}" -C "${libsDir}"`, { stdio: 'inherit' })
fs.rmSync(archivePath, { force: true })

const stillMissing = requiredFiles.filter((name) => !fs.existsSync(path.join(libsDir, name)))
if (stillMissing.length > 0) {
  throw new Error(`[ensure-electron-libs] Failed to restore: ${stillMissing.join(', ')}`)
}
console.log('[ensure-electron-libs] Restored HarmonyOS Electron .so runtime libraries.')
