import { dirname, isAbsolute, join } from 'node:path';
import { jsonDocument, tomlDocument } from './config-files.js';
import { entries, inside, readText, record, string, verifyWritePath } from './files.js';
// Optional DSH services vary by host bundle. Only inspect their public descriptors.
async function dsh(ctx, { kind, project }, root, result) {
    if (kind === 'agents') {
        const presets = ctx.get('agentPresets');
        for (const preset of await presets?.list() ?? []) {
            result.entries.push({ name: preset.name || preset.id, detail: preset.broken || preset.description || '', source: preset.id, format: 'preset' });
        }
    }
    else if (kind === 'commands') {
        const commands = ctx.get('commands');
        const seen = new Set();
        const working = ctx.get('workingDirectory');
        for (const agent of ctx.get('agents')?.list() ?? []) {
            if (project && working?.host(agent.session))
                continue;
            const cwd = working?.get(agent.session) ?? agent.session.header.cwd;
            if (project && (!cwd || !isAbsolute(cwd) || !inside(root, cwd)))
                continue;
            for (const item of commands?.list(agent) ?? []) {
                const key = JSON.stringify([item.name, item.definitionId]);
                if (seen.has(key))
                    continue;
                seen.add(key);
                result.entries.push({ name: '/' + item.name.replace(/^\//, ''), source: item.definitionId || 'DSH', detail: item.description, format: 'runtime' });
            }
        }
    }
    else {
        for (const { options } of ctx.get('configEditor')?.entries() ?? []) {
            if (options.name !== '@deepseek-ai/dsh-hooks-claude-code' && options.name !== '@deepseek-ai/dsh-hooks-codex')
                continue;
            result.entries.push({ name: options.name, source: string(record(options.config).configPath) || 'DSH', detail: '', format: 'bridge' });
        }
    }
}
export async function discoverNative(ctx, roots, query, root, base, result, describe, signal) {
    const { agent, kind, project } = query;
    signal?.throwIfAborted();
    if (agent === 'dsh')
        return dsh(ctx, query, root, result);
    const add = (format, name, source, detail = '') => result.entries.push({ format, name, source, detail });
    let budget = 1500;
    async function attempt(path, action, anchor = root) {
        signal?.throwIfAborted();
        if (--budget < 0) {
            if (budget === -1)
                result.errors.push('Scan limit reached');
            return;
        }
        try {
            await verifyWritePath(anchor, path);
            await action();
        }
        catch {
            signal?.throwIfAborted();
            // Do not surface parser excerpts (settings and hook commands can contain secrets).
            result.errors.push('Cannot inspect: ' + path);
        }
    }
    async function read(path, visit, anchor = root) {
        await attempt(path, async () => {
            const body = await readText(path);
            if (body !== null)
                visit(body);
        }, anchor);
    }
    async function walk(folder, depth, accept, visit) {
        await attempt(join(base, folder), async () => {
            for (const item of await entries(join(base, folder))) {
                if (budget < 0)
                    break;
                if (item.name.startsWith('.') || item.name === 'node_modules' || item.isSymbolicLink())
                    continue;
                const file = folder + '/' + item.name;
                if (item.isDirectory() && depth > 1)
                    await walk(file, depth - 1, accept, visit);
                if (item.isFile() && accept(file))
                    await read(join(base, file), body => visit(file, body));
            }
        });
    }
    if (result.folder) {
        const nested = agent === 'claude' || agent === 'opencode';
        const folders = [result.folder];
        if (agent === 'opencode')
            folders.push(kind.slice(0, -1));
        for (const folder of folders) {
            await walk(folder, nested ? 8 : 1, file => file.endsWith(result.suffix), (file, body) => {
                result.entries.push(describe(file, body).entry);
            });
        }
    }
    for (const { file, path } of result.hookFiles) {
        await read(path, body => {
            const { hooks } = jsonDocument(body);
            if (hooks === undefined)
                return;
            if (hooks !== record(hooks))
                throw new Error('Invalid hooks section');
            result.entries.push({ file, name: file, source: path, format: 'json', detail: Object.keys(record(hooks)).join(', ') });
        });
    }
    if (agent === 'claude' && kind !== 'agents') {
        const inspect = (file, body) => {
            const { meta, entry } = describe(file, body);
            const name = string(meta.name) || file.split('/').at(-2);
            if (kind === 'commands' && meta['user-invocable'] !== false)
                add('skill', '/' + name, entry.source, entry.detail);
            if (kind === 'hooks' && meta.hooks)
                add('reference', name, entry.source, Object.keys(record(meta.hooks)).join(', '));
        };
        await walk('skills', 2, file => /^skills\/[^/]+\/SKILL\.md$/.test(file), inspect);
        if (kind === 'hooks')
            await walk('agents', 8, file => file.endsWith('.md'), inspect);
    }
    if (agent === 'codex' && kind !== 'commands') {
        const path = join(base, 'config.toml');
        await read(path, body => {
            for (const [key, value] of Object.entries(record(tomlDocument(body)[kind]))) {
                if (kind === 'hooks' && key !== 'state' && Array.isArray(value))
                    add('reference', key, path, '[hooks]');
                if (kind === 'agents' && string(record(value).config_file))
                    add('reference', key, path, String(record(value).config_file));
            }
        });
    }
    function references(config, path, keys) {
        for (const key of keys) {
            const items = config[key];
            if (!Array.isArray(items))
                continue;
            for (const item of items) {
                const id = string(Array.isArray(item) ? item[0] : item) ?? string(record(item).source);
                if (id)
                    add('reference', id.replace(/\/\/[^/]*@/, '//').split(/[?#]/)[0], path, key);
            }
        }
    }
    if (agent === 'opencode') {
        const paths = new Set([root, base].flatMap(dir => ['opencode.jsonc', 'opencode.json'].map(file => join(dir, file))));
        if (!project && roots.openConfig)
            paths.add(roots.openConfig);
        for (const path of paths) {
            await read(path, body => {
                const config = jsonDocument(body);
                if (kind === 'hooks')
                    return references(config, path, ['plugin', 'plugins']);
                for (const key of [kind.slice(0, -1), kind]) {
                    for (const [name, value] of Object.entries(record(config[key]))) {
                        const item = record(value);
                        add('reference', (kind === 'commands' ? '/' : '') + name, path, [key, item.disable === true ? 'disabled' : string(item.mode), string(item.description)].filter(Boolean).join(' · '));
                    }
                }
            }, inside(root, path) ? root : dirname(path));
        }
        if (kind === 'hooks') {
            for (const dir of ['plugins', 'plugin']) {
                await walk(dir, 2, file => /^[^/]+\/(?:[^/]+\.[jt]s|[^/]+\/(?:index\.[jt]s|package\.json))$/.test(file), (file, body) => {
                    const names = new Set([...body.matchAll(/["']([a-z]+(?:\.[a-z]+)+)["']\s*:/gi)].map(match => match[1]));
                    add('extension', file.slice(dir.length + 1), join(base, file), [...names].slice(0, 20).join(', '));
                });
            }
        }
    }
    if (agent === 'pi') {
        if (kind === 'agents') {
            await walk('agents', 1, file => file.endsWith('.md'), (file, body) => {
                const { entry } = describe(file, body);
                add('extension', entry.name, entry.source, entry.detail);
            });
            return;
        }
        const settings = join(base, 'settings.json');
        await read(settings, body => references(jsonDocument(body), settings, kind === 'commands' ? ['prompts', 'extensions', 'packages'] : ['extensions', 'packages']));
        await walk('extensions', 2, file => /^extensions\/(?:[^/]+\.[jt]s|[^/]+\/(?:index\.[jt]s|package\.json))$/.test(file), (file, body) => {
            const source = join(base, file);
            if (file.endsWith('package.json'))
                return references(record(jsonDocument(body).pi), source, ['extensions']);
            // Static hints only. Never import an extension or evaluate computed names.
            const pattern = kind === 'commands' ? /\bpi\.registerCommand\(\s*["']([^"'\r\n]+)["']/g : /\bpi\.on\(\s*["']([^"'\r\n]+)["']/g;
            const names = new Set([...body.matchAll(pattern)].map(match => match[1]));
            for (const name of names)
                add('extension', (kind === 'commands' ? '/' : '') + name, source);
            if (!names.size)
                add('extension', file.slice(11), source);
        });
    }
}
//# sourceMappingURL=native-discovery.js.map