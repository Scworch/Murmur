import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCaptureCancellation } from './captureCancellation.ts'

test('cancellation ends a wait immediately even when the async call never settles', async () => {
  const cancellation = createCaptureCancellation()
  const hungCall = new Promise<never>(() => {
    // Simulates a status/load call that never resolves.
  })

  const raced = Promise.race([hungCall, cancellation.signal])
  const settled = Promise.race([raced, new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 50))])

  cancellation.cancel()

  assert.equal(await settled, 'cancelled')
  assert.equal(cancellation.cancelled, true)
})

test('cancel is idempotent and repeated presses do not create extra waits', async () => {
  const cancellation = createCaptureCancellation()
  cancellation.cancel()
  cancellation.cancel()
  cancellation.cancel()

  assert.equal(await cancellation.signal, 'cancelled')
  assert.equal(cancellation.cancelled, true)
})

test('a fresh controller starts uncancelled', async () => {
  const cancellation = createCaptureCancellation()
  assert.equal(cancellation.cancelled, false)

  let resolved = false
  void cancellation.signal.then(() => {
    resolved = true
  })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(resolved, false)
})