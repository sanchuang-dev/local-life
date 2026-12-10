import { useState } from 'react'
import { CheckCircle2, LoaderCircle } from 'lucide-react'
import { API_ERROR_CODES, type LocalOrderDetail } from '@sanchuang-dev/local-life-contracts'
import { useResidentAuth } from '../../hooks/useResidentAuth'
import { cancelMyLocalOrder } from '../../services/localOrders'
import { describeLocalError, isLocalApiError } from '../../services/localApi'
import { reportResidentSessionExpired } from '../../services/residentSessionEvents'
import type { OrderActionGate } from './orderActionGate'

export function LocalOrderCancelPanel({
  order, onRefresh, onCancelled, actionGate,
}: {
  order: LocalOrderDetail
  onRefresh: (signal?: AbortSignal) => Promise<LocalOrderDetail | null>
  onCancelled: (order: LocalOrderDetail) => void
  actionGate: OrderActionGate
}) {
  const auth = useResidentAuth()
  const [confirming, setConfirming] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const busy = actionGate.active === 'cancel'
  const paymentBusy = actionGate.active === 'payment'

  const runCancel = async () => {
    if (!auth.session) {
      reportResidentSessionExpired()
      return
    }
    if (!actionGate.acquire('cancel')) return
    setError(null)
    try {
      const result = await cancelMyLocalOrder(auth.session.csrfToken, order.id)
      onCancelled(result.order)
      setConfirming(false)
      setNotice('订单已取消')
    } catch (cause) {
      if (isLocalApiError(cause) && cause.status === 401) reportResidentSessionExpired()
      const code = isLocalApiError(cause) ? cause.code : null
      setError(code === API_ERROR_CODES.paymentAlreadyPaid
        ? '订单已付款，无法直接取消。'
        : code === API_ERROR_CODES.paymentOnlineCompletionConflict || code === API_ERROR_CODES.paymentChannelUnavailable
          ? '暂时无法确认付款状态，订单未取消，请稍后重试。'
          : describeLocalError(cause, '暂时无法取消，请稍后重试。'))
      await onRefresh().catch(() => undefined)
    } finally {
      actionGate.release('cancel')
    }
  }

  if (notice) return (
    <p role="status" className="mt-2 flex items-center justify-center gap-1 text-[13px] text-teal-700">
      <CheckCircle2 size={15} aria-hidden="true" />{notice}
    </p>
  )
  if (order.cancellationAllowed !== true && !error && !busy) return null

  return (
    <div className="mt-2" aria-busy={busy}>
      {order.cancellationAllowed === true && (confirming ? (
        <section className="rounded-2xl border border-slate-100 bg-white p-4 shadow-sm" aria-label="确认取消订单">
          <h2 className="text-center text-[15px] font-semibold text-slate-800">确认取消订单？</h2>
          <p className="mt-2 text-center text-[13px] leading-6 text-slate-500">
            取消后订单无法恢复。{order.snapshot.couponId ? '符合退回条件的优惠券将退回。' : ''}
          </p>
          <div className="mt-3 flex gap-2">
            <button type="button" disabled={busy} onClick={() => { setConfirming(false); setError(null) }}
              className="min-h-[44px] flex-1 rounded-xl border border-slate-200 text-[13px] font-semibold text-slate-600 disabled:opacity-60">保留订单</button>
            <button type="button" disabled={busy || paymentBusy} onClick={() => void runCancel()}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1 rounded-xl bg-rose-600 text-[13px] font-semibold text-white disabled:opacity-60">
              {busy ? <><LoaderCircle size={14} className="animate-spin" aria-hidden="true" />正在取消…</> : '确认取消'}
            </button>
          </div>
        </section>
      ) : (
        <button type="button" disabled={paymentBusy || busy} onClick={() => { setError(null); setConfirming(true) }}
          className="mx-auto block min-h-[44px] px-4 text-[13px] text-slate-500 underline-offset-4 hover:underline disabled:opacity-50">取消订单</button>
      ))}
      {error && <p role="alert" className="mt-2 break-words rounded-xl bg-rose-50 px-3 py-2 text-[12px] leading-5 text-rose-700">{error}</p>}
    </div>
  )
}
