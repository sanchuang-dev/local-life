import assert from 'node:assert/strict'
import test from 'node:test'
import { createOrderActionLock } from '../src/components/life/orderActionGate.ts'

test('payment and cancel acquire one synchronous lock and only the owner releases', () => {
  const lock = createOrderActionLock()
  assert.equal(lock.acquire('payment'), true)
  assert.equal(lock.acquire('cancel'), false)
  assert.equal(lock.acquire('payment'), false)
  assert.equal(lock.release('cancel'), false)
  assert.equal(lock.release('payment'), true)
  assert.equal(lock.acquire('cancel'), true)
  assert.equal(lock.acquire('payment'), false)
  assert.equal(lock.release('cancel'), true)
  assert.equal(lock.acquire('payment'), true)
})
