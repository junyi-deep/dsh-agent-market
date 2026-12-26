import { dirname, join, isAbsolute } from 'node:path';
import { cli, cliVersion } from './cli.js';
import { jsonDocument, jsonEdit, tomlDocument, tomlEntry } from './config-files.js';
import { atomicText, directory, entries, readText, record, string, verifyWritePath } from './files.js';
import { checkPluginUpdates } from './plugin-updates.js';
import { openCodeVersion } from './mcp.js';
import { openCodeFile } from './roots.js';
const lifecycle = ['remove', 'enable', 'disable', 'update'];
const rows = (value) => Array.isArray(value) ? value : [];
const safeName = /^[a-z0-9][a-z0-9._/-]*(?:@[a-z0-9][a-z0-9._+/-]*)?$/i;
function jsonOutput(input) {
    try {
        return JSON.parse(input.trim());
    }
    catch {
        throw new Error('The native CLI did not return supported JSON');
    }
}
function textId(input) {
    return string(input) ?? string(record(input).name) ?? string(record(input).id);
}
const displaySource = (value) => value?.replace(/(https?:\/\/)[^/@ ]+@/g, '$1').replace(/([?&](?:token|key)=)[^& ]+/gi, '$1[redacted]');
export class Plugins {
    ctx;
    roots;
    constructor(ctx, roots) {
        this.ctx = ctx;
        this.roots = roots;
    }
    async list(input, signal) {
        const catalogs = [];
        const list = await this.inventory(input, catalogs, signal);
        if (!input.check)
            return list;
        return checkPluginUpdates(this.ctx, this.roots, input, list, catalogs, signal);
    }
    async inventory(input, catalogs, signal) {
        const project = input.project && input.scope !== 'user' ? await directory(input.project) : null;
        if (input.scope === 'project' && !project)
            throw new Error('Select a project directory');
        if (input.agent === 'dsh') {
            const manager = this.ctx.get('pluginManager');
            if (!manager)
                return { entries: [], installed: true, installable: false, sources: [], message: 'This profile has no Plugin Manager' };
            const bundles = await manager.listBundles();
            const items = bundles.filter(item => item.installed || item.enabled || (input.discovery && (item.official || item.availability === 'profile')));
            return {
                entries: items.map(item => ({
                    id: item.name, title: item.name, enabled: item.enabled, installed: item.installed || item.availability === 'installation',
                    scope: 'user', source: displaySource(item.source), version: item.version,
                    actions: input.scope === 'project' || item.readOnlyReason || item.name === 'dsh-agent-market' ? []
                        : item.installTarget && !item.installed && item.availability === 'missing' ? ['install']
                            : [
                                item.enabled ? 'disable' : 'enable',
                                ...(item.removable ? ['remove'] : []),
                                ...(item.update === 'registry' ? ['update'] : []),
                            ],
                })),
                installed: true, installable: input.scope !== 'project', sources: [],
                message: input.scope !== 'user' ? 'These DSH bundles are shared by this profile’s projects.' : undefined,
            };
        }
        const version = await cliVersion(input.agent, signal);
        switch (input.agent) {
            case 'claude': return this.claude(input, project, version, catalogs, signal);
            case 'codex': return this.codex(input, project, version, catalogs, signal);
            case 'opencode': return this.opencode(input, project, version);
            case 'pi': return this.pi(input, project, version, signal);
        }
    }
    async claude(input, project, version, catalogs, signal) {
        if (!version)
            return { entries: [], installed: false, installable: false, sources: [], message: 'Claude Code CLI is unavailable' };
        const discover = input.discovery ? ['--available'] : [];
        const raw = jsonOutput(await cli('claude', ['plugin', 'list', '--json', ...discover], { cwd: project ?? undefined, signal, timeout: input.discovery ? 90000 : 20000, limit: 32 * 1024 * 1024 }));
        const found = Array.isArray(raw) ? raw : rows(record(raw).installed);
        const entries = found.flatMap(item => {
            const data = record(item);
            const id = string(data.id);
            if (!id)
                return [];
            const nativeScope = string(data.scope) ?? 'user';
            if (input.scope === 'user' && nativeScope !== 'user')
                return [];
            if (input.scope === 'project' && nativeScope === 'user')
                return [];
            if (project && string(data.projectPath) && data.projectPath !== project)
                return [];
            const path = string(data.projectPath ?? data.installPath);
            const manageable = nativeScope === 'user' || nativeScope === 'project';
            return [{
                    id, title: id.split('@')[0], source: id.split('@').at(-1), version: string(data.version),
                    enabled: project ? data.projectEnabled !== false && data.enabled !== false : data.enabled !== false,
                    installed: true, scope: nativeScope === 'user' ? 'user' : 'project', path,
                    actions: manageable ? [...lifecycle] : [],
                }];
        });
        if (input.discovery) {
            const known = new Set(entries.map(entry => entry.id));
            for (const item of rows(record(raw).available)) {
                const data = record(item);
                const id = string(data.pluginId ?? data.id);
                if (!id || known.has(id))
                    continue;
                known.add(id);
                entries.push({
                    id, title: string(data.name) ?? id, source: string(data.marketplaceName ?? data.marketplace),
                    description: string(data.description)?.trim(), version: string(data.version),
                    enabled: false, installed: false, scope: input.scope === 'project' ? 'project' : 'user', actions: ['install'],
                });
            }
        }
        const sources = await this.marketplaces('claude', catalogs, signal);
        return { entries, installed: true, installable: true, sources };
    }
    async codex(input, project, version, catalogs, signal) {
        const userFile = join(this.roots.codex, 'config.toml');
        const localFile = project ? join(project, '.codex', 'config.toml') : null;
        const user = record(tomlDocument(await readText(userFile) ?? '').plugins);
        const local = localFile ? record(tomlDocument(await readText(localFile) ?? '').plugins) : {};
        let found = {};
        let message;
        if (version) {
            try {
                found = record(jsonOutput(await cli('codex', ['plugin', 'list', '--json', ...(input.discovery ? ['--available'] : [])], { cwd: project ?? undefined, timeout: 8000, signal })));
            }
            catch {
                message = 'This Codex CLI did not return its plugin catalog. Configuration declarations are shown.';
            }
        }
        const entries = [];
        const indexById = (items) => {
            const index = new Map();
            for (const item of rows(items)) {
                const row = record(item);
                const id = string(row.pluginId);
                if (id && !index.has(id))
                    index.set(id, row);
            }
            return index;
        };
        const installedById = indexById(found.installed);
        const availableById = indexById(found.available);
        const ids = new Set([...Object.keys(user), ...Object.keys(local), ...installedById.keys(), ...availableById.keys()]);
        for (const id of ids) {
            const installed = installedById.get(id);
            const available = availableById.get(id);
            const current = installed ?? available;
            const own = input.scope === 'project' || (input.scope === 'effective' && Object.hasOwn(local, id));
            if (own && !Object.hasOwn(local, id) && !installed && !Object.hasOwn(user, id))
                continue;
            const declaration = record(own ? local[id] ?? user[id] : user[id]);
            const present = !!installed || Object.hasOwn(user, id) || Object.hasOwn(local, id);
            const manageable = own ? ['enable', 'disable', ...(Object.hasOwn(local, id) ? ['remove'] : [])]
                : present ? ['enable', 'disable', ...(version ? ['remove', 'update'] : [])]
                    : version ? ['install'] : [];
            entries.push({
                id, title: string(current?.name) ?? id, enabled: declaration.enabled !== false && (declaration.enabled === true || current?.enabled !== false), installed: present,
                scope: own ? 'project' : 'user', path: own ? localFile ?? undefined : userFile, version: string(present ? installed?.version : available?.version),
                source: string(current?.marketplaceName), description: string(current?.description)?.trim() || string(available?.description)?.trim(), actions: [...manageable],
            });
        }
        const sources = version ? await this.marketplaces('codex', catalogs, signal) : [];
        return { entries, installed: version !== null, installable: input.scope !== 'project' && version !== null, sources, message };
    }
    async marketplaces(agent, catalogs, signal) {
        try {
            const value = jsonOutput(await cli(agent, ['plugin', 'marketplace', 'list', '--json'], { signal }));
            const sources = rows(Array.isArray(value) ? value : record(value).marketplaces);
            catalogs.push(...sources.map(record));
            return sources.map(textId).filter((id) => !!id);
        }
        catch {
            return [];
        }
    }
    async opencode(input, project, version) {
        const items = [];
        for (const base of levels(input.scope, project)) {
            const config = await openCodeFile(this.roots, base);
            const data = jsonDocument(await readText(config) ?? '');
            const line = openCodeVersion(data, detectOpenVersion(version));
            const packages = rows(data[line === 2 ? 'plugins' : 'plugin']);
            const controls = packages.filter((item) => typeof item === 'string' && item.startsWith('-'));
            for (const item of packages) {
                const id = Array.isArray(item) ? string(item[0]) : string(record(item).package) ?? string(item);
                if (!id || id === '*' || id.startsWith('-'))
                    continue;
                items.push({ id, title: id, source: 'OpenCode config', path: config, scope: base ? 'project' : 'user',
                    installed: true, enabled: !controls.includes('-' + stripVersion(id)),
                    actions: line === 2 ? ['remove', 'enable', 'disable', 'update'] : ['remove', 'update'],
                });
            }
            const local = join(base ? join(base, '.opencode') : this.roots.opencode, 'plugins');
            for (const item of await entries(local)) {
                if (!item.isDirectory() && !/\.[jt]s$/.test(item.name))
                    continue;
                const id = join(local, item.name);
                items.push({
                    id, title: item.name, path: id, scope: base ? 'project' : 'user', source: 'Native plugin directory',
                    installed: true, enabled: !controls.includes('-' + item.name.replace(/\.[jt]s$/, '')), actions: [],
                });
            }
        }
        return { entries: items, installed: version !== null, installable: true, sources: ['npm', 'Local directory'], message: !version ? 'OpenCode CLI is unavailable. Saved declarations are shown.' : undefined };
    }
    async pi(input, project, version, signal) {
        const packages = [];
        for (const base of levels(input.scope, project)) {
            const path = piSettings(this.roots, base);
            for (const item of rows(jsonDocument(await readText(path) ?? '').packages)) {
                const source = piSource(item);
                if (!source)
                    continue;
                packages.push({ id: source, title: source, source: displaySource(source), installed: true, enabled: !piDisabled(item),
                    path, scope: base ? 'project' : 'user', actions: version ? [...lifecycle] : ['enable', 'disable'],
                });
            }
        }
        if (input.discovery) {
            const response = await fetch('https://registry.npmjs.org/-/v1/search?text=keywords%3Api-package&size=24', { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000) });
            if (!response.ok)
                throw new Error('Pi package registry is unavailable');
            const data = record(await response.json());
            for (const item of rows(data.objects)) {
                const manifest = record(record(item).package);
                const name = string(manifest.name);
                if (!name || packages.some(entry => packageIdentity(entry.id) === name))
                    continue;
                packages.push({ id: 'npm:' + name, title: name, source: 'npm', version: string(manifest.version), installed: false, enabled: false, scope: input.scope === 'project' ? 'project' : 'user', actions: version ? ['install'] : [] });
            }
        }
        return { entries: packages, installed: version !== null, installable: version !== null, sources: ['npm', 'Git', 'Local directory'] };
    }
    async mutate(input, signal) {
        const project = input.scope === 'project' ? await directory(input.project ?? '') : null;
        if (input.id.startsWith('-') || /[\x00\r\n]/.test(input.id))
            throw new Error('Invalid package or marketplace identifier');
        switch (input.agent) {
            case 'dsh': return this.changeDsh(input);
            case 'claude': return this.changeClaude(input, project, signal);
            case 'codex': return this.changeCodex(input, project, signal);
            case 'opencode': return this.changeOpenCode(input, project, signal);
            case 'pi': return this.changePi(input, project, signal);
        }
    }
    async changeDsh(input) {
        if (input.scope === 'project')
            throw new Error('DSH plugin bundles are managed at profile scope');
        if (input.id === 'dsh-agent-market')
            throw new Error('Use DSH Plugins to manage Agent Market itself');
        const manager = this.ctx.get('pluginManager');
        if (!manager)
            throw new Error('DSH Plugin Manager is unavailable');
        if (input.action.endsWith('Source'))
            throw new Error('Use the DSH Plugins page to manage registries');
        if (input.action === 'update') {
            if (!input.version || !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(input.version))
                throw new Error('Enter the exact target version');
            const { result } = await manager.updateBundle(input.id, input.version);
            if (result.error)
                throw new Error(String(result.error.diagnostic ?? result.error.code));
            return 'DSH returned ' + result.application;
        }
        const result = input.action === 'install'
            ? await manager.installBundle((await manager.listBundles()).find(bundle => bundle.name === input.id)?.installTarget?.spec ?? input.id, { saveExact: true })
            : input.action === 'remove' ? await manager.removeBundle(input.id)
                : await manager.setBundleEnabled(input.id, input.action === 'enable');
        if (result.error)
            throw new Error(String(result.error.diagnostic ?? result.error.code));
        return 'DSH returned ' + result.application;
    }
    async changeClaude(input, project, signal) {
        if (input.action.endsWith('Source'))
            return this.sourceMutation('claude', input, project, signal);
        if (!safeName.test(input.id))
            throw new Error('Use the native Claude plugin identifier');
        if (input.action === 'update' && input.id.includes('@')) {
            await cli('claude', ['plugin', 'marketplace', 'update', input.id.split('@').at(-1)], { signal, timeout: 120_000 });
        }
        const actions = { install: 'install', remove: 'uninstall', enable: 'enable', disable: 'disable', update: 'update' };
        await cli('claude', ['plugin', actions[input.action], input.id, '--scope', input.scope], { cwd: project ?? undefined, signal, timeout: 120_000 });
        return 'Claude Code plugin updated';
    }
    async changeCodex(input, project, signal) {
        if (input.action.endsWith('Source'))
            return this.sourceMutation('codex', input, project, signal);
        if (!safeName.test(input.id))
            throw new Error('Use the native Codex plugin identifier');
        if (project || input.action === 'enable' || input.action === 'disable') {
            if (project && (input.action === 'install' || input.action === 'update'))
                throw new Error('Install the Codex plugin at user scope, then set its project activation');
            const root = project ?? this.roots.codex;
            const path = join(root, ...(project ? ['.codex'] : []), 'config.toml');
            const body = await readText(path);
            const current = record(record(tomlDocument(body ?? '').plugins)[input.id]);
            const next = input.action === 'remove' ? undefined : { ...current, enabled: input.action === 'enable' };
            await verifyWritePath(root, path);
            const edited = tomlEntry(body ?? '', 'plugins', input.id, next);
            if (edited !== (body ?? ''))
                await atomicText(path, edited, body);
            return 'Codex plugin configuration updated';
        }
        if (input.action === 'update') {
            const marketplace = input.id.split('@').at(-1);
            if (!marketplace || marketplace === input.id)
                throw new Error('Choose a Codex plugin with a marketplace');
            await cli('codex', ['plugin', 'marketplace', 'upgrade', marketplace], { signal, timeout: 120_000 });
            await cli('codex', ['plugin', 'add', input.id, '--json'], { signal, timeout: 120_000 });
        }
        else
            await cli('codex', ['plugin', input.action === 'install' ? 'add' : 'remove', input.id, '--json'], { signal, timeout: 120_000 });
        return 'Codex plugin updated';
    }
    async sourceMutation(agent, input, project, signal) {
        if (project)
            throw new Error('Manage marketplace catalogs at user scope');
        const action = input.action === 'addSource' ? 'add' : input.action === 'removeSource' ? 'remove' : agent === 'codex' ? 'upgrade' : 'update';
        await cli(agent, ['plugin', 'marketplace', action, input.id], { signal, timeout: 120_000 });
        return 'Native marketplace updated';
    }
    async changeOpenCode(input, project, signal) {
        if (input.action.endsWith('Source'))
            throw new Error('OpenCode package sources are configured per plugin');
        const path = await openCodeFile(this.roots, project);
        const revision = await readText(path);
        const data = jsonDocument(revision ?? '');
        const line = openCodeVersion(data, detectOpenVersion(await cliVersion('opencode', signal)));
        const key = line === 2 ? 'plugins' : 'plugin';
        const declared = rows(data[key]);
        const expression = (item) => Array.isArray(item) ? item[0] : record(item).package ?? item;
        const id = stripVersion(input.id);
        const index = declared.findIndex(item => expression(item) === input.id || expression(item) === id);
        if (input.action === 'install' || input.action === 'update') {
            const spec = input.version ? id + '@' + input.version : input.id;
            if (!/^(?:@[^/@\s]+\/)?[^/@\s]+(?:@[\w.+~^*-]+)?$/.test(spec) && !isAbsolute(spec) && !spec.startsWith('./'))
                throw new Error('Use an npm package or local path');
            if (line === 1 && !isAbsolute(spec) && !spec.startsWith('./')) {
                await cli('opencode', ['--pure', 'plugin', spec, ...(project ? [] : ['--global']), ...(input.action === 'update' ? ['--force'] : [])], { cwd: project ?? undefined, signal, timeout: 120_000 });
                return 'OpenCode package updated';
            }
            if (index < 0)
                declared.push(spec);
            else {
                const original = declared[index];
                declared[index] = Array.isArray(original) ? [spec, ...original.slice(1)] : typeof original === 'object' && original !== null ? { ...original, package: spec } : spec;
            }
        }
        else if (input.action === 'remove') {
            if (index < 0)
                throw new Error('Only configured plugin declarations can be removed');
            declared.splice(index, 1);
        }
        else {
            if (line !== 2 || index < 0)
                throw new Error('This OpenCode plugin has no supported enable switch');
            const control = '-' + id;
            const previous = declared.indexOf(control);
            if (previous >= 0)
                declared.splice(previous, 1);
            if (input.action === 'disable')
                declared.push(control);
        }
        await verifyWritePath(project ?? this.roots.opencode, path);
        await atomicText(path, jsonEdit(revision ?? '', [key], declared), revision);
        return 'OpenCode config updated. Reload the project in OpenCode.';
    }
    async changePi(input, project, signal) {
        if (input.action.endsWith('Source'))
            throw new Error('Pi packages directly accept npm, Git and local sources');
        // Pi reserves these operands for updating Pi itself.
        if (['pi', 'self'].includes(input.id))
            throw new Error('Use a configured Pi package source');
        const path = piSettings(this.roots, project);
        const before = await readText(path);
        const packages = rows(jsonDocument(before ?? '').packages);
        const index = packages.findIndex(item => piSource(item) === input.id);
        if (input.action === 'enable' || input.action === 'disable') {
            if (index < 0)
                throw new Error('Pi package is not declared in this scope');
            const item = packages[index];
            packages[index] = setPiEnabled(item, input.id, input.action === 'enable');
            await verifyWritePath(project ?? this.roots.pi, path);
            await atomicText(path, jsonEdit(before ?? '', ['packages'], packages), before);
        }
        else {
            if (input.action !== 'install' && index < 0)
                throw new Error('Pi package is not declared in this scope');
            const action = input.action === 'install' ? 'install' : input.action === 'update' ? 'update' : 'remove';
            await cli('pi', [
                action, input.id,
                ...(project && action !== 'update' ? ['--local'] : []),
                ...(project && input.approveProject ? ['--approve'] : []),
            ], { cwd: project ?? this.roots.home, signal, timeout: 120_000 });
        }
        return 'Pi package updated';
    }
}
function levels(scope, project) {
    return scope === 'project' ? [project] : scope === 'effective' && project ? [null, project] : [null];
}
function detectOpenVersion(version) {
    return version?.match(/\b(\d+)\./)?.[1] === '1' ? 1 : 2;
}
function stripVersion(value) {
    const index = value.lastIndexOf('@');
    return index > 0 ? value.slice(0, index) : value;
}
const piSettings = (roots, project) => join(project ? join(project, '.pi') : roots.pi, 'settings.json');
const piSource = (item) => string(item) ?? string(record(item).source);
const packageIdentity = (source) => stripVersion(source.replace(/^npm:/, ''));
const piFilters = ['extensions', 'skills', 'prompts', 'themes'];
function piDisabled(item) {
    const object = record(item);
    return piFilters.every(key => Array.isArray(object[key]) && object[key].length === 0);
}
function setPiEnabled(item, source, state) {
    const object = { ...record(item), source };
    if (state && !piDisabled(item))
        return item;
    if (!state && piDisabled(item))
        return item;
    const next = record(object);
    if (state) {
        const saved = record(next.agentMarketFilters);
        delete next.agentMarketFilters;
        for (const key of piFilters) {
            if (Object.hasOwn(saved, key))
                next[key] = saved[key];
            else
                delete next[key];
        }
        return Object.keys(next).length === 1 ? source : next;
    }
    next.agentMarketFilters = Object.fromEntries(piFilters.filter(key => Object.hasOwn(next, key)).map(key => [key, next[key]]));
    for (const key of piFilters)
        next[key] = [];
    return next;
}
//# sourceMappingURL=plugins.js.map