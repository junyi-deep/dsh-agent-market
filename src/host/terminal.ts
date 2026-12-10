import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { directory } from './files.ts'

const execute = promisify(execFile)
// The script is static. The already-quoted resume command arrives as an argument.
const terminal = [
  'on run argv',
  'tell application "Terminal"',
  'activate',
  'do script (item 1 of argv)',
  'end tell',
  'end run',
].join('\n')

export async function openMacTerminal(command: string, cwd: string) {
  if (process.platform !== 'darwin') throw new Error('Copy the resume command to continue on this platform')
  await directory(cwd)
  try { await execute('/usr/bin/osascript', ['-e', terminal, command], { timeout: 12_000 }) }
  catch { throw new Error('Terminal could not open. Copy the resume command to continue.') }
}
