import type { WechatJsapiInvocation } from '@sanchuang-dev/local-life-contracts'

export interface WechatCashierBridge {
  invoke(
    method: 'getBrandWCPayRequest',
    params: WechatJsapiInvocation,
    callback: (result: { err_msg?: string } | null | undefined) => void,
  ): void
}

export type CashierReturn = 'returned' | 'cancelled' | 'failed' | 'unknown'

function currentBridge(): WechatCashierBridge | undefined {
  return (window as Window & { WeixinJSBridge?: WechatCashierBridge }).WeixinJSBridge
}

/** Do not even create a payment intent if WeChat's native bridge is absent. */
export function waitForWechatCashier(signal: AbortSignal, timeoutMs = 5000): Promise<WechatCashierBridge> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new Error('已离开支付页面')); return }
    let timer: ReturnType<typeof setTimeout>
    const cleanup = () => {
      clearTimeout(timer)
      document.removeEventListener('WeixinJSBridgeReady', ready)
      signal.removeEventListener('abort', abort)
    }
    function ready() {
      const bridge = currentBridge()
      if (typeof bridge?.invoke !== 'function') return
      cleanup()
      resolve(bridge)
    }
    function abort() {
      cleanup()
      reject(new Error('已离开支付页面'))
    }
    timer = setTimeout(() => {
      cleanup()
      reject(new Error('微信收银台尚未就绪，请在微信内重新打开后再试。'))
    }, timeoutMs)
    document.addEventListener('WeixinJSBridgeReady', ready)
    signal.addEventListener('abort', abort, { once: true })
    ready()
  })
}

/** A browser callback is only a UX hint. It is NEVER a paid fact. */
export function invokeWechatCashier(
  bridge: WechatCashierBridge,
  invocation: WechatJsapiInvocation,
  signal: AbortSignal,
  timeoutMs = 120_000,
): Promise<CashierReturn> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve('unknown'); return }
    let finished = false
    const finish = (outcome: CashierReturn) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      resolve(outcome)
    }
    const abort = () => finish('unknown')
    const timer = setTimeout(abort, timeoutMs)
    signal.addEventListener('abort', abort, { once: true })
    try {
      // Official APIv3 merchant JSAPI: forward the six signed fields unchanged.
      bridge.invoke('getBrandWCPayRequest', invocation, (result) => {
        switch (result?.err_msg) {
          case 'get_brand_wcpay_request:ok': finish('returned'); break
          case 'get_brand_wcpay_request:cancel': finish('cancelled'); break
          case 'get_brand_wcpay_request:fail': finish('failed'); break
          default: finish('unknown')
        }
      })
    } catch {
      finish('unknown')
    }
  })
}

/** Bounded, abortable waiting between reads of the server-owned order. */
export function waitForPaymentRead(signal: AbortSignal, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(false); return }
    const finish = (elapsed: boolean) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      resolve(elapsed)
    }
    const abort = () => finish(false)
    const timer = setTimeout(() => finish(true), ms)
    signal.addEventListener('abort', abort, { once: true })
  })
}

/** Bound each HTTP step, not the time a user spends in the native cashier. */
export async function withPaymentDeadline<T>(
  parent: AbortSignal,
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs = 20_000,
): Promise<T> {
  const request = new AbortController()
  const abort = () => request.abort()
  if (parent.aborted) throw new Error('已离开支付页面')
  parent.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(abort, timeoutMs)
  try {
    const result = await operation(request.signal)
    if (request.signal.aborted) throw new Error('支付请求已中断')
    return result
  } catch (cause) {
    if (request.signal.aborted && !parent.aborted) {
      throw new Error('支付网络请求超时，请核对原订单状态后再试，不要重复付款。')
    }
    throw cause
  } finally {
    clearTimeout(timer)
    parent.removeEventListener('abort', abort)
  }
}
