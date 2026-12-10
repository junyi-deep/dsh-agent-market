import type { InvocationDescriptor, RemoteResult, TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { z } from 'zod'
import * as c from './contracts.ts'

export const bundleName = 'dsh-agent-market'
export const serviceKey = 'agentMarketRemote'
export const namespace = 'agentMarket'

export interface MarketRemote {
  snapshot(input: c.Selection, signal?: AbortSignal): Promise<RemoteResult<c.Snapshot>>
  preview(input: c.PreviewRequest, signal?: AbortSignal): Promise<RemoteResult<c.Preview>>
  command(input: c.Command, signal?: AbortSignal): Promise<RemoteResult<c.Outcome>>
  plugins(input: c.PluginRequest, signal?: AbortSignal): Promise<RemoteResult<c.PluginList>>
  plugin(input: c.PluginMutation, signal?: AbortSignal): Promise<RemoteResult<c.Outcome>>
  sessions(input: c.SessionQuery, signal?: AbortSignal): Promise<RemoteResult<c.SessionList>>
  session(input: z.infer<typeof c.sessionKey>, signal?: AbortSignal): Promise<RemoteResult<c.Transcript>>
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap { agentMarket: MarketRemote }
  interface TypertRemoteMap {
    'agentMarket/snapshot': MarketRemote['snapshot']
    'agentMarket/preview': MarketRemote['preview']
    'agentMarket/command': MarketRemote['command']
    'agentMarket/plugins': MarketRemote['plugins']
    'agentMarket/plugin': MarketRemote['plugin']
    'agentMarket/sessions': MarketRemote['sessions']
    'agentMarket/session': MarketRemote['session']
  }
}

function method(name: keyof MarketRemote, input: z.ZodType, output: z.ZodType): InvocationDescriptor {
  const id = bundleName + '#' + namespace + '/' + name
  return {
    id, service: serviceKey, namespace, method: name, invocation: { kind: 'direct' },
    parameters: [{ name: 'request', wire: 'request', source: 'json', codec: { mode: 'strict', typeSymbol: id + ':input', create: () => input } }],
    result: { mode: 'strict', typeSymbol: id + ':output', create: () => output },
    cancellation: { parameter: 'signal' },
  }
}

export const contribution: TypertRemoteContribution = {
  package: bundleName,
  descriptors: [
    method('snapshot', c.selection, c.snapshot),
    method('preview', c.previewRequest, c.preview),
    method('command', c.command, c.outcome),
    method('plugins', c.pluginRequest, c.pluginList),
    method('plugin', c.pluginMutation, c.outcome),
    method('sessions', c.sessionQuery, c.sessionList),
    method('session', c.sessionKey, c.transcript),
  ],
}
