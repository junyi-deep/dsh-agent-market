import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat } from 'node:fs/promises'
import { dirname, isAbsolute, relative, sep } from 'node:path'

export const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
export const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'
export const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)
export const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
export const string = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined

export function inside(root: string, path: string): boolean {
  const delta = relative(root, path)
  return delta !== '..' && !delta.startsWith('..' + sep) && !isAbsolute(delta)
}

export async function directory(path: string): Promise<string> {
  if (!isAbsolute(path) || (process.platform === 'win32' && !/^(?:[A-Za-z]:[\\/]|\\\\)/.test(path))) {
    throw new Error('Select an absolute local directory')
  }
  const canonical = await realpath(path)
  if (!(await stat(canonical)).isDirectory()) throw new Error('The selected path is not a directory')
  return canonical
}

export async function readText(path: string, limit = 4 * 1024 * 1024): Promise<string | null> {
  try {
    const info = await stat(path)
    if (!info.isFile() || info.size > limit) throw new Error('Cannot read file of this type or size: ' + path)
    return await readFile(path, 'utf8')
  } catch (error) {
    if (missing(error)) return null
    throw error
  }
}

export async function entries(path: string) {
  try { return await readdir(path, { withFileTypes: true }) }
  catch (error) { if (missing(error)) return []; throw error }
}

/** For direct writes refuse symlinks and junctions below the chosen directory. */
export async function verifyWritePath(root: string, path: string): Promise<void> {
  if (!inside(root, path)) throw new Error('File is outside the selected scope')
  const canonicalRoot = await nearest(root)
  for (let current = path; current !== root;) {
    try {
      const info = await lstat(current)
      if (info.isSymbolicLink() || !inside(canonicalRoot, await realpath(current))) {
        throw new Error('Linked path requires native management: ' + current)
      }
    } catch (error) { if (!missing(error)) throw error }
    const parent = dirname(current)
    if (parent === current || !inside(root, parent)) throw new Error('Path escaped selected scope')
    current = parent
  }
}

async function nearest(path: string): Promise<string> {
  try { return await realpath(path) }
  catch (error) {
    if (!missing(error) || dirname(path) === path) throw error
    return nearest(dirname(path))
  }
}

export async function atomicText(path: string, body: string, expected: string | null): Promise<void> {
  const temp = path + '.agent-market-' + randomUUID()
  await mkdir(dirname(path), { recursive: true })
  const mode = expected === null ? 0o600 : (await stat(path)).mode & 0o777
  const handle = await open(temp, 'wx', mode)
  try {
    try { await handle.writeFile(body, 'utf8'); await handle.sync() }
    finally { await handle.close() }
    if (await readText(path) !== expected) throw new Error('File changed since preview. Generate a new preview.')
    await rename(temp, path)
  } finally {
    await rm(temp, { force: true })
  }
}

export async function projectRoot(path: string): Promise<string> {
  const initial = await directory(path)
  for (let dir = initial; ; dir = dirname(dir)) {
    try { await lstat(dir + sep + '.git'); return dir }
    catch (error) { if (!missing(error)) throw error }
    if (dirname(dir) === dir) return initial
  }
}
