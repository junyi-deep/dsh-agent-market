import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { agent, asset } from '../shared/contracts.ts'

const skillInstall = z.object({
  digest: z.string(), assetId: z.string(), mode: z.enum(['link', 'copy']).optional(),
  backup: z.string().optional(), link: z.string().optional(), agent: agent.optional(),
})

const storedAsset = z.discriminatedUnion('kind', [
  asset.options[0].extend({ detached: z.record(z.string(), z.object({
    specHash: z.string(), raw: z.record(z.string(), z.unknown()),
  })).optional() }),
  asset.options[1],
  asset.options[2],
])
type StoredAsset = z.infer<typeof storedAsset>

export const declarations = defineDomain({
  name: 'agent_market',
  version: 1,
  tables: {
    assets: domainTable<string, StoredAsset>(storedAsset),
    skills: domainTable<string, z.infer<typeof skillInstall>>(skillInstall),
    prompt_undo: domainTable<string, { before: string | null; afterHash: string }>(z.object({ before: z.string().nullable(), afterHash: z.string() })),
    trusted: domainTable<string, { digest: string }>(z.object({ digest: z.string() })),
    settings: domainTable<string, { enabled: boolean }>(z.object({ enabled: z.boolean() })),
    operations: domainTable<string, { at: number; path: string; expected: string; status: 'applying' | 'updated' | 'failed' }>(z.object({ at: z.number(), path: z.string(), expected: z.string(), status: z.enum(['applying', 'updated', 'failed']) })),
  },
})

export type MarketStore = Domain<typeof declarations>
