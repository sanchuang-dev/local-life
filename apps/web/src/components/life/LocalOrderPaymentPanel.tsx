import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  CheckCircle2,
  LoaderCircle,
  RefreshCw,
  Ticket,
} from 'lucide-react'
import type { LocalOrderDetail, MockPaymentAction } from '@sanchuang-dev/local-life-contracts'
import { usePaymentCapabilities } from '../../hooks/usePaymentCapabilities'
import { useResidentAuth } from '../../hooks/useResidentAuth'
import {
  completeMyZeroAmountOrder,
  createMyPaymentIntent,
  createMyWechatPrepay,
  executeMyMockPayment,
} from '../../services/localPayments'
import { describeLocalError, isLocalApiError, newIdempotencyKey } from '../../services/localApi'
import { reportResidentSessionExpired } from '../../services/residentSessionEvents'
import {
  isWechatBrowser,
  localOrderPaymentDisplay,
  paymentActionLabel,
} from './localOrderPayment'
import { formatLocalPriceCents } from './localOrderLabels'
import type { OrderActionGate } from './orderActionGate'
import { invokeWechatCashier, waitForWechatCashier, waitForPaymentRead, withPaymentDeadline } from './wechatCashier'

/**
 * Resident payment panel. It is intentionally a *state reader and action
 * launcher*: every displayed terminal state comes from the latest order/payment
 * facts returned by the API. A channel action only asks the server to confirm;
 * it never writes `paid` in React state.
 */
export function LocalOrderPaymentPanel(props: { order: LocalOrderDetail; onRefresh: (signal?: AbortSignal) => Promise<LocalOrderDetail | null>; actionGate?: OrderActionGate; commerce?: boolean; actionContainer?: HTMLElement | null }) {
  return <OrderPaymentPanel key={props.order.id} {...props} />
}

function OrderPaymentPanel({
  order,
  onRefresh,
  actionGate,
  commerce = false,
  actionContainer,
}: {
  order: LocalOrderDetail
  onRefresh: (signal?: AbortSignal) => Promise<LocalOrderDetail | null>
  actionGate?: OrderActionGate
  commerce?: boolean
  actionContainer?: HTMLElement | null
}) {
  const auth = useResidentAuth()
  const capabilities = usePaymentCapabilities()
  const [busy, setBusy] = useState<MockPaymentAction | 'zero' | 'wechat' | null>(null)
  const cancellationBusy = actionGate?.active === 'cancel'
  const [error, setError] = useState<string | null>(null)
  const attemptKey = useRef(newIdempotencyKey())
  const wechatAttempt = useRef({ terminalId: '', key: newIdempotencyKey() })
  const activeWechat = useRef<AbortController | null>(null)
  const refreshRef = useRef(onRefresh)
  const refreshController = useRef<AbortController | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [awaitingIntent, setAwaitingIntent] = useState<string | null>(null)
  useEffect(() => { refreshRef.current = onRefresh }, [onRefresh])
  useEffect(() => () => {
    activeWechat.current?.abort()
    refreshController.current?.abort()
  }, [])
  const serverDisplay = localOrderPaymentDisplay(order)
  const inWechat = isWechatBrowser()
  const orderPayable = ['registered', 'processing', 'pending_review'].includes(order.status)

  const waitingForChannel = awaitingIntent !== null && (order.payment?.intentId !== awaitingIntent ||
    (order.payment.status !== 'closed' && order.payment.status !== 'failed')) && order.status !== 'online_completed'
  // A pending intent can already have been submitted to the cashier. A local
  // wait is not a paid fact, but must not be rendered as an invitation to pay.
  const display = waitingForChannel && serverDisplay.kind === 'pending'
    ? { ...serverDisplay, kind: 'confirming' as const, label: '支付确认中', description: '请勿重复付款，可刷新支付状态。' }
    : serverDisplay
  const needsWechatRefresh = order.payment?.channel === 'wechat_jsapi' &&
    (order.payment.status === 'pending' || order.payment.status === 'confirming' || order.payment.status === 'paid')
  useEffect(() => {
    if (!needsWechatRefresh && !waitingForChannel) return
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || activeWechat.current || refreshController.current) return
      const controller = new AbortController()
      refreshController.current = controller
      void withPaymentDeadline(controller.signal, refreshRef.current).catch((cause) => {
        if (!controller.signal.aborted) setError(describeLocalError(cause, '暂时无法刷新支付状态。'))
      }).finally(() => {
        if (refreshController.current === controller) refreshController.current = null
      })
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [needsWechatRefresh, waitingForChannel])

  if (display.kind === 'manual') return null

  const refresh = async () => {
    if (refreshController.current || activeWechat.current) return
    const controller = new AbortController()
    refreshController.current = controller
    setError(null)
    try {
      await withPaymentDeadline(controller.signal, refreshRef.current)
    } catch (cause) {
      if (controller.signal.aborted) return
      if (isLocalApiError(cause) && cause.status === 401) {
        reportResidentSessionExpired()
      }
      setError(describeLocalError(cause, '暂时无法刷新支付状态，请稍后重试。'))
    } finally {
      if (refreshController.current === controller) refreshController.current = null
    }
  }

  const ensureIntent = async (): Promise<string | null> => {
    const existing = order.payment
    if (existing?.status === 'pending') return existing.intentId
    if (existing && (existing.status === 'confirming' || existing.status === 'paid')) {
      await refresh()
      return null
    }
    if (capabilities.state.status !== 'ready' || !capabilities.state.capabilities.mockAvailable) {
      setError('当前没有可用的模拟支付渠道。')
      return null
    }
    if (!auth.session) {
      setError('登录状态已失效，请重新登录后再支付。')
      reportResidentSessionExpired()
      return null
    }
    // A new key is only for a genuinely new intent. If the initial request lost
    // its response, the same ref key makes the retry idempotent.
    if (existing && (existing.status === 'failed' || existing.status === 'closed')) {
      attemptKey.current = newIdempotencyKey()
    }
    const created = await createMyPaymentIntent(auth.session.csrfToken, {
      localOrderId: order.id,
      channel: 'mock',
      idempotencyKey: attemptKey.current,
    })
    return created.intent.id
  }

  const runMockAction = async (action: MockPaymentAction) => {
    if (busy || (actionGate && !actionGate.acquire('payment'))) return
    setBusy(action)
    setError(null)
    try {
      if (!auth.session) {
        reportResidentSessionExpired()
        throw new Error('登录状态已失效，请重新登录后再支付。')
      }
      const intentId = await ensureIntent()
      if (!intentId) return
      await executeMyMockPayment(auth.session.csrfToken, intentId, action)
      if (action !== 'pending') attemptKey.current = newIdempotencyKey()
      await refresh()
    } catch (cause) {
      setError(describeLocalError(cause, '模拟支付操作失败，请刷新状态后重试。'))
      await refresh().catch(() => undefined)
    } finally {
      setBusy(null)
      actionGate?.release('payment')
    }
  }

  const runWechatPayment = async () => {
    if (activeWechat.current || busy || waitingForChannel || !orderPayable ||
        order.snapshot.netPayableCents <= 0 || !inWechat || !auth.session ||
        capabilities.state.status !== 'ready' || !capabilities.state.capabilities.wechatJsapiAvailable) return
    if (actionGate && !actionGate.acquire('payment')) return
    const controller = new AbortController()
    refreshController.current?.abort()
    activeWechat.current = controller
    const { signal } = controller
    const readOrder = () => withPaymentDeadline(signal, refreshRef.current)
    setBusy('wechat')
    setNotice(null)
    setError(null)
    const csrf = auth.session.csrfToken
    try {
      const bridge = await waitForWechatCashier(signal)
      // Re-read the owned order before any write; UI state can be stale after a
      // previous cashier session, another tab, or a lost HTTP response.
      const latest = await readOrder()
      if (signal.aborted) return
      if (!latest || latest.id !== order.id) throw new Error('无法确认最新订单，请刷新后再试。')
      if (!['registered', 'processing', 'pending_review'].includes(latest.status) ||
          latest.snapshot.netPayableCents <= 0) return
      const existing = latest.payment
      if (existing?.status === 'confirming' || existing?.status === 'paid') return
      if (existing?.status === 'pending' && existing.channel !== 'wechat_jsapi') {
        throw new Error('该订单已有其他渠道支付单，请先核对原支付结果。')
      }
      let intentId: string
      if (existing?.status === 'pending') {
        intentId = existing.intentId
      } else {
        const terminalId = existing?.intentId ?? ''
        if (wechatAttempt.current.terminalId !== terminalId) {
          wechatAttempt.current = { terminalId, key: newIdempotencyKey() }
        }
        const created = await withPaymentDeadline(signal, (requestSignal) => createMyPaymentIntent(csrf, {
          localOrderId: latest.id,
          channel: 'wechat_jsapi',
          idempotencyKey: wechatAttempt.current.key,
        }, requestSignal))
        if (signal.aborted) return
        if (created.intent.status !== 'pending' || created.intent.channel !== 'wechat_jsapi') {
          await readOrder()
          return
        }
        intentId = created.intent.id
      }
      const prepay = await withPaymentDeadline(signal, (requestSignal) => createMyWechatPrepay(csrf, intentId, requestSignal))
      if (signal.aborted) return
      if (prepay.paymentIntentId !== intentId || Date.parse(prepay.prepayExpiresAt) <= Date.now()) {
        throw new Error('预支付凭据已失效，请核对订单状态。')
      }
      // Prevent further cashier invocations on this mounted order if the
      // native result is uncertain. A new order can only follow trusted close/fail.
      setAwaitingIntent(intentId)
      const outcome = await invokeWechatCashier(bridge, prepay.invocation, signal)
      if (signal.aborted) return
      if (outcome === 'cancelled') {
        // A cancel callback is not proof of non-payment. Unlock only after an
        // owned order read still shows the same pending intent.
        setNotice('已关闭收银台，正在核对支付状态。')
      } else if (outcome === 'failed') {
        setNotice('支付结果待确认，请勿重复付款。')
      } else {
        setNotice('正在确认支付结果，请勿重复付款。')
      }
      // Only trusted order reads drive completion; no callback writes paid.
      for (const delay of [0, 1000, 2000, 4000]) {
        if (delay && !(await waitForPaymentRead(signal, delay))) break
        if (signal.aborted) break
        const fresh = await readOrder()
        if (signal.aborted) break
        if (fresh?.status === 'online_completed' ||
            (fresh?.payment?.intentId === intentId &&
              (fresh.payment.status === 'closed' || fresh.payment.status === 'failed'))) {
          setNotice(null)
          setAwaitingIntent(null)
          break
        }
        if (outcome === 'cancelled' && fresh?.payment?.intentId === intentId && fresh.payment.status === 'pending') {
          setAwaitingIntent(null)
          setNotice('已取消支付，可继续付款。')
          break
        }
      }
    } catch (cause) {
      if (!signal.aborted) {
        if (isLocalApiError(cause) && cause.status === 401) reportResidentSessionExpired()
        setError(describeLocalError(cause, '微信支付未能发起或结果未定，请核对订单后再试。'))
        await readOrder().catch(() => undefined)
      }
    } finally {
      if (activeWechat.current === controller) activeWechat.current = null
      if (!signal.aborted) setBusy(null)
      actionGate?.release('payment')
    }
  }

  const completeZero = async () => {
    if (busy || !auth.session || (actionGate && !actionGate.acquire('payment'))) return
    setBusy('zero')
    setError(null)
    try {
      await completeMyZeroAmountOrder(auth.session.csrfToken, order.id)
      await refresh()
    } catch (cause) {
      setError(describeLocalError(cause, '消费券兑换失败，请刷新后重试。'))
    } finally {
      setBusy(null)
      actionGate?.release('payment')
    }
  }

  const cap = capabilities.state.status === 'ready' ? capabilities.state.capabilities : null
  const action = cap
    ? paymentActionLabel(cap, order.snapshot.netPayableCents, inWechat)
    : { label: '支付能力读取中', disabledReason: null }
  const mockEnabled = cap?.mockAvailable === true
  const wechatUnavailable = cap !== null && !cap.mockAvailable && !cap.wechatJsapiAvailable
  const wechatEnabled = cap?.wechatJsapiAvailable === true && !mockEnabled
  const paymentButton = (button: ReactNode) => commerce && actionContainer ? createPortal(button, actionContainer) : button

  return (
    <section
      className={commerce ? "mt-2 rounded-xl px-2 py-1" : "mt-4 rounded-2xl border border-slate-100 bg-white p-4 shadow-sm"}
      aria-labelledby="local-payment-heading"
      aria-busy={busy !== null}
    >
      <div className={commerce ? "sr-only" : "flex items-start justify-between gap-2"}>
        <div className="min-w-0">
          <h2 id="local-payment-heading" className="text-[15px] font-semibold text-slate-800">
            订单支付
          </h2>
        </div>
        <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-500">
          {display.label}
        </span>
      </div>

      {display.kind === 'completed' && !commerce ? (
        <div className="mt-3 rounded-xl border border-teal-200 bg-[#eef7f2] px-3.5 py-3">
          <p className="flex items-center gap-1.5 text-[13px] font-semibold text-[#225c4c]">
            <CheckCircle2 size={15} className="shrink-0" aria-hidden="true" />
            交易已完成
          </p>
          <p className="mt-1 break-words text-[11px] leading-5 text-[#52786c]">
            {display.description}
          </p>
        </div>
      ) : null}

      {display.kind === 'zero' ? (
        <div className="mt-3">
          <div className={commerce ? "sr-only" : "rounded-xl bg-[#f4f8f6] px-3.5 py-3 text-[12px] leading-5 text-slate-600"}>
            <p className="flex items-center gap-1.5 font-semibold text-slate-700">
              <Ticket size={14} className="shrink-0 text-teal-700" aria-hidden="true" />
              {order.snapshot.couponDiscountCents > 0 ? '全额消费券抵扣' : '零元订单'}
            </p>
            <p className="mt-1">
              商品金额 {formatLocalPriceCents(order.snapshot.totalCents)} · 券抵扣{' '}
              {order.snapshot.couponDiscountCents > 0
                ? `-${formatLocalPriceCents(order.snapshot.couponDiscountCents)}`
                : '未使用'}{' '}
              · 实际支付 {formatLocalPriceCents(0)}
            </p>
          </div>
          {paymentButton(<button
            type="button"
            disabled={cancellationBusy || busy !== null || !auth.session}
            onClick={() => void completeZero()}
            className={commerce ? "flex min-h-[44px] items-center justify-center gap-1 rounded-full bg-[#116d63] px-4 text-[14px] font-semibold text-white disabled:opacity-60" : "mt-3 flex min-h-[48px] w-full items-center justify-center gap-1.5 rounded-xl bg-teal-700 text-[14px] font-semibold text-white disabled:opacity-60"}
          >
            {busy === 'zero' ? (
              <>
                <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
                正在完成兑换…
              </>
            ) : (
              order.snapshot.couponDiscountCents > 0 ? '使用消费券完成兑换' : '确认完成零元订单'
            )}
          </button>)}
        </div>
      ) : null}

      {display.kind === 'confirming' ? (
        <div className="mt-3 rounded-xl bg-[#fff7ec] px-3.5 py-3">
          <p className="break-words text-[12px] leading-5 text-[#8a6132]">
            {display.description}
          </p>
          <button
            type="button"
            disabled={cancellationBusy || busy !== null}
            onClick={() => void refresh()}
            className="mt-2 inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-[#d9b98e] bg-white px-3 text-[11px] font-semibold text-[#8a6132] disabled:opacity-60"
          >
            <RefreshCw size={12} aria-hidden="true" />
            刷新支付状态
          </button>
        </div>
      ) : null}

      {display.kind === 'pending' || display.kind === 'failed' || display.kind === 'closed' ? (
        <div className="mt-3">
          <div className={commerce ? "sr-only" : "rounded-xl bg-[#f4f8f6] px-3.5 py-3"}>
            <p className="text-[12px] font-semibold text-slate-700">
              实际应付 {formatLocalPriceCents(order.snapshot.netPayableCents)}
            </p>
            {display.kind !== 'pending' ? (
              <p className="mt-1 break-words text-[12px] leading-5 text-slate-500">{display.description}</p>
            ) : null}
          </div>

          {capabilities.state.status === 'loading' ? (
            <p role="status" className="mt-2 flex items-center gap-1.5 text-[11px] text-slate-500">
              <LoaderCircle size={13} className="animate-spin" aria-hidden="true" />
              正在加载支付方式…
            </p>
          ) : capabilities.state.status === 'error' ? (
            <div className="mt-2 rounded-xl bg-[#fff7ec] px-3 py-2.5" role="alert">
              <p className="text-[11px] leading-5 text-[#8a6132]">{capabilities.state.message}</p>
              <button
                type="button"
                onClick={capabilities.reload}
                className="mt-1 inline-flex min-h-[36px] items-center gap-1 rounded-full border border-[#d9b98e] px-3 text-[11px] font-semibold text-[#8a6132]"
              >
                <RefreshCw size={12} aria-hidden="true" />
                重试
              </button>
            </div>
          ) : wechatUnavailable ? (
            <p className="mt-2 rounded-xl border border-[#f2dcc0] bg-[#fff7ec] px-3 py-2.5 text-[11px] leading-5 text-[#8a6132]">
              {action.disabledReason ?? '支付服务暂未配置，当前仅能登记订单。'}
            </p>
          ) : !orderPayable ? (
            <p className="mt-2 text-[11px] leading-5 text-slate-500">
              此订单暂不可支付。
            </p>
          ) : (
            <>
              {paymentButton(<button
                type="button"
                disabled={
                  cancellationBusy || busy !== null ||
                  !auth.session ||
                  action.disabledReason !== null ||
                  waitingForChannel ||
                  (!mockEnabled && !wechatEnabled)
                }
                onClick={() => void (wechatEnabled ? runWechatPayment() : runMockAction('succeed'))}
                className={commerce ? "flex min-h-[44px] items-center justify-center gap-1 rounded-full bg-[#116d63] px-4 text-[14px] font-semibold text-white disabled:opacity-60" : "mt-3 flex min-h-[48px] w-full items-center justify-center gap-1.5 rounded-xl bg-teal-700 text-[14px] font-semibold text-white disabled:opacity-60"}
              >
                {busy === 'succeed' || busy === 'wechat' ? (
                  <>
                    <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
                    {busy === 'wechat' ? '正在处理…' : '正在确认支付结果…'}
                  </>
                ) : (
                  action.label
                )}
              </button>)}
              {action.disabledReason ? (
                <p className="mt-1.5 text-[10px] leading-4 text-[#a96b2f]">
                  {action.disabledReason}
                </p>
              ) : null}
              {mockEnabled && display.kind === 'pending' && display.payment?.status === 'pending' ? (
                <button
                  type="button"
                  disabled={cancellationBusy || busy !== null}
                  onClick={() => void runMockAction('cancel')}
                  className="mt-2 inline-flex min-h-[40px] w-full items-center justify-center rounded-xl border border-slate-200 text-[12px] font-semibold text-slate-600 disabled:opacity-60"
                >
                  取消本次模拟支付
                </button>
              ) : null}
            </>
          )}

          {mockEnabled && orderPayable && (display.kind === 'pending' || display.kind === 'failed' || display.kind === 'closed') ? (
            <details className="mt-3 rounded-xl border border-dashed border-slate-300 px-3 py-2">
              <summary className="cursor-pointer text-[11px] font-semibold text-slate-500">
                测试环境模拟支付结果
              </summary>
              <p className="mt-1 text-[10px] leading-4 text-slate-400">
                仅用于隔离 Mock 环境，所有动作仍由服务端 PAY-03 确认。
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {(['pending', 'fail', 'cancel', 'timeout'] as const).map((item) => {
                  const expired = display.payment?.expiresAt
                    ? Date.parse(display.payment.expiresAt) <= Date.now()
                    : false
                  return (
                    <button
                      key={item}
                      type="button"
                      disabled={cancellationBusy || busy !== null || (item === 'timeout' && !expired)}
                      onClick={() => void runMockAction(item)}
                      className="inline-flex min-h-[36px] items-center rounded-full border border-slate-200 bg-white px-2.5 text-[10px] font-semibold text-slate-600 disabled:opacity-40"
                    >
                      {item === 'pending'
                        ? '模拟待确认'
                        : item === 'fail'
                          ? '模拟失败'
                          : item === 'cancel'
                            ? '模拟取消'
                            : '模拟超时'}
                    </button>
                  )
                })}
              </div>
            </details>
          ) : null}
        </div>
      ) : null}

      {notice && display.kind === 'pending' ? (
        <p role="status" className="mt-3 break-words rounded-xl bg-amber-50 px-3 py-2.5 text-[12px] leading-5 text-amber-800">{notice}</p>
      ) : null}
      {(needsWechatRefresh || waitingForChannel) && display.kind !== 'confirming' && display.kind !== 'completed' ? (
        <button type="button" disabled={cancellationBusy || busy !== null} onClick={() => void refresh()}
          className="mt-2 flex min-h-[44px] w-full items-center justify-center gap-1 rounded-xl border border-slate-200 text-[13px] text-slate-700 disabled:opacity-60">
          <RefreshCw size={14} aria-hidden="true" /> 刷新支付状态
        </button>
      ) : null}

      {error ? (
        <p role="alert" className="mt-3 break-words rounded-xl bg-rose-50 px-3 py-2.5 text-[12px] leading-5 text-rose-700">
          {error}
        </p>
      ) : null}

    </section>
  )
}
