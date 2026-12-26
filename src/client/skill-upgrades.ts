import type { Location, SkillCheck } from '../shared/contracts.ts'

// Paths outside this view or read by more than one Agent need explicit review.
export function needsSkillReview(check: SkillCheck, locations: Location[]) {
  return check.paths.some(path => {
    const readers = locations.filter(item => !item.backup && item.path.replace(/[\\/]SKILL\.md$/, '') === path)
    const first = readers[0]
    return readers.length !== 1 || !first?.managed || !first.direct || first.assetId !== check.id
  })
}

export async function runSkillUpgrades(
  checks: SkillCheck[],
  run: (id: string, token: string, index: number) => Promise<void>,
  complete: (result: SkillCheck) => void,
) {
  let failed = 0
  for (const [index, check] of checks.entries()) {
    if (check.status !== 'available' || !check.token) throw new Error('Check for skill updates first')
    try {
      await run(check.id, check.token, index)
      complete({ ...check, status: 'current', token: undefined })
    } catch (error) {
      failed++
      complete({ ...check, status: 'failed', token: undefined, message: error instanceof Error ? error.message : String(error) })
    }
  }
  return failed
}
