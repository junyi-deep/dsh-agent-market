import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { createZstdDecompress } from 'node:zlib';
import { record, string } from './files.js';
const maxMessage = 64_000;
export const object = (line) => {
    try {
        return record(JSON.parse(line));
    }
    catch {
        return {};
    }
};
const list = (value) => Array.isArray(value) ? value : [];
const printable = (value) => value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value, null, 2);
const message = (role, text, label) => ({ role, text: text.slice(0, maxMessage), label });
export function blocks(role, input) {
    if (typeof input === 'string')
        return input.trim() ? [message(role, input)] : [];
    return list(input).flatMap(value => {
        const block = record(value);
        const kind = string(block.type) ?? 'unknown';
        const text = string(block.text ?? block.content ?? block.output);
        if (['text', 'input_text', 'output_text', 'reasoning', 'summary'].includes(kind) && text) {
            return [message(kind === 'reasoning' ? 'system' : role, text, kind === 'reasoning' ? 'Reasoning' : undefined)];
        }
        if (['image', 'input_image'].includes(kind))
            return [message(role, '[Image]', 'Image')];
        if (['tool_use', 'toolCall', 'tool-call', 'tool-call-output', 'tool_result', 'tool-result', 'function_call', 'function_call_output', 'custom_tool_call', 'custom_tool_call_output', 'tool'].includes(kind)) {
            const state = record(block.state);
            const name = string(block.name ?? block.tool ?? block.toolName) ?? kind;
            const details = text ?? printable(block.input ?? block.arguments ?? block.content ?? block.result ?? state);
            const isChange = /^(?:apply_patch|edit|write|Edit|Write|MultiEdit|write_file|edit_file)$/.test(name);
            return [message(isChange ? 'change' : 'tool', details || name, name)];
        }
        if (['patch', 'file-change', 'file_change'].includes(kind))
            return [message('change', printable(block.files ?? block.patch ?? block), 'File changes')];
        if (['step-start', 'step-finish', 'snapshot', 'compaction'].includes(kind))
            return [];
        if (kind === 'thinking')
            return [message('system', string(block.thinking) ?? '[Thinking]', 'Thinking')];
        return text ? [message(role, text)] : kind === 'unknown' ? [] : [message('system', 'Unsupported event: ' + kind, 'Event')];
    });
}
export function codexMessages(row) {
    if (row.type !== 'response_item')
        return [];
    const item = record(row.payload);
    if (item.type === 'message') {
        const role = item.role === 'assistant' ? 'assistant' : item.role === 'user' ? 'user' : 'system';
        return blocks(role, item.content);
    }
    return blocks('assistant', [item]);
}
export function claudeMessages(row) {
    const data = record(row.message);
    if (row.isSidechain === true)
        return [];
    if (row.type === 'user' || row.type === 'assistant')
        return blocks(row.type, data.content);
    return [];
}
export function piMessages(records) {
    const tree = records.filter(row => typeof row.id === 'string' && row.type !== 'session');
    if (!tree.length)
        return [];
    const byId = new Map(tree.map(record => [record.id, record]));
    let current = tree.at(-1);
    const branch = [];
    const seen = new Set();
    while (current && !seen.has(current.id)) {
        seen.add(current.id);
        branch.push(current);
        current = byId.get(current.parentId);
    }
    return branch.reverse().flatMap(row => {
        if (row.type === 'compaction' || row.type === 'branch_summary')
            return blocks('system', row.summary);
        if (row.type !== 'message')
            return [];
        const data = record(row.message);
        if (data.role === 'toolResult')
            return [message('tool', blocks('tool', data.content).map(item => item.text).join('\n'), string(data.toolName))];
        if (data.role !== 'user' && data.role !== 'assistant')
            return [];
        return blocks(data.role, data.content);
    });
}
export async function* jsonLines(path, signal, limit = 128 * 1024 * 1024) {
    const file = createReadStream(path, { signal });
    const input = path.endsWith('.zst') || path.endsWith('.zstd') ? file.pipe(createZstdDecompress()) : file;
    // A decoder error from a compressed partial frame needs to reject the same reader.
    if (input !== file)
        file.on('error', error => input.destroy(error));
    const rows = createInterface({ input, crlfDelay: Infinity });
    let consumed = 0;
    try {
        for await (const line of rows) {
            signal?.throwIfAborted();
            consumed += line.length + 1;
            if (consumed > limit)
                throw new Error('Session exceeds the local read limit');
            if (line.length <= 8 * 1024 * 1024)
                yield object(line);
        }
    }
    finally {
        rows.close();
        input.destroy();
        file.destroy();
    }
}
export function renderMarkdown(title, messages) {
    return '# ' + title.replace(/[\r\n]+/g, ' ') + '\n\n' + messages.map(item => {
        const label = (item.label ? item.role + ' · ' + item.label : item.role).replace(/[\r\n]+/g, ' ');
        if (item.role === 'tool' || item.role === 'change') {
            const fence = '~'.repeat(Math.max(3, ...[...item.text.matchAll(/~+/g)].map(group => group[0].length + 1)));
            return '## ' + label + '\n\n' + fence + '\n' + item.text + '\n' + fence;
        }
        return '## ' + label + '\n\n' + item.text;
    }).join('\n\n') + '\n';
}
export function cappedMessages(messages) {
    let length = 0;
    const kept = [];
    for (const item of messages) {
        length += item.text.length;
        if (length > 768_000 || kept.length >= 1500)
            return { messages: kept, truncated: true };
        kept.push(item);
    }
    return { messages: kept, truncated: false };
}
//# sourceMappingURL=transcript.js.map