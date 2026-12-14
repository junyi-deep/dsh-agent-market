import { delimiter, join } from 'node:path';
import { homedir } from 'node:os';
import spawn from 'cross-spawn';
import { errorText } from './files.js';
export function cliEnvironment(base = process.env) {
    const home = homedir();
    const extra = process.platform === 'win32'
        ? [base.APPDATA && join(base.APPDATA, 'npm'), base.LOCALAPPDATA && join(base.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'), join(home, '.local', 'bin')]
        : [join(home, '.local', 'bin'), join(home, '.bun', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
    const pathKey = Object.keys(base).find(key => key.toLowerCase() === 'path') ?? 'PATH';
    return { ...base, [pathKey]: [...new Set([...(base[pathKey] ?? '').split(delimiter).filter(Boolean), ...extra.filter(Boolean)])].join(delimiter) };
}
// Schannel can append system messages in the Windows code page to Git's UTF-8 stderr.
export function decodeDiagnostic(bytes, windows = process.platform === 'win32') {
    const text = bytes.toString('utf8');
    if (windows && text.includes('\uFFFD')) {
        try {
            return new TextDecoder('gb18030', { fatal: true }).decode(bytes);
        }
        catch { /* Keep the UTF-8 diagnostic on unsupported or mixed encodings. */ }
    }
    return text;
}
export async function cli(name, args, options = {}) {
    if (args.some(arg => typeof arg !== 'string' || /[\x00\r\n]/.test(arg)))
        throw new Error('Invalid CLI argument');
    const signal = options.signal
        ? AbortSignal.any([options.signal, AbortSignal.timeout(options.timeout ?? 15_000)])
        : AbortSignal.timeout(options.timeout ?? 15_000);
    signal.throwIfAborted();
    const limit = options.limit ?? 8 * 1024 * 1024;
    return new Promise((resolve, reject) => {
        const child = spawn(name, [...args], {
            cwd: options.cwd, env: cliEnvironment(options.env), windowsHide: true,
            stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = Buffer.alloc(0);
        let complete = false;
        const finish = (error) => {
            if (complete)
                return;
            complete = true;
            signal.removeEventListener('abort', onAbort);
            if (error)
                reject(error);
            else
                resolve(stdout);
        };
        const onAbort = () => { child.kill(); finish(new Error(name + ' command timed out or was cancelled')); };
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted)
            onAbort();
        child.stdout?.setEncoding('utf8').on('data', chunk => {
            stdout += String(chunk);
            if (stdout.length > limit) {
                child.kill();
                finish(new Error(name + ' returned too much output'));
            }
        });
        child.stderr?.on('data', (chunk) => {
            stderr = Buffer.concat([stderr, chunk.subarray(-8192)]).subarray(-8192);
        });
        child.on('error', error => finish(error));
        child.on('close', code => {
            if (code === 0) {
                finish();
                return;
            }
            const safe = decodeDiagnostic(stderr).replace(/https?:\/\/[^\s"'<>]+/gi, '[URL]').replace(/(bearer\s+|token[=: ]+|api[-_ ]?key[=: ]+)\S+/gi, '$1[redacted]');
            finish(new Error(name + ' exited with status ' + code + (safe.trim() ? ': ' + safe.trim().slice(0, 320) : '')));
        });
        child.stdin?.on('error', () => { });
        child.stdin?.end(options.input);
    });
}
export async function cliVersion(agent, signal) {
    try {
        return (await cli(agent, ['--version'], { signal, timeout: 5500 })).trim().slice(0, 120);
    }
    catch (error) {
        if (signal?.aborted)
            throw new Error(errorText(error));
        return null;
    }
}
//# sourceMappingURL=cli.js.map