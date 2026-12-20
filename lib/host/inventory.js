import { readlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { agents } from '../shared/contracts.js';
import { directory, entries, errorText, hash, inside, readText, record } from './files.js';
import { dshServerNames, readDshLegacy, readDshUser } from './dsh.js';
import { jsonDocument } from './config-files.js';
import { nativeEntries, readMcpDocument, sameMcp } from './mcp.js';
import { instructions, skillDirectory, skillSources } from './roots.js';
import { skillManifest } from './skills.js';
import { cliVersion } from './cli.js';
export const locationId = (ag, kind, path, name) => hash([ag, kind, path, name].join('\0'));
export async function openCodeMajor(signal) {
    const version = await cliVersion('opencode', signal);
    return version?.match(/\b(\d+)\./)?.[1] === '1' ? 1 : 2;
}
async function opencodeDocuments(roots, project, version) {
    const base = project ?? roots.opencode;
    const directories = project ? [base, join(base, '.opencode')] : [base];
    const paths = directories.flatMap(dir => ['opencode.json', 'opencode.jsonc'].map(name => join(dir, name)));
    const docs = [];
    for (const path of paths) {
        if (await readText(path) !== null)
            docs.push(await readMcpDocument(roots, 'opencode', project, version, { path }));
    }
    return docs.length ? docs : [await readMcpDocument(roots, 'opencode', project, version)];
}
export async function documents(ctx, roots, agent, project, version) {
    if (agent === 'dsh' && project === null) {
        const doc = readDshUser(ctx);
        return [...readDshLegacy(ctx), ...(doc ? [doc] : [])];
    }
    if (agent === 'opencode') {
        const docs = await opencodeDocuments(roots, project, version);
        if (project === null && roots.openConfig && !docs.some(doc => doc.path === roots.openConfig)) {
            docs.push(await readMcpDocument(roots, agent, project, version, { path: roots.openConfig, readOnly: true }));
        }
        return docs;
    }
    const docs = [await readMcpDocument(roots, agent, project, version)];
    if (agent === 'claude' && project !== null) {
        docs.push(await readMcpDocument(roots, agent, project, version, { path: roots.claudeJson, privateClaude: true, readOnly: true }));
    }
    return docs;
}
async function instructionFiles(roots, ag, base) {
    const standard = instructions(roots, ag, base);
    if (ag !== 'opencode')
        return standard;
    const config = await opencodeDocuments(roots, base, 2);
    for (const file of config) {
        const extra = jsonDocument(file.revision ?? '').instructions;
        if (!Array.isArray(extra))
            continue;
        for (const value of extra) {
            if (typeof value !== 'string' || /[*?\[\]]|^https?:/.test(value))
                continue;
            const path = resolve(dirname(file.path), value);
            if (inside(base ?? roots.opencode, path))
                standard.push(path);
        }
    }
    return [...new Set(standard)];
}
export class Inventory {
    ctx;
    roots;
    constructor(ctx, roots) {
        this.ctx = ctx;
        this.roots = roots;
    }
    async collect(selection, version, signal) {
        const project = selection.project ? await directory(selection.project) : null;
        if (selection.scope === 'project' && !project)
            throw new Error('Select a project directory');
        const scopes = selection.scope === 'user' ? [null] : selection.scope === 'project' ? [project] : project ? [null, project] : [null];
        const values = [];
        const errors = [];
        await Promise.all(agents.map(async (ag) => {
            try {
                for (const base of scopes) {
                    signal?.throwIfAborted();
                    const scope = base ? 'project' : 'user';
                    const targetDocs = await documents(this.ctx, this.roots, ag, base, version);
                    const dshProfileNames = ag === 'dsh' && base ? dshServerNames(this.ctx) : undefined;
                    for (const doc of targetDocs) {
                        for (const item of nativeEntries(doc)) {
                            const profileWins = dshProfileNames?.has(item.name);
                            if (!profileWins) {
                                const earlier = values.findLast(itemBefore => itemBefore.view.agent === ag && itemBefore.view.kind === 'mcp' && itemBefore.view.name === item.name);
                                if (earlier)
                                    earlier.view.status = 'overridden';
                            }
                            values.push({ mcp: item, view: {
                                    id: locationId(ag, 'mcp', doc.path, item.name), agent: ag, scope, path: doc.path, kind: 'mcp', name: item.name,
                                    status: profileWins ? 'overridden' : !item.spec ? 'unsupported' : !item.enabled ? 'disabled' : base || selection.scope !== 'effective' ? 'configured' : 'inherited',
                                    active: Boolean(item.spec && item.enabled),
                                    runtime: ag === 'dsh' && !base ? this.ctx.get('mcpManager')?.list().find(x => x.name === item.name)?.status.state : undefined,
                                    writable: doc.writable,
                                    description: doc.writable ? undefined : 'Native override',
                                } });
                        }
                    }
                    for (const root of skillSources(this.roots, ag, base).reverse()) {
                        for (const item of await entries(root)) {
                            if (item.name.startsWith('.'))
                                continue;
                            const source = join(root, item.name);
                            const path = item.isDirectory() || item.isSymbolicLink() ? join(source, 'SKILL.md') : source;
                            if (path === source && !(ag === 'dsh' && item.name.endsWith('.md')))
                                continue;
                            try {
                                const manifest = await skillManifest(path);
                                if (ag === 'dsh') {
                                    const earlier = values.findLast(({ view }) => view.agent === ag && view.kind === 'skill' && view.name === manifest.name);
                                    if (earlier)
                                        earlier.view.status = 'overridden';
                                }
                                values.push({ skillDirectory: path === source ? undefined : source, view: {
                                        direct: root === skillDirectory(this.roots, ag, base),
                                        link: item.isSymbolicLink() ? await readlink(source) : undefined,
                                        id: locationId(ag, 'skill', path, manifest.name), agent: ag, scope, path, kind: 'skill', name: manifest.name,
                                        status: base || selection.scope !== 'effective' ? 'configured' : 'inherited', description: manifest.description, writable: item.isDirectory() || item.isSymbolicLink(),
                                    } });
                            }
                            catch (error) {
                                if (!(error instanceof Error) || !/SKILL.md is missing/.test(error.message)) {
                                    errors.push({ agent: ag, message: 'Skill ' + item.name + ': ' + errorText(error) });
                                }
                            }
                        }
                    }
                    let codexOverride = false;
                    for (const path of await instructionFiles(this.roots, ag, base)) {
                        const content = await readText(path);
                        if (content === null)
                            continue;
                        const name = basename(path);
                        values.push({ instruction: content, view: {
                                id: locationId(ag, 'prompt', path, name), agent: ag, scope, path, kind: 'prompt', name,
                                status: codexOverride ? 'overridden' : base || selection.scope !== 'effective' ? 'configured' : 'inherited', writable: true,
                            } });
                        if (ag === 'codex' && name === 'AGENTS.override.md' && content.trim())
                            codexOverride = true;
                    }
                }
            }
            catch (error) {
                if (signal?.aborted)
                    signal.throwIfAborted();
                errors.push({ agent: ag, message: errorText(error) });
            }
        }));
        if (selection.scope !== 'project') {
            for (const item of this.ctx.get('mcpManager')?.list() ?? []) {
                if (values.some(({ view }) => view.agent === 'dsh' && view.kind === 'mcp' && view.scope === 'user' && view.name === item.name))
                    continue;
                values.push({ view: {
                        id: locationId('dsh', 'mcp', 'DSH profile', item.name), agent: 'dsh', scope: 'user', path: 'DSH profile', kind: 'mcp', name: item.name,
                        status: selection.scope === 'effective' ? 'inherited' : 'configured', runtime: item.status.state, writable: false, description: 'Provided by a DSH plugin',
                    } });
            }
        }
        return { project, values, errors };
    }
    async locate(id, project, version, signal) {
        const { values } = await this.collect({ project, scope: 'effective' }, version, signal);
        const row = values.find(item => item.view.id === id || (item.instruction &&
            [...item.instruction.matchAll(/<!-- agent-market:([a-f0-9-]+) -->/g)].some(([, key]) => key && locationId(item.view.agent, 'prompt', item.view.path, key) === id)));
        if (!row)
            throw new Error('The original resource has changed. Refresh the inventory.');
        return row;
    }
    async target(ag, project, version, name) {
        const docs = await documents(this.ctx, this.roots, ag, project, version);
        const existing = docs.findLast(doc => Object.hasOwn(doc.entries, name));
        return existing ?? docs.findLast(doc => doc.writable);
    }
    conflicts(values, resource) {
        const entries = values.filter(entry => entry.view.kind === 'mcp' && entry.view.name === resource && entry.view.status !== 'overridden' && entry.mcp?.spec);
        return entries.length > 1 && entries.some(entry => !sameMcp(entry.mcp?.spec, entries[0]?.mcp?.spec));
    }
}
//# sourceMappingURL=inventory.js.map