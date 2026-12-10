import { useEffect, useRef, useState } from 'react'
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
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = dialog.current
    if (confirming && node && !node.open) node.showModal()
    else if (!confirming && node?.open) node.close()
    return () => { if (node?.open) node.close() }
  }, [confirming])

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

  if (notice) return <span role="status" className="flex items-center gap-1 text-sm text-teal-700"><CheckCircle2 size={16} aria-hidden="true" />{notice}</span>
  if (order.cancellationAllowed !== true && !confirming && !error) return null
  return (
    <>
      {order.cancellationAllowed === true && <button type="button" disabled={paymentBusy || busy} onClick={() => { setError(null); setConfirming(true) }}
        className="min-h-[44px] shrink-0 rounded-full border border-slate-300 bg-white px-4 text-[14px] font-medium text-slate-700 disabled:opacity-50">取消订单</button>}
      <dialog ref={dialog} aria-labelledby="cancel-order-title" aria-describedby="cancel-order-description"
        onCancel={(event) => { event.preventDefault(); if (!busy) { setConfirming(false); setError(null) } }}
        onClick={(event) => { if (event.target === event.currentTarget && !busy) { setConfirming(false); setError(null) } }}
        className="fixed inset-0 m-auto w-[calc(100%-48px)] max-w-[360px] rounded-2xl bg-white p-0 text-slate-900 shadow-xl backdrop:bg-black/45">
        <div className="p-6" aria-busy={busy}>
          <h2 id="cancel-order-title" className="text-center text-lg font-semibold">确认取消订单？</h2>
          <p id="cancel-order-description" className="mt-3 text-center text-sm leading-6 text-slate-500">
            取消后订单无法恢复。{order.snapshot.couponId ? '符合条件的消费券将退回。' : ''}
          </p>
          {error && <p role="alert" className="mt-3 text-sm text-rose-600">{error}</p>}
          <div className="mt-6 flex gap-3">
            <button type="button" autoFocus disabled={busy} onClick={() => { setConfirming(false); setError(null) }}
              className="min-h-[44px] flex-1 rounded-full bg-slate-100 text-sm font-semibold text-slate-700 disabled:opacity-50">保留订单</button>
            <button type="button" disabled={busy || paymentBusy || order.cancellationAllowed !== true} onClick={() => void runCancel()}
              className="flex min-h-[44px] flex-1 items-center justify-center gap-1 rounded-full bg-[#116d63] text-sm font-semibold text-white disabled:opacity-50">
              {busy ? <><LoaderCircle size={14} className="animate-spin" aria-hidden="true" />取消中</> : '确认取消'}
            </button>
          </div>
        </div>
      </dialog>
    </>
  )
}
