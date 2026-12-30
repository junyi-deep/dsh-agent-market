var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { dirname } from 'node:path';
import { directory, errorText, hash, inside, projectRoot, readText, record, verifyWritePath } from './files.js';
import { nativeEntries, nativeValue, readMcpDocument, resolveMcpCwd, validProjectDsh } from './mcp.js';
import { dshProjectFile } from './roots.js';
function managerEntry(ctx) {
    return ctx.get('configEditor')?.entries().find(entry => entry.options.name === '@deepseek-ai/dsh-mcp-manager');
}
export function readDshUser(ctx) {
    const editor = ctx.get('configEditor');
    const entry = managerEntry(ctx);
    if (!editor || !entry)
        return;
    const entries = record(record(entry.options.config).servers);
    return {
        agent: 'dsh', scope: 'user', path: editor.documentPath, root: dirname(editor.documentPath), entries,
        revision: JSON.stringify(entries), writable: true, version: 1, keys: ['servers'],
        update: (name, value) => {
            const next = { ...entries };
            if (value === undefined)
                delete next[name];
            else
                next[name] = value;
            return JSON.stringify(next);
        },
    };
}
export function readDshLegacy(ctx) {
    const editor = ctx.get('configEditor');
    if (!editor)
        return [];
    return editor.entries().flatMap(entry => {
        const raw = record(entry.options.config);
        if (entry.options.name !== '@deepseek-ai/dsh-mcp-client' || typeof raw.serverName !== 'string')
            return [];
        return [{
                agent: 'dsh', scope: 'user', path: editor.documentPath, root: dirname(editor.documentPath),
                revision: null, entries: { [raw.serverName]: raw }, writable: false, version: 1, keys: ['servers'],
                update() { throw new Error('Manage this legacy MCP row in the DSH profile'); },
            }];
    });
}
export function dshServerNames(ctx) {
    return new Set([
        ...(ctx.get('mcpManager')?.list().map(item => item.name) ?? []),
        ...Object.keys(readDshUser(ctx)?.entries ?? {}),
        ...readDshLegacy(ctx).flatMap(item => Object.keys(item.entries)),
    ]);
}
export async function writeDshUser(ctx, document, after) {
    const editor = ctx.get('configEditor');
    const entry = managerEntry(ctx);
    if (!editor || !entry)
        throw new Error('DSH MCP ConfigEditor is unavailable for this profile');
    await editor.edit(entry, current => {
        if (!isDeepStrictEqual(record(current.servers), document.entries))
            throw new Error('DSH profile MCP changed since preview');
        return { ...current, servers: JSON.parse(after) };
    });
}
export class ProjectMcp {
    ctx;
    roots;
    store;
    active = new Map();
    queues = new Map();
    live = new Set();
    switching = new Set();
    closed = false;
    clientModule;
    client() {
        const anchor = this.ctx.get('profileContext')?.installAnchor;
        if (!anchor)
            throw new Error('Project MCP requires a DSH profile runtime');
        // Scope identity lives in the running DSH installation, including its MCP client.
        this.clientModule ??= import(__rewriteRelativeImportExtension(pathToFileURL(createRequire(anchor).resolve('@deepseek-ai/dsh-mcp-client')).href));
        return this.clientModule;
    }
    constructor(ctx, roots, store) {
        this.ctx = ctx;
        this.roots = roots;
        this.store = store;
        ctx.on('agent/created', async ({ agent }) => {
            this.live.add(agent);
            await this.refresh(agent);
            return undefined;
        });
        ctx.on('agent/disposed', ({ agent }) => {
            this.live.delete(agent);
            void this.refresh(agent);
        });
        ctx.on('working-directory/access', async ({ agent, path, host }, next) => {
            if (!this.live.has(agent) || (path === null && host === undefined))
                return next();
            // setHost can change the execution target without changing the local path.
            this.switching.add(agent);
            try {
                await this.enqueue(agent, () => this.unmount(agent));
                return await next();
            }
            finally {
                this.switching.delete(agent);
                await this.refresh(agent);
            }
        });
        ctx.on('agent/request', async ({ agent }, next) => {
            if (this.live.has(agent))
                await this.refresh(agent);
            return next();
        });
        ctx.effect(() => async () => {
            this.closed = true;
            this.live.clear();
            await Promise.all([...this.active.keys(), ...this.queues.keys()].map(agent => this.refresh(agent)));
        });
    }
    async authorize(project, state) {
        if (!state)
            await this.store.table('trusted').delete(project);
        else {
            await verifyWritePath(project, dshProjectFile(project));
            const body = await readText(dshProjectFile(project));
            if (body === null)
                throw new Error('Publish a DSH project MCP first');
            const doc = await readMcpDocument(this.roots, 'dsh', project, 1);
            for (const entry of nativeEntries(doc)) {
                if (!entry.spec)
                    throw new Error('Unsupported server: ' + entry.name);
                validProjectDsh(entry.spec);
            }
            await this.store.table('trusted').put(project, { digest: hash(body) });
        }
        await this.refreshAll();
    }
    isTrusted(project, body) {
        return body !== null && this.store.table('trusted').get(project)?.digest === hash(body);
    }
    refreshAll() {
        return Promise.all([...this.live].map(agent => this.refresh(agent)));
    }
    enqueue(agent, action) {
        const run = (this.queues.get(agent) ?? Promise.resolve()).then(action);
        const clean = run.catch(error => {
            this.ctx.logger.warn('Agent Market project MCP: %s', errorText(error).replace(/https?:\/\/\S+/g, '[URL]'));
        });
        this.queues.set(agent, clean);
        void clean.then(() => { if (this.queues.get(agent) === clean)
            this.queues.delete(agent); });
        return clean;
    }
    refresh(agent) {
        return this.enqueue(agent, async () => {
            let next;
            try {
                next = this.closed || !this.live.has(agent) || this.switching.has(agent) ? undefined : await this.resolve(agent);
            }
            catch (error) {
                await this.unmount(agent);
                throw error;
            }
            if (!next || this.active.get(agent)?.digest !== next.digest) {
                await this.unmount(agent);
                if (next && this.live.has(agent) && !this.closed)
                    await this.mount(agent, next);
            }
        });
    }
    async resolve(agent) {
        const initial = agent.session.header.cwd;
        const working = this.ctx.get('workingDirectory');
        if (!working || working.host(agent.session))
            return;
        const cwd = working.get(agent.session);
        if (!initial || !cwd)
            return;
        const [canonical, current, initialRepo, currentRepo] = await Promise.all([directory(initial), directory(cwd), projectRoot(initial), projectRoot(cwd)]);
        const project = [...this.store.table('trusted').entries()]
            .map(([path]) => path)
            .filter(path => inside(path, canonical))
            .sort((left, right) => right.length - left.length)[0];
        if (!project || !inside(project, current) || initialRepo !== currentRepo)
            return;
        await verifyWritePath(project, dshProjectFile(project));
        const doc = await readMcpDocument(this.roots, 'dsh', project, 1);
        if (!this.isTrusted(project, doc.revision))
            return;
        const global = dshServerNames(this.ctx);
        const entries = nativeEntries(doc).filter(entry => entry.enabled && !global.has(entry.name));
        return { project, entries, digest: hash((doc.revision ?? '') + '\0' + project + '\0' + [...global].sort().join(',')) };
    }
    async mount(agent, next) {
        const fibers = [];
        this.active.set(agent, { fibers, digest: next.digest });
        try {
            if (!next.entries.length)
                return;
            const McpClient = await this.client();
            for (const item of next.entries) {
                if (!item.spec)
                    continue;
                validProjectDsh(item.spec);
                const converted = nativeValue({ agent: 'dsh', scope: 'user', version: 1 }, item.spec, true, {});
                if (item.spec.transport === 'stdio')
                    converted.cwd = resolveMcpCwd(item.spec.cwd, next.project);
                const fiber = agent.ctx.plugin(McpClient, McpClient.Config({
                    serverName: item.name, expandTemplates: true, failOnStartupError: false,
                    ...(item.spec.transport === 'stdio' ? { transport: 'stdio', command: item.spec.command, args: item.spec.args, cwd: String(converted.cwd), env: record(converted.env) }
                        : { transport: 'streamable-http', url: item.spec.url, headers: record(converted.headers) }),
                }));
                fibers.push(fiber);
                await fiber;
            }
        }
        catch (error) {
            await this.unmount(agent);
            throw error;
        }
    }
    async unmount(agent) {
        const active = this.active.get(agent);
        if (!active)
            return;
        this.active.delete(agent);
        await Promise.allSettled(active.fibers.map(fiber => fiber.dispose()));
    }
}
//# sourceMappingURL=dsh.js.map