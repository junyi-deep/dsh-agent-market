export function validGitRef(ref) {
    return !ref || (/^[A-Za-z0-9][A-Za-z0-9/_.-]{0,200}$/.test(ref) && !ref.includes('..'));
}
export function validGitDirectory(path) {
    return path.length <= 512 && !/^(?:[a-z]:|[\\/])/i.test(path) && !/[\x00-\x1f\x7f]/.test(path) &&
        !path.split(/[\\/]/).some(part => part === '..' || part.toLowerCase() === '.git');
}
const badSource = { kind: 'invalid', reason: 'source' };
const badPage = { kind: 'invalid', reason: 'github' };
export function parseSkillSource(input) {
    const value = input.trim();
    if (!value || /[\x00-\x1f\x7f]/.test(value))
        return badSource;
    if (/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(value))
        return { kind: 'local', path: value };
    let address = value;
    if (/^(?:(?:www\.)?github\.com|raw\.githubusercontent\.com)\//i.test(value))
        address = 'https://' + value;
    else if (/^[A-Za-z0-9][A-Za-z0-9-]*\/[\w.-]+\/?$/.test(value))
        address = 'https://github.com/' + value;
    if (!/^https:\/\//i.test(address) || address.includes('\\'))
        return badSource;
    try {
        const url = new URL(address);
        if (url.username || url.password || !url.hostname)
            return badSource;
        const raw = url.hostname === 'raw.githubusercontent.com';
        if (!raw && url.hostname !== 'github.com' && url.hostname !== 'www.github.com') {
            if (url.search || url.hash || url.href.length > 2048)
                return badSource;
            return { kind: 'git', url: address, ref: '', directory: '' };
        }
        // Inspect the original path since URL normalizes encoded dot segments.
        const path = address.split(/[?#]/)[0].replace(/^https:\/\/[^/]+\/?/i, '').replace(/\/$/, '');
        const [owner, repo, ...parts] = path.split('/').map(part => decodeURIComponent(part));
        if (url.port || !owner || !repo || !/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(owner) ||
            !/^[\w.-]+$/.test(repo) || /^\.+$/.test(repo) || repo === '.git')
            return badPage;
        const remote = 'https://github.com/' + owner + '/' + repo;
        if (remote.length > 2048)
            return badPage;
        if (!raw && !parts.length)
            return { kind: 'git', url: remote, ref: '', directory: '' };
        const kind = raw ? 'raw' : parts.shift();
        if (kind !== 'tree' && kind !== 'blob' && kind !== 'raw')
            return badPage;
        if (kind !== 'tree' && parts.pop() !== 'SKILL.md')
            return badPage;
        if (parts[0] === 'refs' && (parts[1] === 'heads' || parts[1] === 'tags'))
            parts.splice(0, 2);
        const ref = parts.shift();
        if (!ref || !validGitRef(ref))
            return badPage;
        const directory = parts.join('/');
        if (parts.some(part => !part || part === '.' || /[\\/]/.test(part)) || !validGitDirectory(directory))
            return badPage;
        return { kind: 'git', url: remote, ref, directory };
    }
    catch {
        return badSource;
    }
}
// An empty override deliberately selects HEAD or the root of the repository.
export function skillSourceWithOverrides(input, ref, directory) {
    const source = parseSkillSource(input);
    if (source.kind !== 'git')
        return source;
    source.ref = ref?.trim() ?? source.ref;
    source.directory = directory?.trim() ?? source.directory;
    if (!validGitRef(source.ref))
        return { kind: 'invalid', reason: 'ref' };
    if (!validGitDirectory(source.directory))
        return { kind: 'invalid', reason: 'directory' };
    return source;
}
//# sourceMappingURL=skill-source.js.map