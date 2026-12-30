import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { unlink } from 'node:fs/promises';
import { agents } from '../shared/contracts.js';
import { atomicText, directory, errorText, hash, readText, record, verifyWritePath } from './files.js';
import { dshServerNames, writeDshUser } from './dsh.js';
import { documents, Inventory } from './inventory.js';
import { inactiveWithoutRemoval, nativeSpec, nativeValue, renderMcp, validProjectDsh } from './mcp.js';
import { instructions, instructionTarget, skillDirectory, skillSources } from './roots.js';
import { skillPlan } from './skill-sync.js';
import { applyPrompt, promptBlock, removePrompt } from './prompt.js';
export { applyPrompt } from './prompt.js';
const result = (path, status, message) => ({ path, status, message });
export class Changes {
    ctx;
    inventory;
    store;
    dataDir;
    scoped;
    pending = new Map();
    queue = Promise.resolve();
    constructor(ctx, inventory, store, dataDir, scoped) {
        this.ctx = ctx;
        this.inventory = inventory;
        this.store = store;
        this.dataDir = dataDir;
        this.scoped = scoped;
    }
    async preview(input, version, signal) {
        const project = input.project ? await directory(input.project) : null;
        const base = input.scope === 'project' ? project : null;
        if (input.scope === 'project' && !base)
            throw new Error('Select a project directory');
        const id = randomUUID();
        const operations = new Map();
        const inventory = input.kind !== 'mcp' ? await this.inventory.collect({ project, scope: input.scope }, version, signal) : undefined;
        for (const agent of new Set(input.agents)) {
            signal?.throwIfAborted();
            try {
                if (input.kind === 'mcp' && input.action === 'remove') {
                    const docs = (await documents(this.ctx, this.inventory.roots, agent, base, version))
                        .filter(doc => Object.hasOwn(doc.entries, input.name));
                    for (const doc of docs.length ? docs : [undefined]) {
                        const operation = await this.mcp(input, agent, base, version, signal, doc);
                        operations.set(operation.view.path, operation);
                    }
                    continue;
                }
                const sources = inventory?.values.filter(({ view, instruction }) => {
                    if (view.agent !== agent || view.kind !== input.kind)
                        return false;
                    if (input.kind === 'skill') {
                        if (input.shared && (agent !== 'codex' || base))
                            throw new Error('Invalid shared skill scope');
                        return view.direct === !input.shared && !!input.locationIds?.includes(view.id);
                    }
                    return input.kind === 'prompt' && !input.locationId && (input.action === 'apply' || input.action === 'remove') &&
                        instruction !== undefined && !!promptBlock(instruction, input.assetId);
                }) ?? [];
                if (input.kind === 'skill' && sources.length > 1)
                    throw new Error('此目录中存在同名技能，请在来源中选择具体路径。');
                for (const source of sources.length ? sources : [undefined]) {
                    const change = input.kind === 'mcp' ? await this.mcp(input, agent, base, version, signal)
                        : input.kind === 'skill' ? await this.skill(input, agent, base, source)
                            : await this.prompt(input, agent, base, version, signal, source?.view.path);
                    const old = operations.get(change.view.path);
                    if (old) {
                        if (!old.view.agents.includes(agent))
                            old.view.agents.push(agent);
                    }
                    else
                        operations.set(change.view.path, change);
                }
            }
            catch (error) {
                operations.set('error:' + agent, { view: { agents: [agent], path: '', before: '', after: '', label: input.action, error: errorText(error) } });
            }
        }
        if (input.kind !== 'mcp') {
            for (const change of operations.values()) {
                if (!change.view.path)
                    continue;
                for (const agent of agents) {
                    const match = input.kind === 'prompt'
                        ? instructions(this.inventory.roots, agent, base).includes(change.view.path)
                        : skillSources(this.inventory.roots, agent, base).includes(dirname(change.view.path));
                    if (match && !change.view.agents.includes(agent))
                        change.view.agents.push(agent);
                }
            }
            for (const change of operations.values()) {
                if (!change.view.path)
                    continue;
                for (const { view } of inventory?.values ?? []) {
                    if ((view.path === change.view.path || view.path === join(change.view.path, 'SKILL.md')) && !change.view.agents.includes(view.agent)) {
                        change.view.agents.push(view.agent);
                    }
                }
            }
        }
        for (const [key, item] of this.pending)
            if (item.expires < Date.now() || this.pending.size > 39)
                this.pending.delete(key);
        const expires = Date.now() + 5 * 60_000;
        this.pending.set(id, { expires, operations: [...operations.values()] });
        return { id, changes: [...operations.values()].map(change => change.view) };
    }
    apply(id, signal) {
        const planned = this.pending.get(id);
        this.pending.delete(id);
        if (!planned || planned.expires <= Date.now())
            throw new Error('Preview expired. Generate a new preview.');
        const run = this.queue.then(async () => {
            const output = [];
            for (const [index, { view, commit }] of planned.operations.entries()) {
                signal?.throwIfAborted();
                if (!commit) {
                    output.push(result(view.path || view.agents.join(', '), 'failed', view.error));
                    continue;
                }
                const key = id + ':' + index;
                const entry = { at: Date.now(), path: view.path, expected: hash(view.after) };
                try {
                    await this.store.table('operations').put(key, { ...entry, status: 'applying' });
                    const value = await commit();
                    await this.store.table('operations').put(key, { ...entry, status: 'updated' });
                    output.push(value);
                }
                catch (error) {
                    await this.store.table('operations').put(key, { ...entry, status: 'failed' });
                    output.push(result(view.path, 'failed', errorText(error)));
                }
            }
            const old = [...this.store.table('operations').entries()].filter(([, entry]) => entry.at < Date.now() - 7 * 24 * 60 * 60_000);
            if (old.length)
                await this.store.table('operations').deleteMany(old.map(([key]) => key));
            return output;
        });
        this.queue = run.then(() => { }, () => { });
        return run;
    }
    asset(id, kind) {
        const asset = this.store.table('assets').get(id);
        if (!asset || asset.kind !== kind)
            throw new Error('Resource is missing');
        return asset;
    }
    async mcp(input, agent, base, version, signal, knownDoc) {
        const selected = !knownDoc && input.locationId ? await this.inventory.locate(input.locationId, base, version, signal) : undefined;
        const doc = knownDoc ?? ((selected && selected.mcp) && selected.view.agent === agent && selected.view.scope === input.scope
            ? selected.mcp.document : await this.inventory.target(agent, base, version, input.name));
        if (!doc?.writable)
            throw new Error('This source is managed by the original Agent');
        const existing = doc.entries[input.name];
        const noOp = input.action !== 'publish' && existing === undefined;
        let value;
        if (input.action === 'publish') {
            const specification = input.draft ?? (input.assetId ? this.asset(input.assetId, 'mcp').spec : selected?.mcp?.spec);
            if (!specification)
                throw new Error('Select an MCP definition');
            const saved = input.assetId ? this.store.table('assets').get(input.assetId) : undefined;
            const detached = saved?.kind === 'mcp' ? saved.detached?.[doc.path] : undefined;
            const restore = existing === undefined && detached?.specHash === hash(JSON.stringify(specification)) && !input.draft;
            if (agent === 'dsh' && base) {
                validProjectDsh((restore ? nativeSpec(detached.raw) : undefined) ?? specification);
                if (dshServerNames(this.ctx).has(input.name)) {
                    throw new Error('A user-level DSH MCP already uses this name');
                }
            }
            value = restore ? detached.raw : nativeValue(doc, specification, true, existing ?? detached?.raw);
        }
        else if ((input.action === 'enable' || input.action === 'disable') && !noOp) {
            if (!inactiveWithoutRemoval(agent))
                throw new Error('Manage this MCP switch in the original Agent');
            const enabled = input.action === 'enable';
            if (enabled && agent === 'dsh' && base) {
                if (dshServerNames(this.ctx).has(input.name))
                    throw new Error('A user-level DSH MCP already uses this name');
                const specification = nativeSpec(existing);
                if (!specification)
                    throw new Error('This MCP declaration is unsupported');
                validProjectDsh(specification);
            }
            value = { ...Object(existing), ...(agent === 'opencode' && doc.version === 2 ? { disabled: !enabled } : { enabled }) };
        }
        const dshUser = agent === 'dsh' && !base;
        if (!dshUser)
            await verifyWritePath(doc.root, doc.path);
        const after = noOp ? doc.revision : doc.update(input.name, value);
        const before = renderMcp(existing);
        const rendered = renderMcp(value);
        return {
            view: { agents: [agent], path: doc.path, before, after: rendered, label: input.action },
            commit: async () => {
                if (after === doc.revision || after === null)
                    return result(doc.path, 'unchanged');
                if (input.action === 'remove' && input.assetId && existing !== undefined) {
                    const table = this.store.table('assets');
                    const saved = table.get(input.assetId);
                    if (saved?.kind === 'mcp') {
                        await table.put(saved.id, { ...saved, detached: {
                                ...saved.detached, [doc.path]: { specHash: hash(JSON.stringify(saved.spec)), raw: record(existing) },
                            } });
                    }
                }
                if (dshUser)
                    await writeDshUser(this.ctx, doc, after);
                else {
                    await verifyWritePath(doc.root, doc.path);
                    await atomicText(doc.path, after, doc.revision);
                }
                if (agent === 'dsh')
                    await this.scoped.refreshAll();
                return result(doc.path, 'updated', agent === 'dsh' && base ? 'Review and enable this project MCP locally' : undefined);
            },
        };
    }
    async skill(input, agent, base, selected) {
        const item = this.asset(input.assetId, 'skill');
        if ((item.project ?? null) !== base)
            throw new Error('Skill scope changed');
        if (input.shared && (agent !== 'codex' || base))
            throw new Error('Invalid shared skill scope');
        const dir = input.shared ? join(this.inventory.roots.shared, 'skills') : skillDirectory(this.inventory.roots, agent, base);
        if (selected && (selected.view.name !== item.name || !selected.view.writable || !selected.skillDirectory ||
            dirname(selected.skillDirectory) !== dir))
            throw new Error('The skill source changed');
        const parked = [...this.store.table('skills').entries()].find(([path, row]) => row.assetId === item.id && row.backup && row.agent === agent && dirname(path) === dir);
        const path = selected?.skillDirectory ?? parked?.[0] ?? join(dir, item.name);
        return skillPlan(this.store, this.dataDir, item, agent, path, base ?? dirname(dir), input.action === 'publish', !!selected, input.resync);
    }
    async prompt(input, agent, base, version, signal, knownPath) {
        const item = this.asset(input.assetId, 'prompt');
        const chosen = input.locationId ? await this.inventory.locate(input.locationId, base, version, signal) : undefined;
        const path = knownPath ?? (chosen?.view.agent === agent && chosen.view.scope === input.scope && chosen.view.kind === 'prompt'
            ? chosen.view.path : instructionTarget(this.inventory.roots, agent, base));
        const root = base ?? dirname(path);
        await verifyWritePath(root, path);
        const before = await readText(path, 512_000);
        const previous = this.store.table('prompt_undo').get(path);
        if (input.action === 'undo' && (!previous || before === null || hash(before) !== previous.afterHash)) {
            throw new Error('There is no clean previous change to undo');
        }
        const remove = () => {
            if (before === null)
                return null;
            const remaining = removePrompt(before, item.id);
            if (remaining === before)
                return before;
            // Only the last, unchanged append can prove which separator newlines we own.
            const original = previous?.before ?? '';
            if (previous && previous.afterHash === hash(before) && remaining.startsWith(original)
                && /^(?:\r?\n){0,2}$/.test(remaining.slice(original.length)))
                return previous.before;
            return remaining || null;
        };
        const after = input.action === 'undo' ? previous.before : input.action === 'replace' ? item.body
            : input.action === 'remove' ? remove() : applyPrompt(before ?? '', { id: item.id, body: input.draft ?? item.body });
        return {
            view: { agents: [agent], path, before: before ?? '', after: after ?? '', label: input.action },
            commit: async () => {
                if (before === after)
                    return result(path, 'unchanged');
                await verifyWritePath(root, path);
                if (after === null) {
                    if (await readText(path) !== before)
                        throw new Error('File changed since preview. Generate a new preview.');
                    await unlink(path);
                }
                else
                    await atomicText(path, after, before);
                if (input.action === 'undo' || after === null)
                    await this.store.table('prompt_undo').delete(path);
                else
                    await this.store.table('prompt_undo').put(path, { before, afterHash: hash(after) });
                return result(path, 'updated');
            },
        };
    }
}
//# sourceMappingURL=changes.js.map