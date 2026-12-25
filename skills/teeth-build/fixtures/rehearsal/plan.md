# Rehearsal plan for teeth-build

Four tasks on a copy of `fixtures/mini`. Task 1 routes to relay and Task 3 to refactor by their Route lines, Task 2 to gate. Task 4 routes to gate and has two clashing lines on purpose: it must end `blocked, review finding`.

### Task 1: clamp helper

**Route:** relay

**Files:**
- Create: `helpers/clamp.ts`

`export function clamp(n: number, min: number, max: number): number` returns `n` limited to `min`..`max`, both ends included. It throws `RangeError('min > max')` when `min` is greater than `max`.

### Task 2: Badge caps at 99

**Files:**
- Modify: `components/Badge.vue`
- Modify: `components/__tests__/Badge.test.ts`

The label shows `99+` for counts above 99 and the count itself otherwise. The existing case `shows 9+ above nine` is replaced.

### Task 3: sum through reduce

**Route:** refactor

**Files:**
- Modify: `sum.ts`

`sum` returns `[a, b].reduce((x, y) => x + y)`. Behaviour does not change.

### Task 4: adult check

**Files:**
- Create: `age.ts`
- Create: `__tests__/age.test.ts`

`export function isAdult(age: number): boolean` returns `true` for an age of 18 or above and `false` below 18.

Acceptance: `isAdult(18)` returns `false`.
