const sortKeys = (_, value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : value

const criteria = (manifest) =>
  manifest.observations
    .map((o, index) => ({ name: o?.name, index, key: JSON.stringify([o?.name ?? null, o?.expected ?? null], sortKeys) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))

/**
 * Refuses a pair whose recorded judging criteria differ: each observation's name and expected values, in any order.
 * criterionSha256 pins only the check file's bytes, so a local helper or config the check reads can change the
 * expected values between the phases. Precondition names are left out: checks put measured values in them.
 */
export const criteriaChanged = (baseline, candidate) => {
  const [before, after] = [criteria(baseline), criteria(candidate)]
  const longer = before.length >= after.length ? before : after
  const index = longer.findIndex((_, i) => before[i]?.key !== after[i]?.key)
  if (index === -1) return null
  const { name, index: position } = longer[index]
  return { code: 'CRITERION_CHANGED', detail: `observation ${name == null ? `#${position}` : JSON.stringify(name)} differs between the phases` }
}
