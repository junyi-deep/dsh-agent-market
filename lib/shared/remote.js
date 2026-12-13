import * as c from './contracts.js';
export const bundleName = 'dsh-agent-market';
export const serviceKey = 'agentMarketRemote';
export const namespace = 'agentMarket';
// Tauri's local carrier can retain undefined properties that JSON transport omits.
function omitUndefinedFields(value) {
    if (Array.isArray(value))
        return value.map(omitUndefinedFields);
    if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype)
        return value;
    return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)
        .map(([key, field]) => [key, omitUndefinedFields(field)]));
}
function method(name, input, output) {
    const id = bundleName + '#' + namespace + '/' + name;
    const request = input.overwrite(omitUndefinedFields);
    return {
        id, service: serviceKey, namespace, method: name, invocation: { kind: 'direct' },
        parameters: [{ name: 'request', wire: 'request', source: 'json', codec: { mode: 'strict', typeSymbol: id + ':input', create: () => request } }],
        result: { mode: 'strict', typeSymbol: id + ':output', create: () => output },
        cancellation: { parameter: 'signal' },
    };
}
export const contribution = {
    package: bundleName,
    descriptors: [
        method('snapshot', c.selection, c.snapshot),
        method('preview', c.previewRequest, c.preview),
        method('command', c.command, c.outcome),
        method('plugins', c.pluginRequest, c.pluginList),
        method('plugin', c.pluginMutation, c.outcome),
        method('nativeList', c.nativeQuery, c.nativeList),
        method('nativeDocument', c.nativeTarget, c.nativeDocument),
        method('writeNative', c.nativeWrite, c.outcome),
        method('sessions', c.sessionQuery, c.sessionList),
        method('session', c.sessionKey, c.transcript),
    ],
};
//# sourceMappingURL=remote.js.map