import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { z } from 'zod';
import { agent, asset } from '../shared/contracts.js';
const skillInstall = z.object({
    digest: z.string(), assetId: z.string(), mode: z.enum(['link', 'copy']).optional(),
    backup: z.string().optional(), link: z.string().optional(), agent: agent.optional(),
});
const storedAsset = z.discriminatedUnion('kind', [
    asset.options[0].extend({ detached: z.record(z.string(), z.object({
            specHash: z.string(), raw: z.record(z.string(), z.unknown()),
        })).optional() }),
    asset.options[1],
    asset.options[2],
]);
export const declarations = defineDomain({
    name: 'agent_market',
    version: 1,
    tables: {
        assets: domainTable(storedAsset),
        skills: domainTable(skillInstall),
        prompt_undo: domainTable(z.object({ before: z.string().nullable(), afterHash: z.string() })),
        trusted: domainTable(z.object({ digest: z.string() })),
        settings: domainTable(z.object({ enabled: z.boolean() })),
        operations: domainTable(z.object({ at: z.number(), path: z.string(), expected: z.string(), status: z.enum(['applying', 'updated', 'failed']) })),
    },
});
//# sourceMappingURL=storage.js.map