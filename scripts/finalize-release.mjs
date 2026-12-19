import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'

const [tag, outputDirectory = `.release-staging-${process.argv[2] ?? 'release'}`] = process.argv.slice(2)
if (!tag || !/^v\d+\.\d+\.\d+$/.test(tag)) {
  throw new Error('Usage: npm run release:finalize -- v<major>.<minor>.<patch> [output-directory]')
}

const version = tag.slice(1)
const releaseDirectory = resolve(outputDirectory)
const keyPath = resolve(
  process.env.TAURI_SIGNING_PRIVATE_KEY_PATH ?? join(homedir(), '.tauri', 'murmur.key'),
)
const cliPath = resolve('node_modules', '@tauri-apps', 'cli', 'tauri.js')

if (!existsSync(keyPath)) {
  throw new Error(`Tauri signing key not found at ${keyPath}. The key must remain private and outside the repository.`)
}
if (!existsSync(releaseDirectory)) mkdirSync(releaseDirectory, { recursive: true })

const release = JSON.parse(execFileSync('gh', [
  'release',
  'view',
  tag,
  '--repo',
  'Scworch/Murmur',
  '--json',
  'assets',
], { encoding: 'utf8' }))
const windowsAsset = release.assets.find((asset) => /-setup\.exe$/i.test(asset.name))
const linuxAsset = release.assets.find((asset) => /\.AppImage$/i.test(asset.name))
if (!windowsAsset || !linuxAsset) {
  throw new Error('Draft release must contain a Windows NSIS setup executable and a Linux AppImage.')
}

for (const asset of [windowsAsset, linuxAsset]) {
  const assetPath = join(releaseDirectory, asset.name)
  if (existsSync(assetPath) && statSync(assetPath).size === asset.size) continue
  if (existsSync(assetPath)) rmSync(assetPath)

  let downloaded = false
  for (let attempt = 1; attempt <= 3 && !downloaded; attempt += 1) {
    try {
      execFileSync('gh', [
        'release',
        'download',
        tag,
        '--repo',
        'Scworch/Murmur',
        '--pattern',
        asset.name,
        '--dir',
        releaseDirectory,
        '--clobber',
      ], { stdio: 'inherit' })
      if (statSync(assetPath).size !== asset.size) {
        throw new Error(`Downloaded size mismatch for ${asset.name}.`)
      }
      downloaded = true
    } catch (error) {
      if (existsSync(assetPath)) rmSync(assetPath)
      if (attempt === 3) throw error
      console.warn(`Download attempt ${attempt}/3 failed for ${asset.name}; retrying.`)
      await new Promise((resolve) => setTimeout(resolve, attempt * 2000))
    }
  }
}

function listFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    return entry.isDirectory() ? listFiles(path) : [path]
  })
}

const files = listFiles(releaseDirectory)
const windowsInstaller = files.find((path) => /-setup\.exe$/i.test(path))
const linuxAppImage = files.find((path) => /\.AppImage$/i.test(path))
if (!windowsInstaller || !linuxAppImage) {
  throw new Error('Draft release must contain a Windows NSIS setup executable and a Linux AppImage.')
}

function sign(path) {
  const result = spawnSync(process.execPath, [
    cliPath,
    'signer',
    'sign',
    '--app-version',
    version,
    '--private-key-path',
    keyPath,
    path,
  ], { stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Could not sign ${basename(path)}.`)
  const signaturePath = `${path}.sig`
  if (!existsSync(signaturePath)) throw new Error(`Signature was not created for ${basename(path)}.`)
  return {
    path: signaturePath,
    signature: readFileSync(signaturePath, 'utf8').trim(),
    url: `https://github.com/Scworch/Murmur/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(basename(path))}`,
  }
}

const windows = sign(windowsInstaller)
const linux = sign(linuxAppImage)
const latestJsonPath = join(releaseDirectory, 'latest.json')
writeFileSync(latestJsonPath, `${JSON.stringify({
  version,
  notes: `Murmur ${tag}`,
  pub_date: new Date().toISOString(),
  platforms: {
    'windows-x86_64': { signature: windows.signature, url: windows.url },
    'linux-x86_64': { signature: linux.signature, url: linux.url },
  },
}, null, 2)}\n`)

execFileSync('gh', [
  'release',
  'upload',
  tag,
  windows.path,
  linux.path,
  latestJsonPath,
  '--repo',
  'Scworch/Murmur',
  '--clobber',
], { stdio: 'inherit' })
execFileSync('gh', [
  'release',
  'edit',
  tag,
  '--repo',
  'Scworch/Murmur',
  '--draft=false',
  '--latest',
], { stdio: 'inherit' })
