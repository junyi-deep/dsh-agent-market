import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readlink, realpath, rename, rmdir, symlink, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { missing, verifyWritePath } from './files.js';
import { digestBundle, placeBundle } from './skills.js';
const info = (path) => lstat(path).catch(e => { if (!missing(e))
    throw e; });
const vacant = async (path) => {
    if (await info(path))
        throw new Error('目标已被占用，已保留原文件，请刷新后检查来源。' + path);
};
const linked = (source, path) => symlink(source, path, process.platform === 'win32' ? 'junction' : 'dir');
export async function installSkill(source, path, root, digest, create = linked) {
    await verifyWritePath(root, dirname(path));
    await mkdir(dirname(path), { recursive: true });
    await verifyWritePath(root, dirname(path));
    await vacant(path);
    if (await digestBundle(source) !== digest)
        throw new Error('托管源已修改，请先检查本地内容。');
    try {
        await create(source, path);
        return 'link';
    }
    catch (error) {
        if (!['EPERM', 'EACCES', 'ENOTSUP', 'ENOSYS', 'EINVAL'].includes(error.code ?? ''))
            throw error;
        await placeBundle(source, path, root, null, digest);
        return 'copy';
    }
}
export async function verifyManagedLink(path, root, source) {
    await verifyWritePath(root, dirname(path));
    if (!(await info(path))?.isSymbolicLink() || await realpath(path) !== await realpath(source)) {
        throw new Error('技能链接已被替换，已保留当前链接。' + path);
    }
}
// Stage the new link next to the old one. Never copy through a link or delete its target.
export async function switchSkillLink(path, root, previous, next) {
    await verifyManagedLink(path, root, previous);
    const temp = path + '.agent-market-' + randomUUID();
    const original = temp + '-original';
    await linked(next, temp);
    try {
        await verifyManagedLink(path, root, previous);
        await rename(path, original);
        try {
            await verifyManagedLink(original, root, previous);
            await vacant(path);
            await rename(temp, path);
        }
        catch (error) {
            await vacant(path);
            await rename(original, path);
            throw error;
        }
    }
    finally {
        await unlink(temp).catch(e => { if (!missing(e))
            throw e; });
    }
    await unlink(original);
}
export async function skillPlan(store, dataDir, item, agent, path, root, enable, selected, resync = false) {
    const table = store.table('skills');
    const record = table.get(path);
    const source = join(dataDir, 'skills', item.id, item.digest);
    const guard = () => verifyWritePath(root, dirname(path));
    const plan = (label, before, after, apply) => ({
        view: { agents: [agent], path, before, after, label },
        commit: async () => {
            const current = store.table('assets').get(item.id);
            if (current?.kind !== 'skill' || current.digest !== item.digest)
                throw new Error('托管源已更新，请重新预览。');
            if (JSON.stringify(record) !== JSON.stringify(table.get(path)))
                throw new Error('技能记录已更新，请刷新。');
            await guard();
            await apply();
            return { path, status: 'updated' };
        },
    });
    await guard();
    if (record && record.assetId !== item.id)
        throw new Error('该路径已有另一份托管记录，未改动。');
    if (resync && (!enable || !record?.backup))
        throw new Error('请先备份并停用现有技能。');
    if (record?.backup && !resync) {
        if (!enable)
            throw new Error('原件已备份，当前路径有新的内容，未改动。');
        await vacant(path);
        const backup = record.backup;
        const check = async () => {
            await verifyWritePath(dataDir, dirname(backup));
            if (record.link !== undefined) {
                if (await readlink(backup) !== record.link || !(await info(resolve(dirname(path), record.link)))) {
                    throw new Error('原链接或目标已变更，备份仍保留在 ' + backup);
                }
            }
            else if (await digestBundle(backup) !== record.digest)
                throw new Error('备份已变更，请检查 ' + backup);
        };
        await check();
        return plan('restore', backup, path + (record.link ? '\n→ ' + record.link : ''), async () => {
            await check();
            await vacant(path);
            await rename(backup, path);
            try {
                await table.delete(path);
            }
            catch (error) {
                await rename(path, backup);
                throw error;
            }
            await rmdir(dirname(backup)).catch(() => { });
        });
    }
    if (enable) {
        await vacant(path);
        if (await digestBundle(source) !== item.digest)
            throw new Error('托管源缺失或有本地修改，请检查 ' + source);
        return plan(resync ? 'resync' : 'publish', record?.backup ?? '', path + '\n→ ' + source, async () => {
            const mode = await installSkill(source, path, root, item.digest);
            try {
                await table.put(path, { assetId: item.id, digest: item.digest, mode });
            }
            catch (error) {
                if (mode === 'link') {
                    await verifyManagedLink(path, root, source);
                    await unlink(path);
                }
                else
                    await placeBundle(null, path, root, item.digest, null);
                throw error;
            }
        });
    }
    if (!selected)
        throw new Error('未找到选中的技能，请刷新。');
    const link = (await info(path))?.isSymbolicLink() ? await readlink(path) : undefined;
    const fingerprint = async () => {
        if (link !== undefined && await readlink(path) !== link)
            throw new Error('Skill link changed since preview');
        const digest = await digestBundle(link === undefined ? path : await realpath(path));
        if (!digest)
            throw new Error('技能目录已移除，请刷新。');
        return digest;
    };
    const digest = await fingerprint();
    const managed = record && record.digest === digest && record.digest === item.digest &&
        await digestBundle(source) === digest && (link === undefined ? record.mode !== 'link' : record.mode === 'link' && await realpath(path) === await realpath(source));
    const before = path + (link === undefined ? '' : '\n→ ' + link);
    // Moving the directory entry preserves local edits, relative links and permissions.
    // Across volumes rename fails safely, leaving the original intact.
    const backup = join(dataDir, 'backups', randomUUID(), item.name);
    return plan(managed ? 'remove' : 'backup', before, managed ? '' : backup, async () => {
        await verifyWritePath(dataDir, dirname(backup));
        await mkdir(dirname(backup), { recursive: true, mode: 0o700 });
        await verifyWritePath(dataDir, dirname(backup));
        if (await fingerprint() !== digest)
            throw new Error('技能在预览后发生变化，请重新确认。');
        await rename(path, backup);
        try {
            if (!managed)
                await table.put(path, { assetId: item.id, digest, backup, link, agent });
            else
                await table.delete(path);
        }
        catch (error) {
            await vacant(path);
            await rename(backup, path);
            throw error;
        }
        if (managed && link !== undefined)
            await unlink(backup);
        if (managed && link === undefined)
            await placeBundle(null, backup, dataDir, digest, null);
        if (managed)
            await rmdir(dirname(backup)).catch(() => { });
    });
}
//# sourceMappingURL=skill-sync.js.map