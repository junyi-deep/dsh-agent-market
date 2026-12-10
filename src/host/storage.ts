import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { asset, type Asset } from '../shared/contracts.ts'

export const declarations = defineDomain({
  name: 'agent_market',
  version: 1,
  tables: {
    assets: domainTable<string, Asset>(asset),
    skills: domainTable<string, { digest: string; assetId: string }>(z.object({ digest: z.string(), assetId: z.string() })),
    prompt_undo: domainTable<string, { before: string | null; afterHash: string }>(z.object({ before: z.string().nullable(), afterHash: z.string() })),
    trusted: domainTable<string, { digest: string }>(z.object({ digest: z.string() })),
    settings: domainTable<string, { enabled: boolean }>(z.object({ enabled: z.boolean() })),
    operations: domainTable<string, { at: number; path: string; expected: string; status: 'applying' | 'updated' | 'failed' }>(z.object({ at: z.number(), path: z.string(), expected: z.string(), status: z.enum(['applying', 'updated', 'failed']) })),
  },
})

export type MarketStore = Domain<typeof declarations>
