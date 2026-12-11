import { isDeepStrictEqual } from 'node:util'

const criteria = (manifest) => manifest.observations.map((o) => [o?.name, o?.expected])

/**
 * Refuses a pair whose recorded judging criteria differ: each observation's name and expected values, in order.
 * criterionSha256 pins only the check file's bytes, so a local helper or config the check reads can change the
 * expected values between the phases. Precondition names are left out: checks put measured values in them.
 */
export const criteriaChanged = (baseline, candidate) => {
  if (![baseline, candidate].every((m) => Array.isArray(m.observations))) return { code: 'MANIFEST_INVALID' }
  const [before, after] = [criteria(baseline), criteria(candidate)]
  if (isDeepStrictEqual(before, after)) return null
  const longer = before.length >= after.length ? before : after
  const index = longer.findIndex((_, i) => !isDeepStrictEqual(before[i], after[i]))
  const [name] = longer[index]
  return { code: 'CRITERION_CHANGED', detail: `observation ${name} differs between the phases` }
}
