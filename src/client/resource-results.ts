import type { Result } from '../shared/contracts.ts'

export function summarizeChanges(results: Result[]) {
  let updated = 0
  let unchanged = 0
  const failures: Result[] = []
  for (const result of results) {
    if (result.status === 'updated') updated++
    else if (result.status === 'unchanged') unchanged++
    else failures.push(result)
  }
  return { updated, unchanged, failures }
}

/** skillDigests requests have a wire limit of 100 IDs. Keep batches sequential and cancelable. */
export async function readSkillDigests(
  ids: string[], signal: AbortSignal, read: (ids: string[]) => Promise<Record<string, string>>,
) {
  const result: Record<string, string> = {}
  for (let i = 0; i < ids.length; i += 100) {
    signal.throwIfAborted()
    Object.assign(result, await read(ids.slice(i, i + 100)))
  }
  signal.throwIfAborted()
  return result
}
