import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const staging = join(root, '.bud-version-bump')

function bump(kind) {
  const component = ['major', 'minor', 'patch'].indexOf(kind)
  if (component < 0) throw new Error('Usage: node scripts/bump-version.mjs <patch|minor|major>')

  try {
    mkdirSync(staging)
  } catch (error) {
    if (error.code === 'EEXIST')
      throw new Error('A version bump is already in progress or left recovery files in .bud-version-bump.')
    throw error
  }

  let keepRecoveryFiles = false
  try {
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    const current = manifest.version
    if (typeof current !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(current)) {
      throw new Error('package.json must contain a stable major.minor.patch version.')
    }

    const next = current
      .split('.')
      .map((value, index) => (index < component ? value : index === component ? BigInt(value) + 1n : 0))
      .join('.')

    function expectVersion(actual, location) {
      if (actual !== current) {
        throw new Error(`${location} has version ${actual ?? '(missing)'}, expected ${current}.`)
      }
    }

    function bumpNpmLock(file) {
      const lock = JSON.parse(file)
      expectVersion(lock.version, 'package-lock.json')
      expectVersion(lock.packages?.['']?.version, 'package-lock.json root package')
      lock.version = next
      lock.packages[''].version = next
      return JSON.stringify(lock, null, 2) + '\n'
    }

    function bumpTauriConfig(file) {
      expectVersion(JSON.parse(file).version, 'src-tauri/tauri.conf.json')
      const updated = file.replace(/^(  "version": *)"[^"]*"/m, (_, prefix) => prefix + JSON.stringify(next))
      if (JSON.parse(updated).version !== next) throw new Error('Unable to locate the Tauri version field.')
      return updated
    }

    function cargo(file, pattern, location) {
      const match = file.match(pattern)
      expectVersion(match?.[2], location)
      return file.replace(pattern, (_, prefix) => prefix + next)
    }

    const updates = [
      ['package.json', () => JSON.stringify({ ...manifest, version: next }, null, 2) + '\n'],
      ['package-lock.json', bumpNpmLock],
      ['src-tauri/tauri.conf.json', bumpTauriConfig],
      [
        'src-tauri/Cargo.toml',
        (file) =>
          cargo(file, /^(\[package\]\r?\nname = "bud"\r?\nversion = ")([^"\r\n]*)(?=")/m, 'src-tauri/Cargo.toml')
      ],
      [
        'src-tauri/Cargo.lock',
        (file) =>
          cargo(file, /^(\[\[package\]\]\r?\nname = "bud"\r?\nversion = ")([^"\r\n]*)(?=")/m, 'src-tauri/Cargo.lock')
      ]
    ]

    // Stage every update and backup before replacing any of the version files.
    const staged = updates.map(([file, update], index) => {
      const target = join(root, file)
      const before = readFileSync(target, 'utf8')
      const options = { mode: statSync(target).mode }
      const replacement = join(staging, `new-${index}`)
      const backup = join(staging, `original-${index}`)
      writeFileSync(replacement, update(before), options)
      writeFileSync(backup, before, options)
      return { target, replacement, backup }
    })

    const applied = []
    try {
      for (const entry of staged) {
        renameSync(entry.replacement, entry.target)
        applied.push(entry)
      }
    } catch (error) {
      for (const entry of applied.reverse()) {
        try {
          renameSync(entry.backup, entry.target)
        } catch {
          keepRecoveryFiles = true
        }
      }
      if (keepRecoveryFiles)
        throw new Error('Unable to restore all version files. Backups are in .bud-version-bump.', { cause: error })
      throw error
    }

    console.log(`Bud version: ${current} → ${next}`)
  } finally {
    if (!keepRecoveryFiles) rmSync(staging, { recursive: true, force: true })
  }
}

try {
  bump(process.argv[2])
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
