import { applyEdits, modify, parse } from 'jsonc-parser';
import { getStaticTOMLValue, parseTOML } from 'toml-eslint-parser';
import { isDeepStrictEqual } from 'node:util';
import { record } from './files.js';
export function jsonDocument(source) {
    const errors = [];
    const value = parse(source, errors, { allowTrailingComma: true, allowEmptyContent: true });
    if (errors.length || (value !== undefined && (value === null || typeof value !== 'object' || Array.isArray(value)))) {
        throw new Error('Invalid configuration JSON or JSONC');
    }
    return record(value);
}
export function jsonEdit(source, path, value) {
    const before = source || '{}\n';
    jsonDocument(before);
    const eol = before.includes('\r\n') ? '\r\n' : '\n';
    return applyEdits(before, modify(before, path, value, { formattingOptions: { insertSpaces: true, tabSize: 2, eol } }));
}
export const tomlDocument = (source) => record(getStaticTOMLValue(parseTOML(source)));
function tomlKey(key) {
    return key.keys.map(part => part.type === 'TOMLBare' ? part.name : part.value);
}
function tomlValue(value) {
    if (typeof value === 'string')
        return JSON.stringify(value.replaceAll('\u007f', '')).replaceAll('\\u001b', '\\u001B');
    if (typeof value === 'boolean' || typeof value === 'number')
        return String(value);
    if (Array.isArray(value))
        return '[' + value.map(tomlValue).join(', ') + ']';
    if (value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
        return '{ ' + Object.entries(value).map(([key, item]) => JSON.stringify(key) + ' = ' + tomlValue(item)).join(', ') + ' }';
    }
    throw new Error('This TOML value requires editing in the original Agent');
}
/** Replace one named table while keeping unrelated source ranges verbatim. */
export function tomlEntry(source, table, name, value) {
    const before = tomlDocument(source);
    const parent = record(before[table]);
    if (isDeepStrictEqual(parent[name], value))
        return source;
    const ast = parseTOML(source);
    const eol = source.includes('\r\n') ? '\r\n' : '\n';
    const removals = [];
    let inlineRoot = false;
    let edited = source;
    for (const item of ast.body[0].body) {
        const key = tomlKey(item.key);
        if (item.type === 'TOMLTable' && key[0] === table && key[1] === name) {
            removals.push([item.range[0], lineEnd(source, item.range[1])]);
            continue;
        }
        if (item.type === 'TOMLKeyValue' && key[0] === table) {
            if (key[1] === name)
                removals.push([item.range[0], lineEnd(source, item.range[1])]);
            if (key.length === 1) {
                const next = { ...parent };
                if (value === undefined)
                    delete next[name];
                else
                    next[name] = value;
                edited = source.slice(0, item.value.range[0]) + tomlValue(next) + source.slice(item.value.range[1]);
                inlineRoot = true;
            }
        }
        if (item.type === 'TOMLTable' && key.length === 1 && key[0] === table) {
            for (const child of item.body) {
                if (tomlKey(child.key)[0] === name)
                    removals.push([child.range[0], lineEnd(source, child.range[1])]);
            }
        }
    }
    for (const [start, end] of removals.reverse())
        edited = edited.slice(0, start) + edited.slice(end);
    if (!inlineRoot && value !== undefined) {
        // Dotted declarations at the document root establish the parent implicitly.
        const firstTable = ast.body[0].body.find(entry => entry.type === 'TOMLTable');
        const rootUsesDotted = ast.body[0].body.some(entry => entry.type === 'TOMLKeyValue' && tomlKey(entry.key)[0] === table);
        const entry = Object.entries(value).map(([key, item]) => JSON.stringify(key) + ' = ' + tomlValue(item)).join(eol);
        if (rootUsesDotted && firstTable !== undefined) {
            const original = firstTable.range[0];
            const offset = original - removals.filter(([start]) => start < original).reduce((sum, [start, end]) => sum + end - start, 0);
            edited = edited.slice(0, offset) + table + '.' + JSON.stringify(name) + ' = ' + tomlValue(value) + eol + eol + edited.slice(offset);
        }
        else {
            edited = edited + (edited.endsWith(eol) || !edited ? '' : eol) + eol + '[' + table + '.' + JSON.stringify(name) + ']' + eol + entry + eol;
        }
    }
    const after = tomlDocument(edited);
    const expected = { ...parent };
    if (value === undefined)
        delete expected[name];
    else
        expected[name] = value;
    if (!isDeepStrictEqual(record(after[table]), expected))
        throw new Error('The edited TOML failed its round-trip check');
    return edited;
}
function lineEnd(source, index) {
    const end = source.indexOf('\n', index);
    return end === -1 ? source.length : end + 1;
}
//# sourceMappingURL=config-files.js.map