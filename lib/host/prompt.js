const marker = (id) => ['<!-- agent-market:' + id + ' -->', '<!-- /agent-market:' + id + ' -->'];
export function promptBlock(content, id) {
    const [start, end] = marker(id);
    const at = content.indexOf(start);
    const until = content.indexOf(end);
    if ((at < 0) !== (until < 0) || (at >= 0 && (until < at || content.indexOf(start, at + start.length) >= 0 || content.indexOf(end, until + end.length) >= 0))) {
        throw new Error('Conflicting prompt markers. Review the instruction file.');
    }
    return at < 0 ? undefined : { start: at, end: until + end.length };
}
export function applyPrompt(existing, item) {
    const eol = existing.includes('\r\n') ? '\r\n' : '\n';
    const [start, end] = marker(item.id);
    if (/<!-- \/?agent-market:/.test(item.body))
        throw new Error('Prompt text contains reserved ownership markers');
    const replacement = start + eol + item.body.replace(/\r?\n/g, eol).trimEnd() + eol + end;
    const block = promptBlock(existing, item.id);
    return block ? existing.slice(0, block.start) + replacement + existing.slice(block.end)
        : existing + (existing && !existing.endsWith(eol + eol) ? existing.endsWith(eol) ? eol : eol + eol : '') + replacement + eol;
}
export function removePrompt(existing, id) {
    const block = promptBlock(existing, id);
    if (!block)
        return existing;
    const tail = existing.slice(block.end).replace(/^\r?\n/, '');
    return existing.slice(0, block.start) + tail;
}
//# sourceMappingURL=prompt.js.map