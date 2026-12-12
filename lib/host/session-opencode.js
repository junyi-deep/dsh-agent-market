import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { entries, readText, record, string } from './files.js';
import { blocks, object } from './transcript.js';
async function openRead(path) {
    const sqlite = await import('node:sqlite');
    const db = new sqlite.DatabaseSync(path, { readOnly: true, allowExtension: false });
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=2000');
    return db;
}
function exists(db, table) {
    return !!db.prepare("SELECT 1 FROM sqlite_master WHERE name = ? AND type = 'table'").get(table);
}
export async function listOpenCode(data, signal) {
    const result = new Map();
    const path = join(data, 'opencode.db');
    let cutoff = 0;
    if (existsSync(path)) {
        const db = await openRead(path);
        try {
            const v2 = exists(db, 'session_v2') && exists(db, 'session_message');
            if (v2) {
                if (exists(db, 'kv')) {
                    const marker = db.prepare("SELECT value, max(coalesce(time_created,0),coalesce(time_updated,0)) AS stamp FROM kv WHERE key = 'migration.v1-v2'").get();
                    if (marker && typeof marker.value === 'string' && object(marker.value).phase === 'completed')
                        cutoff = Number(marker.stamp);
                }
                for (const row of db.prepare('SELECT id, title, directory, time_created, time_updated FROM session_v2 ORDER BY time_updated DESC LIMIT 20000').all()) {
                    add(row, { type: 'sqlite', path, version: 2 });
                }
            }
            if (exists(db, 'session')) {
                for (const row of db.prepare('SELECT id, title, directory, time_created, time_updated FROM session WHERE max(coalesce(time_created,0),coalesce(time_updated,0)) >= ? ORDER BY time_updated DESC LIMIT 20000').all(cutoff)) {
                    add(row, { type: 'sqlite', path, version: 1 });
                }
            }
        }
        finally {
            db.close();
        }
    }
    const storage = join(data, 'storage', 'session');
    for (const group of await entries(storage)) {
        if (!group.isDirectory())
            continue;
        for (const file of await entries(join(storage, group.name))) {
            signal?.throwIfAborted();
            if (!file.isFile() || !file.name.endsWith('.json'))
                continue;
            const row = object(await readText(join(storage, group.name, file.name), 1024 * 1024) ?? '');
            const time = record(row.time);
            if (Number(time.updated ?? time.created ?? 0) < cutoff)
                continue;
            add({ ...row, time_created: time.created, time_updated: time.updated }, { type: 'json', path: join(data, 'storage') });
        }
    }
    return [...result.values()];
    function add(row, source) {
        const id = string(row.id);
        if (!id || !/^ses_[A-Za-z0-9_-]+$/.test(id) || result.has(id))
            return;
        result.set(id, { id, title: string(row.title) ?? id, cwd: string(row.directory) ?? null, updatedAt: Number(row.time_updated ?? row.time_created ?? 0), source });
    }
}
function role(value) {
    return value === 'user' || value === 'assistant' ? value : 'system';
}
export async function readOpenCode(id, source) {
    const out = [];
    const idOk = /^ses_[A-Za-z0-9_-]+$/.test(id);
    if (!idOk)
        throw new Error('Invalid OpenCode session identifier');
    if (source.type === 'json') {
        const folder = join(source.path, 'message', id);
        const records = [];
        for (const file of await entries(folder)) {
            if (file.isFile() && file.name.endsWith('.json'))
                records.push(object(await readText(join(folder, file.name)) ?? ''));
        }
        records.sort((a, b) => Number(record(a.time).created ?? 0) - Number(record(b.time).created ?? 0));
        for (const item of records) {
            const messageId = string(item.id);
            if (!messageId || !/^msg_[A-Za-z0-9_-]+$/.test(messageId))
                continue;
            const root = join(source.path, 'part', messageId);
            for (const file of (await entries(root)).sort((a, b) => a.name.localeCompare(b.name))) {
                if (file.isFile() && file.name.endsWith('.json'))
                    out.push(...blocks(role(item.role), [object(await readText(join(root, file.name)) ?? '')]));
            }
        }
        return out;
    }
    const db = await openRead(source.path);
    try {
        if (source.version === 1) {
            const query = db.prepare('SELECT id, data FROM message WHERE session_id = ? ORDER BY time_created, id LIMIT 10000');
            const parts = db.prepare('SELECT data FROM part WHERE message_id = ? ORDER BY time_created, id LIMIT 1500');
            for (const row of query.iterate(id)) {
                const data = object(String(row.data));
                out.push(...blocks(role(data.role), parts.all(row.id).map(part => object(String(part.data)))));
                if (out.length >= 1600)
                    break;
            }
        }
        else {
            const query = db.prepare('SELECT id,type,data FROM session_message WHERE session_id = ? ORDER BY seq,id LIMIT 10000');
            const parts = exists(db, 'session_part') ? db.prepare('SELECT type,data FROM session_part WHERE message_id = ? ORDER BY ordinal LIMIT 1500') : null;
            for (const row of query.iterate(id)) {
                const data = object(String(row.data));
                const nested = record(data.message);
                const who = role(data.role ?? nested.role ?? row.type);
                const separate = parts?.all(row.id).map(part => ({ type: part.type, ...object(String(part.data)) })) ?? [];
                const content = separate.length ? separate : data.parts ?? data.content ?? nested.parts ?? nested.content ?? data.text;
                out.push(...blocks(who, content ?? (row.type ? [{ type: row.type, ...data }] : [])));
                if (out.length >= 1600)
                    break;
            }
        }
        return out;
    }
    finally {
        db.close();
    }
}
//# sourceMappingURL=session-opencode.js.map