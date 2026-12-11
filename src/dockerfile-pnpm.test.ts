import fs from 'node:fs'
import path from 'node:path'

// Jest runs from the repository root
const ROOT = process.cwd()

/** Reads a repository file relative to the repository root */
function read(file: string): string {
  return fs.readFileSync(path.join(ROOT, file), 'utf8')
}

/** Extracts the first capture group of the pattern, failing if it does not match */
function version(source: string, pattern: RegExp, label: string): string {
  const match = pattern.exec(source)
  if (!match) throw new Error(`pnpm version not found in ${label}`)
  return match[1]
}

describe('pnpm version pins', () => {
  it('uses the same pnpm version in the Dockerfile, packageManager and the devcontainer', () => {
    const dockerfile = version(
      read('Dockerfile'),
      /^FROM ghcr\.io\/pnpm\/pnpm:(\d+\.\d+\.\d+)-alpine AS pnpm$/m,
      'Dockerfile'
    )
    const packageManager = version(
      read('package.json'),
      /"packageManager":\s*"pnpm@(\d+\.\d+\.\d+)"/,
      'package.json'
    )
    const devcontainer = version(
      read('.devcontainer/devcontainer.json'),
      /npm install -g pnpm@(\d+\.\d+\.\d+)/,
      '.devcontainer/devcontainer.json'
    )

    expect(dockerfile).toBe(packageManager)
    expect(devcontainer).toBe(packageManager)
  })
})
