import { unlink } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { basename, join } from 'node:path';
import { parse } from 'yaml';
import { jsonDocument, jsonEdit, tomlDocument } from './config-files.js';
import { atomicText, directory, hash, readText, record, string, verifyWritePath } from './files.js';
import { discoverNative } from './native-discovery.js';
async function policy(roots, query) {
    const { agent, kind, project, scope } = query;
    if ((scope === 'project') !== (project !== null))
        throw new Error('Invalid project scope');
    const root = project === null ? roots[agent] : await directory(project);
    const base = project === null ? root : join(root, '.' + agent);
    const result = { entries: [], errors: [], hookFiles: [] };
    if (agent !== 'dsh') {
        if (kind === 'hooks') {
            const files = agent === 'claude' ? ['settings.json', ...(project ? ['settings.local.json'] : [])]
                : agent === 'codex' ? ['hooks.json'] : [];
            result.hookFiles = files.map(file => ({ file, path: join(base, file) }));
        }
        else if (kind === 'commands' ? agent !== 'codex' || !project : agent !== 'pi') {
            result.folder = kind === 'commands' && (agent === 'codex' || agent === 'pi') ? 'prompts' : kind;
            result.suffix = kind === 'agents' && agent === 'codex' ? '.toml' : '.md';
        }
    }
    function allowed(file) {
        if (result.hookFiles.some(item => item.file === file))
            return true;
        const [folder, ...parts] = file.split('/');
        if (file.length > 1024 || !result.suffix || folder !== result.folder || !file.endsWith(result.suffix))
            return false;
        if (parts.length > 1 && agent !== 'claude' && agent !== 'opencode')
            return false;
        return parts.length > 0 && parts.length <= 8 && parts.every(part => /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u.test(part) && !part.endsWith('.') &&
            !/^(?:com[1-9]|lpt[1-9]|con|prn|aux|nul)(?:\.|$)/i.test(part));
    }
    return { root, base, result, allowed };
}
function markdown(body) {
    if (!/^---\r?\n/.test(body))
        return { meta: {}, content: body };
    const match = /^---\r?\n([\s\S]*?)^---[ \t]*\r?$/m.exec(body);
    if (!match)
        throw new Error('Unclosed YAML front matter');
    const meta = parse(match[1], { maxAliasCount: 0 });
    if (meta !== null && meta !== record(meta))
        throw new Error('Expected YAML object');
    return { meta: record(meta), content: body.slice(match[0].length) };
}
function definition(query, file, body, validate = false) {
    const { agent, kind } = query;
    const toml = file.endsWith('.toml');
    const { meta, content } = toml ? { meta: tomlDocument(body), content: body } : markdown(body);
    const stem = file.split('/').slice(1).join('/').replace(/\.(md|toml)$/, '');
    const name = agent === 'opencode' ? stem : basename(stem);
    const description = string(meta.description)?.trim();
    if (validate) {
        if (!content.trim())
            throw new Error('Definition body is required');
        if (kind === 'agents' && agent !== 'opencode' && (!description || !string(meta.name)?.trim())) {
            throw new Error('Agent name and description are required');
        }
        if (toml && !string(meta.developer_instructions)?.trim())
            throw new Error('Missing developer_instructions');
    }
    const title = kind === 'commands' ? (agent === 'codex' ? '/prompts:' : '/') + name
        : agent === 'opencode' ? name : string(meta.name) || name;
    return { name: title, detail: description ?? '', meta };
}
function parseHooks(body) {
    const hooks = JSON.parse(body);
    if (hooks !== record(hooks))
        throw new Error('Expected a JSON object of hook events');
    for (const [event, groups] of Object.entries(record(hooks))) {
        if (!event.trim() || !Array.isArray(groups))
            throw new Error('Expected an array for each hook event');
        for (const group of groups) {
            const { matcher, hooks: handlers } = record(group);
            if ((matcher !== undefined && typeof matcher !== 'string') || !Array.isArray(handlers) || !handlers.length) {
                throw new Error('Expected a hook group with a hooks array');
            }
            for (const handler of handlers) {
                const { type, command, server, tool } = record(handler);
                if (type === 'mcp_tool' && (!string(server)?.trim() || !string(tool)?.trim()))
                    throw new Error('Missing MCP server or tool');
                if (!string(type)?.trim() || (type === 'command' && !string(command)?.trim())) {
                    throw new Error('Invalid hook type or missing command');
                }
            }
        }
    }
    return hooks;
}
export class NativeResources {
    ctx;
    roots;
    constructor(ctx, roots) {
        this.ctx = ctx;
        this.roots = roots;
    }
    async list(query, signal) {
        const { root, base, result, allowed } = await policy(this.roots, query);
        await discoverNative(this.ctx, this.roots, query, root, base, result, (file, body) => {
            const { name, detail, meta } = definition(query, file, body);
            const source = join(base, file);
            const entry = { name, detail, source, format: file.endsWith('.toml') ? 'toml' : 'markdown' };
            if (allowed(file))
                entry.file = file;
            return { entry, meta };
        }, signal);
        return result;
    }
    async load(input) {
        const { root, base, allowed } = await policy(this.roots, input);
        if (!allowed(input.file))
            throw new Error('Not an editable native definition');
        const path = join(base, input.file);
        await verifyWritePath(root, path);
        const raw = await readText(path);
        const section = input.kind === 'hooks';
        const hooks = section ? jsonDocument(raw ?? '').hooks : undefined;
        if (hooks !== undefined && hooks !== record(hooks))
            throw new Error('Invalid hooks section. Check the original configuration.');
        const body = section ? JSON.stringify(hooks ?? {}, null, 2) : raw ?? '';
        if (body.length > 512_000)
            throw new Error('Definition too large to edit');
        const document = { path, revision: raw === null ? null : hash(raw), body };
        return { root, raw, section, document };
    }
    async read(input) {
        return (await this.load(input)).document;
    }
    async write(input) {
        const { root, raw, section, document } = await this.load(input);
        const { path, revision } = document;
        if (revision !== input.revision)
            throw new Error('File changed. Reopen the definition before saving.');
        const { body } = input;
        if (body === null && raw === null)
            throw new Error('No existing definition');
        await verifyWritePath(root, path);
        if (section) {
            const value = body === null ? undefined : parseHooks(body);
            const expected = jsonDocument(raw ?? '');
            if (body === null)
                delete expected.hooks;
            else
                expected.hooks = value;
            const next = jsonEdit(raw ?? '', ['hooks'], value);
            if (!isDeepStrictEqual(jsonDocument(next), expected))
                throw new Error('Cannot safely update hooks in this file');
            await atomicText(path, next, raw);
        }
        else if (body === null) {
            if (await readText(path) !== raw)
                throw new Error('File changed before removal');
            await unlink(path);
        }
        else {
            definition(input, input.file, body, true);
            await atomicText(path, body, raw);
        }
    }
}
//# sourceMappingURL=native-resources.js.map