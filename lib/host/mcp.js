import { join, dirname, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { mcp, name as mcpName } from '../shared/contracts.js';
import { jsonDocument, jsonEdit, tomlDocument, tomlEntry } from './config-files.js';
import { readText, record, string } from './files.js';
import { dshProjectFile, openCodeFile } from './roots.js';
const dollars = '$' + '{';
const reference = /\$\{(?:credential:)?([A-Za-z_][A-Za-z0-9_]*)\}|\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g;
function refFor(agent, key) {
    if (agent === 'opencode')
        return '{env:' + key + '}';
    return dollars + (agent === 'dsh' ? 'credential:' : '') + key + '}';
}
export function convertRefs(value, agent) {
    return value.replace(reference, (_, a, b) => refFor(agent, a ?? b));
}
export function resolveRefs(value) {
    return value.replace(reference, (_, a, b) => {
        const key = a ?? b;
        const resolved = process.env[key];
        if (resolved === undefined)
            throw new Error('Missing environment reference ' + key);
        return resolved;
    });
}
function stringFields(value) {
    return Object.fromEntries(Object.entries(record(value)).filter((item) => typeof item[1] === 'string'));
}
function argsFrom(value) {
    return Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : undefined;
}
const normalized = (entries) => Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, v.replace(reference, (_, a, b) => dollars + (a ?? b) + '}')]));
export function nativeSpec(input) {
    const data = record(input);
    if (['sse', 'ws', 'sdk'].includes(String(data.type ?? data.transport)))
        return;
    const url = string(data.url);
    const command = Array.isArray(data.command) ? string(data.command[0]) : string(data.command);
    const stdio = command ? {
        transport: 'stdio', command,
        args: argsFrom(Array.isArray(data.command) ? data.command.slice(1) : data.args),
        env: normalized(stringFields(data.env ?? data.environment)),
        cwd: string(data.cwd) || undefined,
    } : undefined;
    const http = url ? {
        transport: 'http', url, headers: normalized(stringFields(data.headers ?? data.http_headers)),
        bearerEnv: string(data.bearer_token_env_var ?? data.bearerEnv),
    } : undefined;
    const parsed = mcp.safeParse(http ?? stdio);
    return parsed.success ? parsed.data : undefined;
}
export function enabled(agent, input, version) {
    const data = record(input);
    return agent === 'opencode' && version === 2 ? data.disabled !== true : data.enabled !== false;
}
export function nativeEntries(doc) {
    return Object.entries(doc.entries).map(([id, raw]) => ({
        document: doc, name: id, raw: record(raw), enabled: enabled(doc.agent, raw, doc.version), spec: nativeSpec(raw),
    }));
}
export function openCodeVersion(data, fallback) {
    if (Object.hasOwn(record(data.mcp), 'servers') || Array.isArray(data.plugins))
        return 2;
    if (Object.keys(record(data.mcp)).some(key => record(record(data.mcp)[key]).type !== undefined) || Array.isArray(data.plugin))
        return 1;
    return fallback;
}
export async function readMcpDocument(roots, agent, project, fallback, options = {}) {
    if (agent === 'dsh' && !project)
        throw new Error('DSH user MCP is managed by ConfigEditor');
    const scope = project ? 'project' : 'user';
    const path = options.path ?? await configPath(roots, agent, project);
    const root = options.privateClaude || options.readOnly ? dirname(path) : project ?? (agent === 'claude' ? dirname(roots.claudeJson) : roots[agent]);
    const revision = await readText(path);
    const body = revision ?? '';
    const data = agent === 'codex' ? tomlDocument(body) : jsonDocument(body);
    const version = agent === 'opencode' ? openCodeVersion(data, fallback) : 1;
    const keys = agent === 'codex' ? ['mcp_servers'] : agent === 'opencode' ? (version === 2 ? ['mcp', 'servers'] : ['mcp']) : ['mcpServers'];
    if (options.privateClaude && project)
        keys.unshift('projects', project);
    const entries = keys.reduce((value, key) => record(value[key]), data);
    return {
        agent, scope, path, root, revision, entries, version, keys, writable: !options.readOnly,
        update: (name, value) => agent === 'codex' ? tomlEntry(body, keys[0], name, value) : jsonEdit(body, [...keys, name], value),
    };
}
async function configPath(roots, agent, project) {
    switch (agent) {
        case 'dsh': return dshProjectFile(project);
        case 'claude': return project ? join(project, '.mcp.json') : roots.claudeJson;
        case 'codex': return join(project ? join(project, '.codex') : roots.codex, 'config.toml');
        case 'opencode': return openCodeFile(roots, project);
        case 'pi': return join(project ? join(project, '.pi') : roots.pi, 'mcp.json');
    }
}
export const inactiveWithoutRemoval = (agent) => agent !== 'claude';
export function nativeValue(doc, spec, active, existing) {
    const ag = doc.agent;
    const preserve = { ...record(existing) };
    for (const key of ['type', 'transport', 'command', 'args', 'env', 'environment', 'cwd', 'url', 'headers', 'http_headers', 'bearer_token_env_var', 'bearerEnv', 'enabled', 'disabled']) {
        delete preserve[key];
    }
    const mapped = (source) => Object.fromEntries(Object.entries(source ?? {}).map(([key, value]) => [key, convertRefs(value, ag)]));
    if (!active && ag === 'claude')
        throw new Error('Disable this server in Claude Code, or remove its declaration');
    const state = ag === 'claude' || active ? {} : ag === 'opencode' && doc.version === 2 ? { disabled: true } : { enabled: false };
    const binding = ag === 'dsh' && doc.scope === 'user';
    if (spec.transport === 'stdio') {
        const args = spec.args ?? [];
        let env = mapped(spec.env);
        if (ag === 'codex') {
            const toInherit = new Set(argsFrom(preserve.env_vars) ?? []);
            for (const [key, value] of Object.entries(env)) {
                if (value === refFor('codex', key)) {
                    toInherit.add(key);
                    delete env[key];
                }
                else if (value.includes(dollars))
                    throw new Error('Codex can inherit same-name environment variables. Adjust ' + key + ' in the Codex target.');
            }
            if (toInherit.size)
                preserve.env_vars = [...toInherit];
        }
        const cwd = spec.cwd ? { cwd: spec.cwd } : {};
        if (ag === 'opencode')
            return { ...preserve, type: 'local', command: [spec.command, ...args], ...cwd, ...(Object.keys(env).length ? { environment: env } : {}), ...state };
        return {
            ...preserve, ...(binding ? { transport: 'stdio' } : {}),
            command: spec.command, ...(args.length ? { args } : {}), ...cwd,
            ...(Object.keys(env).length ? { env } : {}), ...state,
        };
    }
    const headers = mapped(spec.headers);
    if (spec.bearerEnv && ag !== 'codex')
        headers.Authorization = 'Bearer ' + refFor(ag, spec.bearerEnv);
    let auth = Object.keys(headers).length ? { headers } : {};
    if (ag === 'codex') {
        const refs = { ...stringFields(preserve.env_http_headers) };
        let bearer = spec.bearerEnv;
        for (const [key, value] of Object.entries(headers)) {
            const match = /^\$\{([A-Za-z_]\w*)\}$/.exec(value);
            const bearerMatch = /^Bearer \$\{([A-Za-z_]\w*)\}$/i.exec(value);
            if (match?.[1]) {
                refs[key] = match[1];
                delete headers[key];
            }
            else if (key.toLowerCase() === 'authorization' && bearerMatch?.[1]) {
                bearer = bearerMatch[1];
                delete headers[key];
            }
            else if (value.includes(dollars))
                throw new Error('Codex requires a direct environment reference for an HTTP header');
        }
        delete preserve.env_http_headers;
        auth = { ...(Object.keys(headers).length ? { http_headers: headers } : {}), ...(Object.keys(refs).length ? { env_http_headers: refs } : {}), ...(bearer ? { bearer_token_env_var: bearer } : {}) };
    }
    const type = binding ? { transport: 'streamable-http' } : ag === 'opencode' ? { type: 'remote' } : ag === 'claude' ? { type: 'http' } : {};
    return { ...preserve, ...type, url: spec.url, ...auth, ...state };
}
export function validProjectDsh(spec) {
    const values = Object.values(spec.transport === 'stdio' ? spec.env ?? {} : spec.headers ?? {});
    if (values.some(value => !/^(?:Bearer )?\$\{(?:credential:)?[A-Za-z_][A-Za-z0-9_]*\}$/.test(value))) {
        throw new Error('DSH project MCP environment and headers require environment references such as ' + dollars + 'TOKEN}');
    }
    if (spec.transport === 'http') {
        const url = new URL(spec.url);
        if (url.username || url.password || url.search || url.hash)
            throw new Error('Keep credentials out of project MCP URLs');
    }
}
export function importMcpText(body) {
    const source = body.trim();
    const json = source.startsWith('{') || source.startsWith('//') || source.startsWith('/*');
    const data = json ? jsonDocument(source) : tomlDocument(source);
    const open = record(data.mcp);
    const candidates = record(data.mcpServers ?? data.mcp_servers ?? open.servers ?? data.mcp ?? data);
    const converted = Object.entries(candidates).map(([name, data]) => ({ name: mcpName.parse(name), spec: nativeSpec(data) }));
    if (!converted.length)
        throw new Error('No MCP servers found');
    const unsupported = converted.filter(item => item.spec === undefined).map(item => item.name);
    if (unsupported.length)
        throw new Error('Unsupported MCP entries: ' + unsupported.join(', '));
    return converted;
}
const secretKey = /secret|token|password|credential|authorization|api.?key/i;
function safeUrl(value) {
    try {
        const url = new URL(value);
        return url.origin + url.pathname + (url.search ? '?[redacted]' : '');
    }
    catch {
        return '[invalid URL]';
    }
}
export function mcpDisplay(value, key = '') {
    if (typeof value === 'string') {
        if (key === 'url')
            return safeUrl(value);
        if (secretKey.test(key) && !/^\$\{(?:credential:)?[\w]+\}$/.test(value))
            return '[redacted]';
        return value.replace(/(bearer\s+)[^\s]+/gi, '$1[redacted]');
    }
    if (Array.isArray(value)) {
        let nextSecret = false;
        return value.map(item => {
            const previous = nextSecret;
            nextSecret = typeof item === 'string' && item.startsWith('-') && secretKey.test(item) && !item.includes('=');
            return previous ? '[redacted]' : typeof item === 'string' && item.startsWith('-') && secretKey.test(item) && item.includes('=')
                ? item.split('=')[0] + '=[redacted]' : mcpDisplay(item, key);
        });
    }
    if (value !== null && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([field, entry]) => {
            if (['headers', 'http_headers', 'env', 'environment'].includes(field)) {
                return [field, Object.fromEntries(Object.entries(record(entry)).map(([k, v]) => [k, typeof v === 'string' && /^\$\{(?:credential:)?\w+\}$/.test(v) ? v : '[redacted]']))];
            }
            return [field, mcpDisplay(entry, field)];
        }));
    }
    return value;
}
export const renderMcp = (entry) => entry === undefined ? '' : JSON.stringify(mcpDisplay(entry), null, 2);
function portable(spec) {
    if (!spec)
        return;
    return spec.transport === 'stdio' ? { ...spec, args: spec.args ?? [], env: spec.env ?? {}, cwd: spec.cwd || undefined }
        : { ...spec, headers: spec.headers ?? {} };
}
export const sameMcp = (a, b) => isDeepStrictEqual(portable(a), portable(b));
export const resolveMcpCwd = (value, base) => value ? resolve(base, resolveRefs(value)) : base;
//# sourceMappingURL=mcp.js.map