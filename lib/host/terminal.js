import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { directory } from './files.js';
const execute = promisify(execFile);
// The script is static. The already-quoted resume command arrives as an argument.
const terminal = [
    'on run argv',
    'tell application "Terminal"',
    'activate',
    'do script (item 1 of argv)',
    'end tell',
    'end run',
].join('\n');
export async function openMacTerminal(command, cwd) {
    if (process.platform !== 'darwin')
        throw new Error('Copy the resume command to continue on this platform');
    await directory(cwd);
    try {
        await execute('/usr/bin/osascript', ['-e', terminal, command], { timeout: 12_000 });
    }
    catch {
        throw new Error('Terminal could not open. Copy the resume command to continue.');
    }
}
export async function openLocalPath(path, folder) {
    if (process.platform === 'darwin') {
        await execute('/usr/bin/open', [path], { timeout: 8000 });
        return;
    }
    if (process.platform !== 'win32')
        throw new Error('Opening local resources requires macOS or Windows');
    await new Promise((resolve, reject) => {
        const child = spawn(folder ? 'explorer.exe' : 'notepad.exe', [path], { detached: true, stdio: 'ignore' });
        child.once('error', reject);
        child.once('spawn', () => { child.unref(); resolve(); });
    });
}
//# sourceMappingURL=terminal.js.map