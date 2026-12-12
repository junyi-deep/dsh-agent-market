const getQuery = (ctx) => ctx.get('sessionQuery');
import { stat, mkdir, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { agents } from '../shared/contracts.js';
import { jsonDocument } from './config-files.js';
import { directory, entries, errorText, hash, inside, readText, record, string } from './files.js';
import { listOpenCode, readOpenCode } from './session-opencode.js';
import { blocks, cappedMessages, claudeMessages, codexMessages, jsonLines, piMessages, renderMarkdown } from './transcript.js';
import { openMacTerminal } from './terminal.js';
const numericTime = (value) => typeof value === 'number' ? value : Date.parse(String(value)) || 0;
const brief = (value, max = 160) => (value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
export class Sessions {
    ctx;
    roots;
    store;
    indexPath;
    cached = new Map();
    known = new Map();
    indexRun = Promise.resolve();
    opened;
    exportCache;
    constructor(ctx, roots, store, indexPath) {
        this.ctx = ctx;
        this.roots = roots;
        this.store = store;
        this.indexPath = indexPath;
    }
    get indexing() { return this.store.table('settings').get('bodySearch')?.enabled === true; }
    async setIndex(enabled) {
        await this.store.table('settings').put('bodySearch', { enabled });
        if (!enabled) {
            await this.indexRun;
            this.close();
            for (const suffix of ['', '-wal', '-shm', '-journal'])
                await rm(this.indexPath + suffix, { force: true });
        }
    }
    close() { this.opened?.close(); this.opened = undefined; }
    async list(input, signal) {
        const project = input.project ? await directory(input.project) : null;
        const errors = [];
        const included = input.agent ? [input.agent] : agents;
        const scanned = await Promise.all(included.map(async (ag) => {
            try {
                return await this.sourceItems(ag, project, input.refresh, signal);
            }
            catch (error) {
                signal?.throwIfAborted();
                errors.push({ agent: ag, message: errorText(error) });
                return [];
            }
        }));
        let items = scanned.flat().filter(({ view }) => (!project || (view.cwd !== null && isAbsolute(view.cwd) && inside(project, view.cwd)))
            && (input.archive === 'all' || view.archived === (input.archive === 'archived')));
        const query = input.query.trim().toLocaleLowerCase();
        const snippets = this.indexing && query ? await this.searchBody(items, query, signal) : new Map();
        if (query) {
            items = items.filter(({ view }) => [view.id, view.title, view.summary, view.cwd ?? ''].some(text => text.toLocaleLowerCase().includes(query)) || snippets.has(view.key));
        }
        items.sort((a, b) => b.view.updatedAt - a.view.updatedAt || a.view.id.localeCompare(b.view.id));
        const counts = new Map();
        for (const { view } of items)
            counts.set(view.cwd, (counts.get(view.cwd) ?? 0) + 1);
        const projects = [...counts].map(([path, count]) => ({ path, count }));
        const selectedProject = input.byProject ? input.directory !== undefined && counts.has(input.directory)
            ? input.directory : projects[0]?.path : undefined;
        if (selectedProject !== undefined)
            items = items.filter(({ view }) => view.cwd === selectedProject);
        const limit = 60;
        return {
            items: items.slice(input.offset, input.offset + limit).map(({ view }) => snippets.has(view.key) ? { ...view, summary: snippets.get(view.key) } : view),
            projects, selectedProject, next: input.offset + limit < items.length ? input.offset + limit : null, errors, bodySearch: this.indexing,
        };
    }
    async read(key, signal) {
        const item = this.known.get(key);
        if (!item)
            throw new Error('Session is no longer listed. Refresh the session list.');
        const { messages, truncated } = cappedMessages(await this.messages(item, signal));
        return {
            session: item.view, messages, truncated, markdown: renderMarkdown(item.view.title, messages),
            nativeId: item.view.agent === 'dsh' && item.view.archived !== true ? item.view.id : null,
            command: resumeCommand(item, process.platform),
            canLaunch: process.platform === 'darwin' && resumeCommand(item, process.platform) !== null,
        };
    }
    async launch(key) {
        const item = this.known.get(key);
        const command = item ? resumeCommand(item, process.platform) : null;
        if (!item?.view.cwd || !command)
            throw new Error('No native resume command is available');
        await openMacTerminal(command, item.view.cwd);
    }
    async export(key, offset, signal) {
        let cached = this.exportCache;
        if (offset === 0 || !cached || cached.key !== key || cached.expires < Date.now()) {
            if (offset !== 0)
                throw new Error('The export session expired. Start export again.');
            const item = this.known.get(key);
            if (!item)
                throw new Error('Session is no longer listed. Refresh the session list.');
            const messages = await this.messages(item, signal);
            cached = { key, expires: Date.now() + 90_000, contents: renderMarkdown(item.view.title, messages) };
            this.exportCache = cached;
        }
        const end = offset + 384_000;
        return { body: cached.contents.slice(offset, end), next: end < cached.contents.length ? end : null };
    }
    async sourceItems(ag, project, refresh, signal) {
        const previous = this.cached.get(ag);
        const reuse = previous && !refresh && previous.expires > Date.now() && previous.project === project;
        if (reuse)
            return previous.items;
        const items = ag === 'dsh' ? await this.dsh(signal)
            : ag === 'opencode' ? (await listOpenCode(this.roots.openData, signal)).map(source => ({
                view: { key: sessionId(ag, source.id, source.source.path), id: source.id, agent: ag, title: source.title, cwd: source.cwd, updatedAt: source.updatedAt, summary: '', archived: null },
                source: { type: 'opencode', ref: source.source }, revision: String(source.updatedAt),
            }))
                : await this.files(ag, project, signal);
        this.cached.set(ag, { expires: Date.now() + 15_000, items, project });
        for (const item of items)
            this.known.set(item.view.key, item);
        while (this.known.size > 50_000)
            this.known.delete(this.known.keys().next().value);
        return items;
    }
    async dsh(signal) {
        const query = this.ctx.get('sessionQuery');
        if (!query)
            return [];
        const sessions = await query.listSessions(signal);
        const archived = new Set(this.ctx.get('workspaceRegistry')?.archivedSessionIds ?? []);
        const ordered = sessions.sort((a, b) => b.header.createdAt - a.header.createdAt);
        const titles = new Map();
        for (let index = 0; index < ordered.length; index += 128) {
            const results = await query.readTitleSnapshots(ordered.slice(index, index + 128).map(item => item.header.id), signal);
            for (const item of results)
                if (item.status === 'fulfilled' && item.value.title)
                    titles.set(item.sessionId, item.value.title);
        }
        return ordered.map(({ header }) => {
            const title = titles.get(header.id);
            const item = {
                view: { key: sessionId('dsh', header.id, ''), id: header.id, agent: 'dsh', title: title?.title ?? header.id,
                    summary: '', cwd: header.cwd ?? null, updatedAt: title?.updatedAt ?? header.createdAt, archived: archived.has(header.id) },
                source: { type: 'dsh' }, revision: String(title?.updatedAt ?? header.createdAt),
            };
            return item;
        });
    }
    async files(ag, project, signal) {
        const folders = ag === 'claude' ? [{ root: join(this.roots.claude, 'projects'), archived: null }]
            : ag === 'codex' ? [{ root: join(this.roots.codex, 'sessions'), archived: false }, { root: join(this.roots.codex, 'archived_sessions'), archived: true }]
                : [{ root: await this.piRoot(project), archived: null }];
        const discovered = new Map();
        for (const folder of folders) {
            const files = await sessionFiles(folder.root, signal);
            for (let offset = 0; offset < files.length; offset += 16) {
                for (const item of await Promise.all(files.slice(offset, offset + 16).map(path => summarizeFile(ag, path, folder.archived, signal)))) {
                    if (!item)
                        continue;
                    const existing = discovered.get(item.view.id);
                    const plain = existing?.source.type === 'file' && existing.source.path.endsWith('.jsonl');
                    if (!existing || (existing.view.updatedAt <= item.view.updatedAt && (!plain || item.source.type !== 'file' || item.source.path.endsWith('.jsonl')))) {
                        discovered.set(item.view.id, item);
                    }
                }
            }
        }
        return [...discovered.values()];
    }
    async piRoot(project) {
        const user = jsonDocument(await readText(join(this.roots.pi, 'settings.json')) ?? '');
        const local = project ? jsonDocument(await readText(join(project, '.pi', 'settings.json')) ?? '') : {};
        const selected = string(local.sessionDir ?? user.sessionDir);
        if (!selected)
            return join(this.roots.pi, 'sessions');
        if (isAbsolute(selected))
            return selected;
        if (selected.startsWith('~/'))
            return join(this.roots.home, selected.slice(2));
        if (!project)
            return join(this.roots.pi, 'sessions');
        return resolve(project, selected);
    }
    async messages(item, signal) {
        switch (item.source.type) {
            case 'dsh': {
                const query = this.ctx.get('sessionQuery');
                if (!query)
                    return [];
                const data = await query.readSession(item.view.id);
                return data.events.flatMap(event => {
                    const row = record(event.data);
                    const value = record(row.message);
                    if (event.type === 'user/message')
                        return blocks('user', row.content);
                    if (event.type === 'assistant/message')
                        return blocks('assistant', value.content);
                    if (event.type === 'tool/result')
                        return blocks('tool', [{ type: 'tool_result', name: row.tool, content: row.content ?? row.result ?? row }]);
                    return [];
                });
            }
            case 'opencode': return readOpenCode(item.view.id, item.source.ref);
            case 'file': {
                const out = [];
                const records = [];
                const parse = item.view.agent === 'claude' ? claudeMessages : codexMessages;
                for await (const row of jsonLines(item.source.path, signal)) {
                    if (item.view.agent === 'pi')
                        records.push(row);
                    else
                        out.push(...parse(row));
                }
                return records.length ? piMessages(records) : out;
            }
        }
    }
    async searchBody(items, query, signal) {
        const run = this.indexRun.then(async () => {
            const found = new Map();
            if (!this.indexing)
                return found;
            const db = await this.openIndex();
            const revision = db.prepare('SELECT revision FROM indexed WHERE key=?');
            const saveRevision = db.prepare('INSERT INTO indexed(key,revision) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET revision=excluded.revision');
            const remove = db.prepare('DELETE FROM search WHERE key=?');
            const insert = db.prepare('INSERT INTO search(key,body) VALUES (?,?)');
            const searchShort = db.prepare('SELECT body FROM search WHERE key=? AND instr(body, ?) > 0');
            const searchFts = db.prepare('SELECT body FROM search WHERE key=? AND search MATCH ?');
            const ftsQuery = '"' + query.replaceAll('"', '""') + '"';
            for (const item of items) {
                signal?.throwIfAborted();
                if (!this.indexing)
                    break;
                const key = item.view.key;
                if (revision.get(key)?.revision !== item.revision || item.view.agent === 'dsh') {
                    let body;
                    try {
                        body = (await this.messages(item, signal)).filter(row => row.role === 'user' || row.role === 'assistant')
                            .map(row => row.text.slice(0, 20_000)).join('\n').slice(0, 512_000).toLocaleLowerCase();
                    }
                    catch {
                        signal?.throwIfAborted();
                        continue;
                    }
                    db.exec('BEGIN');
                    try {
                        remove.run(key);
                        insert.run(key, body);
                        saveRevision.run(key, item.revision);
                        db.exec('COMMIT');
                    }
                    catch (error) {
                        db.exec('ROLLBACK');
                        throw error;
                    }
                }
                const candidate = String((Array.from(query).length >= 3 ? searchFts.get(key, ftsQuery) : searchShort.get(key, query))?.body ?? '');
                const at = candidate.indexOf(query);
                if (at >= 0)
                    found.set(key, '…' + candidate.slice(Math.max(0, at - 55), at + query.length + 80).replace(/\s+/g, ' ') + '…');
            }
            return found;
        });
        this.indexRun = run.then(() => { }, () => { });
        return run;
    }
    async openIndex() {
        if (this.opened)
            return this.opened;
        await mkdir(dirname(this.indexPath), { recursive: true, mode: 0o700 });
        const sqlite = await import('node:sqlite');
        const db = new sqlite.DatabaseSync(this.indexPath, { allowExtension: false });
        try {
            db.exec("CREATE TABLE IF NOT EXISTS indexed(key TEXT PRIMARY KEY, revision TEXT NOT NULL); CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(key UNINDEXED, body, tokenize='trigram')");
            this.opened = db;
            return db;
        }
        catch (error) {
            db.close();
            throw error;
        }
    }
}
function sessionId(ag, id, path) { return hash([ag, id, path].join('\0')); }
async function sessionFiles(root, signal) {
    const results = [];
    async function walk(path, depth) {
        if (depth > 5)
            return;
        for (const item of (await entries(path)).sort((a, b) => b.name.localeCompare(a.name))) {
            signal?.throwIfAborted();
            if (item.name === 'subagents')
                continue;
            if (item.isDirectory())
                await walk(join(path, item.name), depth + 1);
            else if (item.isFile() && /\.jsonl(?:\.zst|\.zstd)?$/.test(item.name))
                results.push(join(path, item.name));
        }
    }
    await walk(root, 0);
    return results;
}
async function summarizeFile(ag, path, archived, signal) {
    let id;
    let cwd = null;
    let text = '';
    let title;
    let stamp = 0;
    try {
        const info = await stat(path);
        let count = 0;
        for await (const row of jsonLines(path, signal, 12 * 1024 * 1024)) {
            const payload = record(row.payload);
            if (ag === 'codex' && row.type === 'session_meta') {
                id ??= string(payload.id);
                cwd ??= string(payload.cwd) ?? null;
                stamp = numericTime(row.timestamp);
            }
            if (ag === 'pi' && row.type === 'session') {
                id ??= string(row.id);
                cwd ??= string(row.cwd) ?? null;
                stamp = numericTime(row.timestamp);
            }
            if (ag === 'pi' && row.type === 'session_info')
                title ??= string(row.name);
            if (ag === 'claude') {
                id ??= string(row.sessionId);
                cwd ??= string(row.cwd) ?? null;
                title ??= string(row.customTitle ?? row.summary);
            }
            const messages = ag === 'codex' ? codexMessages(row) : ag === 'claude' ? claudeMessages(row) : row.type === 'message' && record(row.message).role === 'user' ? blocks('user', record(row.message).content) : [];
            if (!text)
                text = brief(messages.find(item => item.role === 'user' && !/^\s*(?:<environment_context>|<permissions|# AGENTS\.md)/i.test(item.text))?.text);
            if (++count >= 80 || (id && cwd && text && count >= 12))
                break;
        }
        if (!id)
            return;
        if (!/^[\w-]{1,256}$/.test(id))
            return;
        return {
            view: { key: sessionId(ag, id, path), id, agent: ag, title: brief(title, 120) || brief(text, 90) || id, summary: text, cwd, updatedAt: Math.max(stamp, info.mtimeMs), archived },
            revision: info.size + ':' + info.mtimeMs, source: { type: 'file', path },
        };
    }
    catch {
        signal?.throwIfAborted();
        return;
    }
}
export function shellArg(value, platform) {
    if (platform === 'win32')
        return "'" + value.replaceAll("'", "''") + "'";
    return "'" + value.replaceAll("'", "'\\''") + "'";
}
function resumeCommand(item, platform) {
    const { agent, id, cwd } = item.view;
    if (agent === 'dsh' || !cwd || !isAbsolute(cwd) || /[\x00\r\n]/.test(cwd))
        return null;
    const target = agent === 'pi' && item.source.type === 'file' ? item.source.path : id;
    if (/[\x00\r\n]/.test(target))
        return null;
    const arg = (value) => shellArg(value, platform);
    const native = { claude: 'claude --resume', codex: 'codex resume', opencode: 'opencode --session', pi: 'pi --session' }[agent];
    return (platform === 'win32' ? 'Set-Location -LiteralPath ' + arg(cwd) + '; ' : 'cd -- ' + arg(cwd) + ' && ') + native + ' ' + arg(target);
}
//# sourceMappingURL=sessions.js.map