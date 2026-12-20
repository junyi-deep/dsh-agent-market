import { dirname, isAbsolute, join, resolve } from 'node:path';
import { errorText, hash, inside, verifyWritePath } from './files.js';
import { digestBundle, importGitSkill, placeBundle, saveBundle, skillManifest } from './skills.js';
import { switchSkillLink, verifyManagedLink } from './skill-sync.js';
async function inspect(root, skill, revision, targets) {
    const folder = skill.gitDirectory || '.';
    if (isAbsolute(folder) || folder.split(/[\\/]/).includes('.git'))
        throw new Error('Invalid skill folder');
    const source = resolve(root, folder);
    await verifyWritePath(root, source);
    const digest = await digestBundle(source);
    if (!digest)
        throw new Error('Missing upstream skill');
    const { name, description } = await skillManifest(join(source, 'SKILL.md'));
    if (name !== skill.name)
        throw new Error('Upstream skill name changed');
    const token = hash(JSON.stringify([skill.id, skill.digest, skill.gitRevision, skill.source, skill.gitRef,
        skill.gitDirectory, revision, digest, targets]));
    return { source, digest, description, token };
}
export class GitSkillUpdates {
    store;
    dataDir;
    checkout;
    constructor(store, dataDir, checkout = importGitSkill) {
        this.store = store;
        this.dataDir = dataDir;
        this.checkout = checkout;
    }
    targets(id) {
        return [...this.store.table('skills').entries()].filter(([, row]) => row.assetId === id && !row.backup)
            .map(([path, row]) => ({ path, digest: row.digest, mode: row.mode })).sort((a, b) => a.path.localeCompare(b.path));
    }
    async check(ids, signal) {
        const groups = new Map();
        for (const id of new Set(ids)) {
            const item = this.store.table('assets').get(id);
            if (item?.kind !== 'skill' || item.gitRef === undefined)
                continue;
            const key = JSON.stringify([item.source, item.gitRef]);
            const group = groups.get(key) ?? [];
            group.push(item);
            groups.set(key, group);
        }
        const results = [];
        const queue = groups.values();
        function failed(id, error) {
            signal?.throwIfAborted();
            results.push({ id, status: 'failed', paths: [], message: errorText(error).slice(0, 320) });
        }
        const worker = async () => {
            for (const group of queue) {
                const first = group[0];
                try {
                    await this.checkout(first.source, first.gitRef, '', async (root, revision) => {
                        for (const item of group) {
                            signal?.throwIfAborted();
                            try {
                                const targets = this.targets(item.id);
                                const { digest, token } = await inspect(root, item, revision, targets);
                                const changed = digest !== item.digest || targets.some(target => target.digest !== digest);
                                results.push({ id: item.id, status: changed ? 'available' : 'current', revision, token, paths: targets.map(t => t.path) });
                            }
                            catch (error) {
                                failed(item.id, error);
                            }
                        }
                    }, signal);
                }
                catch (error) {
                    for (const item of group)
                        failed(item.id, error);
                }
            }
        };
        await Promise.all([worker(), worker()]);
        return results;
    }
    async upgrade(id, token, signal) {
        const assets = this.store.table('assets');
        const item = assets.get(id);
        if (item?.kind !== 'skill' || item.gitRef === undefined)
            throw new Error('Git skill is missing');
        await this.checkout(item.source, item.gitRef, '', async (root, revision) => {
            const targets = this.targets(id);
            const next = await inspect(root, item, revision, targets);
            if (next.token !== token)
                throw new Error('Source or installed targets changed. Check for updates again.');
            const cache = (digest) => join(this.dataDir, 'skills', id, digest);
            const anchor = (path) => item.project && inside(item.project, path) ? item.project : dirname(dirname(path));
            const changes = targets.filter(row => row.digest !== next.digest);
            for (const { path, digest, mode } of changes) {
                if (mode === 'link')
                    await verifyManagedLink(path, anchor(path), cache(digest));
                else {
                    await verifyWritePath(anchor(path), path);
                    if (await digestBundle(path) !== digest)
                        throw new Error('Local changes or missing skill: ' + path);
                }
                if (await digestBundle(cache(digest)) !== digest)
                    throw new Error('Missing original skill backup');
            }
            signal?.throwIfAborted();
            const destination = cache(next.digest);
            if (await digestBundle(destination) === null)
                await saveBundle(next.source, destination);
            if (await digestBundle(destination) !== next.digest)
                throw new Error('Invalid cached skill');
            const written = [];
            const skills = this.store.table('skills');
            try {
                for (const target of changes) {
                    signal?.throwIfAborted();
                    if (target.mode === 'link')
                        await switchSkillLink(target.path, anchor(target.path), cache(target.digest), destination);
                    else
                        await placeBundle(destination, target.path, anchor(target.path), target.digest, next.digest);
                    written.push(target);
                    await skills.put(target.path, { assetId: id, digest: next.digest, mode: target.mode });
                }
                await assets.put(id, { ...item, digest: next.digest, gitRevision: revision, description: next.description });
            }
            catch (error) {
                const failures = [];
                for (const { path, digest, mode } of written.reverse()) {
                    try {
                        if (mode === 'link')
                            await switchSkillLink(path, anchor(path), destination, cache(digest));
                        else
                            await placeBundle(cache(digest), path, anchor(path), next.digest, digest);
                        await skills.put(path, { assetId: id, digest, mode });
                    }
                    catch {
                        failures.push(path);
                    }
                }
                if (failures.length)
                    throw new Error('Could not restore: ' + failures.join(', '));
                throw error;
            }
        }, signal);
    }
}
//# sourceMappingURL=skill-updates.js.map