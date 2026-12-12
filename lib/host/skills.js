import { createHash, randomUUID } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { parse } from 'yaml';
import { name } from '../shared/contracts.js';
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
export async function importGitSkill(url, ref, folder, accept, signal) {
    const remote = new URL(url);
    if (remote.protocol !== 'https:' || remote.username || remote.password || remote.search || remote.hash)
        throw new Error('Use a repository HTTPS URL without credentials');
    if (ref && (!/^[A-Za-z0-9][A-Za-z0-9/_.-]{0,200}$/.test(ref) || ref.includes('..')))
        throw new Error('Use a branch, tag or commit SHA');
    if (isAbsolute(folder))
        throw new Error('Choose a path relative to the repository');
    const repo = await mkdtemp(join(tmpdir(), 'agent-market-skill-'));
    try {
        const args = ['-C', repo, '-c', 'core.hooksPath=' + join(repo, '.disabled-hooks'), '-c', 'protocol.file.allow=never'];
        const options = { signal, timeout: 90_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' } };
        await cli('git', [...args, 'init', '--quiet'], options);
        await cli('git', [...args, 'fetch', '--depth=1', '--quiet', remote.href, ref || 'HEAD'], options);
        await cli('git', [...args, 'checkout', '--detach', '--quiet', 'FETCH_HEAD'], options);
        const revision = (await cli('git', [...args, 'rev-parse', 'HEAD'], options)).trim();
        const source = await realpath(resolve(repo, folder || '.'));
        if (!inside(await realpath(repo), source) || folder.split(/[\\/]/).includes('.git'))
            throw new Error('Skill folder must stay inside the repository');
        if (basename(source) === '.git')
            throw new Error('Choose a skill folder');
        // Keep Git metadata outside the imported package when the skill is at the repository root.
        await rm(join(repo, '.git'), { recursive: true, force: true });
        return accept(source, revision);
    }
    finally {
        await rm(repo, { recursive: true, force: true });
    }
}
//# sourceMappingURL=skills.js.map