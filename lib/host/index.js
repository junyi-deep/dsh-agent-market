import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { randomUUID } from 'node:crypto';
import { mkdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import * as c from '../shared/contracts.js';
import { bundleName, contribution, namespace, serviceKey } from '../shared/remote.js';
import { Changes } from './changes.js';
import { cliEnvironment } from './cli.js';
import { ProjectMcp } from './dsh.js';
import { directory, readText, record } from './files.js';
import { Inventory, locationId, openCodeMajor } from './inventory.js';
import { importMcpText, mcpDisplay, renderMcp, resolveMcpCwd, resolveRefs } from './mcp.js';
import { promptBlock, removePrompt } from './prompt.js';
import { openLocalPath } from './terminal.js';
import { NativeResources } from './native-resources.js';
import { Plugins } from './plugins.js';
import { dshProjectFile, getRoots, skillDirectory } from './roots.js';
import { Sessions } from './sessions.js';
import { GitSkillUpdates } from './skill-updates.js';
import { digestBundle, gitSkillDirectories, importGitSkill, saveBundle, skillManifest } from './skills.js';
import { declarations } from './storage.js';
export const name = 'agent-market';
export const inject = ['storageDomain', 'typert'];
class AgentMarket extends TypertRemoteService {
    store;
    roots = getRoots();
    dataDir = join(this.roots.dsh, 'agent-market');
    inventory;
    changes;
    scoped;
    skillUpdates;
    nativePlugins;
    native;
    history;
    version;
    mutation = Promise.resolve();
    constructor(ctx, store) {
        super(ctx, serviceKey, { namespace });
        this.store = store;
        this.inventory = new Inventory(ctx, this.roots);
        this.scoped = new ProjectMcp(ctx, this.roots, store);
        this.changes = new Changes(ctx, this.inventory, store, this.dataDir, this.scoped);
        this.skillUpdates = new GitSkillUpdates(store, this.dataDir);
        this.nativePlugins = new Plugins(ctx, this.roots);
        this.native = new NativeResources(ctx, this.roots);
        this.history = new Sessions(ctx, this.roots, store, join(this.dataDir, 'session-index.sqlite'));
        ctx.effect(() => () => this.history.close());
    }
    owner(action) {
        const invocation = this.ctx.invocation;
        if (invocation?.peer.principal.kind !== 'owner' || invocation.peer.signal.aborted) {
            throw new RemoteError('gateway/invocation-unavailable', 'Agent Market is available to the authenticated local DSH owner', { endpoint: namespace + '/' + action });
        }
    }
    async openVersion(signal) {
        if (this.version && this.version.at > Date.now())
            return this.version.value;
        const value = await openCodeMajor(signal);
        this.version = { at: Date.now() + 60_000, value };
        return value;
    }
    async snapshot(request, signal) {
        this.owner('snapshot');
        const { project, values, errors } = await this.inventory.collect(c.selection.parse(request), await this.openVersion(signal), signal);
        const registry = this.ctx.get('workspaceRegistry');
        const workspaces = registry?.list().map(ws => ({
            path: registry.environments.mainDirectory(ws.defaultEnvironmentId), title: ws.title,
        })) ?? [];
        const trusted = project ? this.scoped.isTrusted(project, await readText(dshProjectFile(project)).catch(() => null)) : false;
        const records = [...this.store.table('assets').entries()].map(([, item]) => item);
        const locations = values.flatMap(({ view, instruction }) => {
            const base = view.scope === 'project' ? project : null;
            const matching = records.filter(item => item.project === base || item.project === undefined);
            if (instruction !== undefined) {
                let native = instruction;
                const applied = records.flatMap(item => {
                    if (item.kind !== 'prompt')
                        return [];
                    try {
                        if (!promptBlock(instruction, item.id))
                            return [];
                        native = removePrompt(native, item.id);
                        return [{ ...view, id: locationId(view.agent, 'prompt', view.path, item.id), name: item.name, assetId: item.id }];
                    }
                    catch {
                        return [];
                    }
                });
                return native.trim() ? [...applied, { ...view, writable: false }] : applied;
            }
            const installed = view.kind === 'skill' ? this.store.table('skills').get(dirname(view.path)) : undefined;
            return [{
                    ...view, managed: !!installed && !installed.backup,
                    conflict: view.kind === 'mcp' && this.inventory.conflicts(values, view.name),
                    status: view.agent === 'dsh' && view.kind === 'mcp' && view.scope === 'project' && !trusted && view.status === 'configured' ? 'pending' : view.status,
                    assetId: view.kind === 'skill' ? installed?.assetId
                        : matching.find(item => item.kind === 'mcp' && item.name === view.name)?.id,
                }];
        });
        for (const [path, record] of this.store.table('skills').entries()) {
            const { backup, agent } = record;
            if (!backup || !agent)
                continue;
            const item = this.store.table('assets').get(record.assetId);
            if (item?.kind !== 'skill' || (item.project ?? null) !== project)
                continue;
            locations.push({ kind: 'skill', name: item.name, path: join(path, 'SKILL.md'), status: 'disabled',
                id: 'backup-' + locationId(agent, 'skill', path, item.name), assetId: item.id, backup, agent, writable: true,
                direct: dirname(path) === skillDirectory(this.roots, agent, project), link: record.link,
                scope: project ? 'project' : 'user' });
        }
        const linked = new Set(locations.map(row => row.assetId));
        const assets = records.filter(item => (item.project ?? null) === project || linked.has(item.id)).map(item => item.kind === 'mcp'
            ? { kind: item.kind, id: item.id, name: item.name, project: item.project, spec: c.mcp.parse(mcpDisplay(item.spec)) } : item);
        return { project, workspaces, locations, assets, errors, bodySearch: this.history.indexing, projectMcpTrusted: trusted };
    }
    async preview(request, signal) {
        this.owner('preview');
        const input = c.previewRequest.parse(request);
        if (input.kind === 'mcp' && input.draft) {
            const previous = input.assetId ? this.store.table('assets').get(input.assetId) : undefined;
            if (previous?.kind !== 'mcp')
                throw new Error('MCP definition was removed');
            input.draft = rehydrate(input.draft, previous.spec);
        }
        return this.changes.preview(input, await this.openVersion(signal), signal);
    }
    async command(request, signal) {
        this.owner('command');
        const input = c.command.parse(request);
        if (input.action === 'resolveProject')
            return { body: await directory(input.project) };
        if (input.action === 'checkSkills')
            return { skills: await this.skillUpdates.check(input.ids, signal) };
        if (input.action === 'openResource' || input.action === 'inspect' || input.action === 'testMcp' || input.action === 'exportSession' || input.action === 'resumeSession')
            return this.execute(input, signal);
        return this.serialize(() => this.execute(input, signal));
    }
    async plugins(request, signal) {
        this.owner('plugins');
        return this.nativePlugins.list(c.pluginRequest.parse(request), signal);
    }
    async plugin(request, signal) {
        this.owner('plugin');
        return this.serialize(async () => ({ message: await this.nativePlugins.mutate(c.pluginMutation.parse(request), signal) }));
    }
    async nativeList(request, signal) {
        this.owner('nativeList');
        return this.native.list(c.nativeQuery.parse(request), signal);
    }
    async nativeDocument(request) {
        this.owner('nativeDocument');
        return this.native.read(c.nativeTarget.parse(request));
    }
    async writeNative(request, signal) {
        this.owner('writeNative');
        const input = c.nativeWrite.parse(request);
        return this.serialize(async () => {
            signal?.throwIfAborted();
            await this.native.write(input);
            return {};
        });
    }
    async sessions(request, signal) {
        this.owner('sessions');
        return this.history.list(c.sessionQuery.parse(request), signal);
    }
    async session(request, signal) {
        this.owner('session');
        return this.history.read(c.sessionKey.parse(request).key, signal);
    }
    serialize(work) {
        const run = this.mutation.then(work);
        this.mutation = run.then(() => { }, () => { });
        return run;
    }
    async execute(input, signal) {
        signal?.throwIfAborted();
        const assets = this.store.table('assets');
        const base = 'project' in input && input.project ? await directory(input.project) : null;
        switch (input.action) {
            case 'saveMcp': {
                const existing = input.id ? assets.get(input.id) : undefined;
                if (input.id && existing?.kind !== 'mcp')
                    throw new Error('MCP definition was removed');
                const spec = existing?.kind === 'mcp' ? rehydrate(input.spec, existing.spec) : input.spec;
                if (existing?.kind === 'mcp' && existing.name !== input.name)
                    throw new Error('An existing MCP name cannot be changed');
                const id = await this.saveMcp(input.name, spec, !!input.id, input.id, base);
                if (!id)
                    throw new Error('An MCP already uses this name. Edit it or choose a different name.');
                return { id, message: 'MCP saved' };
            }
            case 'importText': {
                const items = importMcpText(input.body);
                let imported = 0;
                for (const item of items)
                    if (await this.saveMcp(item.name, item.spec, input.overwrite, undefined, base))
                        imported++;
                return { message: String(imported) + ' MCP definition(s) imported' };
            }
            case 'skillDigests': {
                const { values } = await this.inventory.collect({ project: base, scope: base ? 'project' : 'user' }, await this.openVersion(signal), signal);
                const digests = {};
                for (const entry of values) {
                    if (!entry.skillDirectory || !input.ids.includes(entry.view.id))
                        continue;
                    try {
                        digests[entry.view.id] = await digestBundle(await directory(entry.skillDirectory)) ?? '';
                    }
                    catch {
                        digests[entry.view.id] = '';
                    }
                }
                return { digests };
            }
            case 'importNative': {
                const entry = await this.inventory.locate(input.id, input.project, await this.openVersion(signal), signal);
                const scope = entry.view.scope === 'project' ? base : null;
                if (entry.mcp?.spec) {
                    const id = await this.saveMcp(c.name.parse(entry.mcp.name), entry.mcp.spec, false, undefined, scope);
                    return { id };
                }
                if (entry.skillDirectory) {
                    const id = await this.storeSkill(await directory(entry.skillDirectory), entry.skillDirectory, scope);
                    return { id };
                }
                throw new Error('This resource does not support import');
            }
            case 'importSkill': {
                const dir = await directory(input.path);
                return { id: await this.storeSkill(dir, dir, base), message: 'Skill added' };
            }
            case 'gitSkill': {
                return importGitSkill(input.url, input.ref, input.directory, async (folder, revision) => {
                    const matches = await gitSkillDirectories(folder, signal);
                    if (matches.length !== 1) {
                        const prefix = input.directory.replace(/[\\/]+$/, '');
                        const skillDirectories = matches.map(path => prefix && prefix !== '.' ? prefix + '/' + path : path);
                        return { skillDirectories: skillDirectories.filter(path => path.length <= 512) };
                    }
                    const nested = matches[0];
                    const directory = nested ? [input.directory, nested].filter(Boolean).join('/') : input.directory;
                    if (directory.length > 512)
                        throw new Error('Skill directory is too long');
                    const id = await this.storeSkill(join(folder, nested), input.url, base, { ref: input.ref, directory, revision });
                    return { id, message: 'Skill added' };
                }, signal);
            }
            case 'updateSkill':
                await this.skillUpdates.upgrade(input.id, input.token, signal);
                return {};
            case 'savePrompt': {
                const id = input.id ?? randomUUID();
                const existing = assets.get(id);
                if (input.id && existing?.kind !== 'prompt')
                    throw new Error('Prompt was removed');
                if (/<!-- \/?agent-market:/.test(input.body))
                    throw new Error('Prompt text contains reserved ownership markers');
                await assets.put(id, { kind: 'prompt', id, project: existing ? existing.project : base, name: input.title, body: input.body });
                return { id, message: 'Prompt saved' };
            }
            case 'deleteAsset': {
                const existing = assets.get(input.id);
                if (existing?.kind === 'skill') {
                    if ([...this.store.table('skills').entries()].some(([, item]) => item.assetId === input.id))
                        throw new Error('Uninstall this skill from its remaining Agents first');
                    await assets.delete(input.id);
                    // Retain content-addressed history. External links may still use it.
                }
                else
                    await assets.delete(input.id);
                return { message: 'Removed' };
            }
            case 'openResource': {
                const entry = input.locationId ? await this.inventory.locate(input.locationId, base, await this.openVersion(signal), signal) : undefined;
                const item = input.assetId ? assets.get(input.assetId) : undefined;
                const path = entry && entry.view.kind !== 'mcp' ? (input.folder ? dirname(entry.view.path) : entry.view.path)
                    : item?.kind === 'skill' ? join(this.dataDir, 'skills', item.id, item.digest, input.folder ? '' : 'SKILL.md') : undefined;
                if (!path || !(await stat(path))[input.folder ? 'isDirectory' : 'isFile']())
                    throw new Error('Resource path no longer exists');
                await openLocalPath(path, input.folder);
                return {};
            }
            case 'inspect': {
                const entry = await this.inventory.locate(input.id, input.project, await this.openVersion(signal), signal);
                if (entry.mcp)
                    return { body: renderMcp(entry.mcp.raw) };
                return { body: entry.view.path === 'DSH profile' ? '' : (await readText(entry.view.path, 512_000)) ?? '' };
            }
            case 'testMcp': {
                const asset = input.assetId ? assets.get(input.assetId) : undefined;
                const entry = input.locationId ? await this.inventory.locate(input.locationId, input.project, await this.openVersion(signal), signal) : undefined;
                const spec = entry?.mcp?.spec ?? (asset?.kind === 'mcp' ? asset.spec : undefined);
                if (!spec)
                    throw new Error('Select a supported MCP definition');
                if (input.project)
                    await directory(input.project);
                return { message: await probe(spec, input.project ?? this.roots.home, signal) };
            }
            case 'trustProjectMcp': {
                await this.scoped.authorize(await directory(input.project), input.enabled);
                return { message: input.enabled ? 'Project MCP enabled locally' : 'Project MCP disabled locally' };
            }
            case 'bodySearch': {
                await this.history.setIndex(input.enabled);
                return { message: input.enabled ? 'Local session body search enabled' : 'Local session index removed' };
            }
            case 'resumeSession': {
                await this.history.launch(input.key);
                return { message: 'Opened the original Agent in Terminal' };
            }
            case 'exportSession': return this.history.export(input.key, input.offset, signal);
            case 'apply': return { results: await this.changes.apply(input.id, signal) };
        }
    }
    async saveMcp(name, spec, overwrite, id, project) {
        const assets = this.store.table('assets');
        const existing = id ? assets.get(id) : undefined;
        const match = [...assets.entries()].find(([, entry]) => entry.kind === 'mcp' && entry.name === name && (entry.project ?? null) === project)?.[1];
        if (match && !overwrite)
            return undefined;
        if (match && id && match.id !== id)
            throw new Error('An MCP already uses this name');
        const key = id ?? match?.id ?? randomUUID();
        const previous = existing ?? match;
        await assets.put(key, { kind: 'mcp', id: key, project: previous ? previous.project : project,
            name, spec, detached: previous?.kind === 'mcp' ? previous.detached : undefined });
        return key;
    }
    async storeSkill(folder, source, project, git) {
        const assets = this.store.table('assets');
        const manifest = await skillManifest(join(folder, 'SKILL.md'));
        const digest = await digestBundle(folder);
        if (!digest)
            throw new Error('Skill is missing');
        const existing = [...assets.entries()].find(([, item]) => item.kind === 'skill' && item.name === manifest.name && (item.project ?? null) === project)?.[1];
        if (existing?.kind === 'skill' && (existing.source !== source || existing.gitDirectory !== git?.directory)) {
            throw new Error('A skill of the same name already exists from another source');
        }
        if (existing?.kind === 'skill' && existing.digest !== digest) {
            throw new Error('同名技能已有托管版本，请使用检查更新或先卸载托管版本。');
        }
        const key = existing?.id ?? randomUUID();
        const destination = join(this.dataDir, 'skills', key, digest);
        await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
        if (await digestBundle(destination) === null) {
            const copied = await saveBundle(folder, destination);
            if (copied.digest !== digest)
                throw new Error('Source changed during import');
        }
        await assets.put(key, { kind: 'skill', id: key, project, name: manifest.name, description: manifest.description,
            digest, source, gitRef: git?.ref, gitDirectory: git?.directory, gitRevision: git?.revision });
        return key;
    }
}
function rehydrate(incoming, original) {
    const merge = (updated, previous) => updated && Object.fromEntries(Object.entries(updated).map(([k, v]) => [k, v === '[redacted]' && previous?.[k] !== undefined ? previous[k] : v]));
    if (incoming.transport === 'stdio' && original.transport === 'stdio') {
        const preview = c.mcp.parse(mcpDisplay(original));
        const args = preview.transport === 'stdio' && JSON.stringify(incoming.args) === JSON.stringify(preview.args) ? original.args : incoming.args;
        return { ...incoming, args, env: merge(incoming.env, original.env) };
    }
    if (incoming.transport === 'http' && original.transport === 'http') {
        return { ...incoming, url: incoming.url === record(mcpDisplay(original)).url ? original.url : incoming.url, headers: merge(incoming.headers, original.headers) };
    }
    return incoming;
}
async function probe(spec, cwd, signal) {
    const timeout = AbortSignal.timeout(12_000);
    const control = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const client = new Client({ name: 'dsh-agent-market', version: '0.1.0' });
    const env = (source) => Object.fromEntries(Object.entries(source ?? {}).map(([key, value]) => [key, resolveRefs(value)]));
    const transport = spec.transport === 'stdio' ? new StdioClientTransport({
        command: resolveRefs(spec.command), args: spec.args?.map(resolveRefs), cwd: resolveMcpCwd(spec.cwd, cwd),
        env: { ...Object.fromEntries(Object.entries(cliEnvironment()).filter(([key, value]) => ['path', 'pathext', 'systemroot', 'comspec', 'home', 'userprofile', 'temp', 'tmp'].some(entry => entry.toLowerCase() === key.toLowerCase()) && typeof value === 'string')), ...env(spec.env) },
        stderr: 'pipe',
    }) : new StreamableHTTPClientTransport(new URL(spec.url), { requestInit: { headers: {
                ...env(spec.headers), ...(spec.bearerEnv ? { Authorization: 'Bearer ' + resolveRefs('$' + '{' + spec.bearerEnv + '}') } : {}),
            } } });
    const cancel = () => { void transport.close().catch(() => { }); };
    control.addEventListener('abort', cancel, { once: true });
    try {
        control.throwIfAborted();
        if (transport instanceof StdioClientTransport)
            transport.stderr?.on('data', () => { });
        await client.connect(transport, { signal: control, timeout: 12_000 });
        const name = client.getServerVersion()?.name;
        let suffix = '';
        if (client.getServerCapabilities()?.tools) {
            const tools = await client.listTools(undefined, { signal: control, timeout: 4000 });
            suffix = ' · ' + tools.tools.length + ' tools';
        }
        return 'Connected' + (name ? ' · ' + name : '') + suffix;
    }
    catch {
        throw new Error('MCP connection failed or was cancelled. Check the native configuration and credentials.');
    }
    finally {
        control.removeEventListener('abort', cancel);
        await client.close().catch(() => { });
    }
}
export async function apply(ctx) {
    const store = await ctx.storageDomain.open(declarations);
    ctx.effect(() => () => store.close());
    const fiber = ctx.plugin(class extends AgentMarket {
        constructor(owner) { super(owner, store); }
    });
    ctx.inject([serviceKey], scope => {
        scope.effect(() => scope.typert.register({
            package: bundleName, face: 'host', schemas: [], model: { services: [], events: [], objects: [] }, invocations: contribution.descriptors,
        }));
    });
    await fiber;
}
//# sourceMappingURL=index.js.map