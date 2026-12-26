import { createHash, randomUUID } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { getCACertificates } from 'node:tls';
import { tmpdir } from 'node:os';
import { parse } from 'yaml';
import { name } from '../shared/contracts.js';
import { validGitDirectory, validGitRef } from '../shared/skill-source.js';
import { entries, inside, missing, readText, record, string, verifyWritePath } from './files.js';
import { cli } from './cli.js';
export async function skillManifest(path) {
    const body = await readText(path, 512_000);
    if (body === null)
        throw new Error('SKILL.md is missing');
    const front = /^---\s*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(body);
    if (!front?.[1])
        throw new Error('SKILL.md needs YAML front matter with name and description');
    const meta = record(parse(front[1], { maxAliasCount: 0 }));
    const description = string(meta.description);
    if (!description?.trim())
        throw new Error('SKILL.md needs a description');
    return { name: name.parse(meta.name), description: description.slice(0, 1000), body };
}
export async function digestBundle(path) {
    const info = await lstat(path).catch(error => { if (missing(error))
        return null; throw error; });
    if (!info)
        return null;
    if (!info.isDirectory() || info.isSymbolicLink())
        throw new Error('Linked skill directories require native management');
    const hash = createHash('sha256');
    let files = 0;
    let total = 0;
    async function visit(dir) {
        for (const file of (await entries(dir)).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
            if (++files > 4096)
                throw new Error('Skill contains too many files');
            const full = join(dir, file.name);
            hash.update(relative(path, full).split(sep).join('/') + '\0');
            if (file.isDirectory()) {
                hash.update('dir\0');
                await visit(full);
                continue;
            }
            if (!file.isFile())
                throw new Error('Skill contains a link or unsupported file: ' + file.name);
            total += (await stat(full)).size;
            if (total > 32 * 1024 * 1024)
                throw new Error('Skill is larger than 32 MiB');
            hash.update(await readFile(full));
            hash.update('\0');
        }
    }
    await visit(path);
    return hash.digest('hex');
}
export async function saveBundle(source, destination) {
    const manifest = await skillManifest(join(source, 'SKILL.md'));
    const digest = await digestBundle(source);
    if (!digest)
        throw new Error('Skill folder disappeared');
    await placeBundle(source, destination, dirname(destination), null, digest);
    return { ...manifest, digest };
}
export async function placeBundle(source, path, root, expected, digest) {
    await verifyWritePath(root, path);
    const temp = path + '.agent-market-' + randomUUID();
    const backup = temp + '-old';
    let moved = false;
    let committed = false;
    try {
        if (source !== null) {
            await mkdir(dirname(path), { recursive: true });
            await cp(source, temp, { recursive: true, force: false, errorOnExist: true });
            if (await digestBundle(temp) !== digest)
                throw new Error('Source skill changed or contains unsupported files');
        }
        await verifyWritePath(root, path);
        if (await digestBundle(path) !== expected)
            throw new Error('Skill changed since preview. Generate a new preview.');
        if (expected !== null) {
            await rename(path, backup);
            moved = true;
        }
        if (source !== null)
            await rename(temp, path);
        committed = true;
    }
    catch (error) {
        if (moved)
            await rename(backup, path);
        throw error;
    }
    finally {
        await rm(temp, { recursive: true, force: true });
        if (committed && moved)
            await rm(backup, { recursive: true, force: true });
    }
}
// Retry only an unavailable Schannel revocation service, never an explicit rejection.
export async function fetchSkill(repo, args, target, options, run = cli, windows = process.platform === 'win32') {
    try {
        await run('git', [...args, ...target], options);
    }
    catch (error) {
        const message = error instanceof Error ? error.message : '';
        if (!windows || !/schannel:/i.test(message) ||
            !/\b(?:CRYPT_E_NO_REVOCATION_CHECK|CRYPT_E_REVOCATION_OFFLINE|0x8009201[23])\b/i.test(message) ||
            /\b(?:CRYPT_E_REVOKED|CERT_E_REVOKED|0x80092010|0x800B010C)\b/i.test(message))
            throw error;
        options.signal?.throwIfAborted();
        // System and global Git config are isolated. Give OpenSSL an explicit trust
        // store when Git for Windows would otherwise depend on its system config.
        const env = { ...options.env };
        if (!env.GIT_SSL_CAINFO) {
            const path = join(repo, '.git', 'agent-market-ca.pem');
            await writeFile(path, getCACertificates('default').join('\n'), { flag: 'wx' });
            env.GIT_SSL_CAINFO = path;
        }
        try {
            await run('git', [...args, '-c', 'http.sslBackend=openssl', '-c', 'http.sslVerify=true', ...target], { ...options, env });
        }
        catch (retry) {
            options.signal?.throwIfAborted();
            const detail = retry instanceof Error ? retry.message : String(retry);
            throw new Error('Windows 无法检查证书吊销状态，Git OpenSSL 重试失败。请检查代理和证书信任链，或从本地目录导入。' + detail);
        }
    }
}
/** Discover manifests only in the selected checkout. Never follow links or enter a skill's own examples. */
export async function gitSkillDirectories(root, signal) {
    const queue = [''];
    const matches = [];
    for (const path of queue) {
        signal?.throwIfAborted();
        const files = await entries(join(root, path));
        const manifest = files.find(entry => entry.name === 'SKILL.md');
        if (manifest) {
            if (!manifest.isFile())
                throw new Error('SKILL.md must be a regular file');
            matches.push(path);
            continue;
        }
        for (const entry of files) {
            if (!entry.isDirectory() || entry.isSymbolicLink() || ['.git', 'node_modules'].includes(entry.name))
                continue;
            if (queue.length >= 4096)
                throw new Error('Too many folders to scan. Choose a specific skill directory.');
            const next = path ? path + '/' + entry.name : entry.name;
            if (next.length <= 512 && validGitDirectory(next))
                queue.push(next);
        }
    }
    return matches.sort();
}
export async function importGitSkill(url, ref, folder, accept, signal, run = cli) {
    const remote = new URL(url);
    if (remote.protocol !== 'https:' || remote.username || remote.password || remote.search || remote.hash)
        throw new Error('Use a repository HTTPS URL without credentials');
    if (!validGitRef(ref))
        throw new Error('Use a branch, tag or commit SHA');
    if (!validGitDirectory(folder) || isAbsolute(folder))
        throw new Error('Choose a path relative to the repository');
    const repo = await mkdtemp(join(tmpdir(), 'agent-market-skill-'));
    try {
        const args = ['-C', repo, '-c', 'core.hooksPath=' + join(repo, '.git', 'disabled-hooks'), '-c', 'protocol.file.allow=never'];
        const env = {
            ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1',
            GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
        };
        const options = { signal, timeout: 90_000, env };
        // Never inherit a switch that disables HTTPS certificate verification.
        for (const key of Object.keys(env)) {
            if (/^GIT_(?:SSL_NO_VERIFY|DIR|WORK_TREE|INDEX_FILE|CONFIG_(?:PARAMETERS|COUNT|KEY_\d+|VALUE_\d+))$/i.test(key))
                delete env[key];
        }
        await run('git', [...args, 'init', '--quiet'], options);
        await fetchSkill(repo, args, ['fetch', '--depth=1', '--quiet', remote.href, ref || 'HEAD'], options, run);
        await run('git', [...args, 'checkout', '--detach', '--quiet', 'FETCH_HEAD'], options);
        const revision = (await run('git', [...args, 'rev-parse', 'HEAD'], options)).trim();
        await verifyWritePath(repo, resolve(repo, folder || '.'));
        const source = await realpath(resolve(repo, folder || '.'));
        if (!inside(await realpath(repo), source) || folder.split(/[\\/]/).includes('.git'))
            throw new Error('Skill folder must stay inside the repository');
        if (basename(source) === '.git')
            throw new Error('Choose a skill folder');
        // Keep Git metadata outside the imported package when the skill is at the repository root.
        await rm(join(repo, '.git'), { recursive: true, force: true });
        // The callback still needs the checkout while hashing and copying the skill.
        return await accept(source, revision);
    }
    finally {
        await rm(repo, { recursive: true, force: true });
    }
}
//# sourceMappingURL=skills.js.map