import assert from 'node:assert/strict'
import test from 'node:test'
import { invokeWechatCashier, waitForPaymentRead, waitForWechatCashier, withPaymentDeadline } from '../src/components/life/wechatCashier.ts'

const invocation = { appId: 'test-app', timeStamp: '1760000000', nonceStr: 'nonce', package: 'prepay_id=fixture', signType: 'RSA', paySign: 'fixture-signature' }

test('cashier forwards exactly the server invocation and only reports a return hint', async () => {
  const controller = new AbortController()
  const result = await invokeWechatCashier({ invoke(method, params, callback) {
    assert.equal(method, 'getBrandWCPayRequest')
    assert.equal(params, invocation)
    callback({ err_msg: 'get_brand_wcpay_request:ok' })
    callback({ err_msg: 'get_brand_wcpay_request:fail' })
  } }, invocation, controller.signal)
  assert.equal(result, 'returned')
})

test('native cancel, failure, unknown and exception never become paid', async () => {
  for (const [err_msg, expected] of [
    ['get_brand_wcpay_request:cancel', 'cancelled'],
    ['get_brand_wcpay_request:fail', 'failed'],
    ['other', 'unknown'],
  ]) {
    assert.equal(await invokeWechatCashier({ invoke(_, __, cb) { cb({ err_msg }) } }, invocation, new AbortController().signal), expected)
  }
  assert.equal(await invokeWechatCashier({ invoke() { throw Error('bridge failure') } }, invocation, new AbortController().signal), 'unknown')
})

test('missing callback times out and abort prevents invocation', async () => {
  assert.equal(await invokeWechatCashier({ invoke() {} }, invocation, new AbortController().signal, 5), 'unknown')
  const c = new AbortController()
  c.abort()
  let called = false
  assert.equal(await invokeWechatCashier({ invoke() { called = true } }, invocation, c.signal), 'unknown')
  assert.equal(called, false)
  assert.equal(await waitForPaymentRead(c.signal, 100), false)
})

test('leaving the page during a cashier invocation resolves unknown', async () => {
  const c = new AbortController()
  const pending = invokeWechatCashier({ invoke() {} }, invocation, c.signal)
  c.abort()
  assert.equal(await pending, 'unknown')
})

test('bridge readiness does not create a fake success and listeners are cleaned up', async () => {
  const oldWindow = globalThis.window
  const oldDocument = globalThis.document
  try {
    globalThis.window = {}
    globalThis.document = new EventTarget()
    const c = new AbortController()
    await assert.rejects(waitForWechatCashier(c.signal, 5), /尚未就绪/)
    const expected = { invoke() {} }
    const waiting = waitForWechatCashier(c.signal)
    globalThis.window.WeixinJSBridge = expected
    globalThis.document.dispatchEvent(new Event('WeixinJSBridgeReady'))
    assert.equal(await waiting, expected)
    assert.equal(await waitForWechatCashier(c.signal), expected)
  } finally {
    globalThis.window = oldWindow
    globalThis.document = oldDocument
  }
})

test('network deadline aborts an in-flight request, never returns a success', async () => {
  const c = new AbortController()
  await assert.rejects(withPaymentDeadline(c.signal, signal => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(Error('aborted')), { once: true })
  }), 5), /超时/)
  assert.equal(await withPaymentDeadline(c.signal, async () => 'server-response'), 'server-response')
  c.abort()
  await assert.rejects(withPaymentDeadline(c.signal, async () => 'never'), /离开/)
})
