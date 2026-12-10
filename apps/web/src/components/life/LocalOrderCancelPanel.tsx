import { useState } from 'react'
import { AlertTriangle, CheckCircle2, LoaderCircle, XCircle } from 'lucide-react'
import type { LocalOrderDetail } from '@sanchuang-dev/local-life-contracts'
import { useResidentAuth } from '../../hooks/useResidentAuth'
import { cancelMyLocalOrder } from '../../services/localOrders'
import { describeLocalError, isLocalApiError } from '../../services/localApi'
import { reportResidentSessionExpired } from '../../services/residentSessionEvents'

/**
 * ORD-01 resident cancellation affordance.
 *
 * The entrance is server-derived (`cancellationAllowed`), the confirmation is an
 * in-page two-step action, and the final state is always the detail returned by
 * the server. The UI never marks an order cancelled locally, so a channel close
 * that cannot be verified leaves the real status visible instead of a fake
 * success.
 */
export function LocalOrderCancelPanel({
  order,
  onRefresh,
}: {
  order: LocalOrderDetail
  onRefresh: (signal?: AbortSignal) => Promise<LocalOrderDetail | null>
}) {
  const auth = useResidentAuth()
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const runCancel = async () => {
    if (busy || !auth.session) {
      if (!auth.session) reportResidentSessionExpired()
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await cancelMyLocalOrder(auth.session.csrfToken, order.id)
      setConfirming(false)
      setNotice(result.alreadyCancelled ? '该订单此前已取消。' : '订单已取消。')
      await onRefresh().catch(() => undefined)
    } catch (cause) {
      if (isLocalApiError(cause) && cause.status === 401) reportResidentSessionExpired()
      setError(describeLocalError(cause, '订单取消失败，请刷新后重试。'))
      await onRefresh().catch(() => undefined)
    } finally {
      setBusy(false)
    }
  }

  if (notice) {
    return (
      <section
        role="status"
        aria-live="polite"
        className="mt-4 rounded-2xl border border-teal-200 bg-[#eef7f2] px-3.5 py-3"
      >
        <p className="flex items-center gap-1.5 text-[13px] font-semibold text-[#225c4c]">
          <CheckCircle2 size={15} className="shrink-0" aria-hidden="true" />
          {notice}
        </p>
        <p className="mt-1 text-[11px] leading-5 text-[#52786c]">
          订单状态与消费券已按服务端结果更新；刷新页面仍会显示同样的状态。
        </p>
      </section>
    )
  }

  if (order.cancellationAllowed !== true) return null

  return (
    <section
      className="mt-4 rounded-2xl border border-rose-100 bg-white p-4 shadow-sm"
      aria-busy={busy}
    >
      <h2 className="text-[15px] font-semibold text-slate-800">取消订单</h2>
      {confirming ? (
        <>
          <p className="mt-2 flex items-start gap-1.5 rounded-xl bg-rose-50 px-3 py-2.5 text-[12px] leading-5 text-rose-700">
            <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>
              取消后不可恢复。若订单已有支付单，服务端会先向支付渠道确认关单；
              关单结果未确认或资金状态未知时，订单不会显示为已取消。
            </span>
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void runCancel()}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-4 text-[13px] font-semibold text-white disabled:opacity-60"
            >
              {busy ? (
                <>
                  <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />
                  正在核对并取消…
                </>
              ) : (
                '确认取消'
              )}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setConfirming(false)
                setError(null)
              }}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-xl border border-slate-200 px-4 text-[13px] font-semibold text-slate-600 disabled:opacity-60"
            >
              保留订单
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="mt-1 text-[12px] leading-5 text-slate-500">
            仅在订单尚未完成时可取消；支付单会先由服务端核对关单结果。
          </p>
          <button
            type="button"
            onClick={() => {
              setError(null)
              setConfirming(true)
            }}
            className="mt-3 inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border border-rose-200 px-4 text-[13px] font-semibold text-rose-600"
          >
            <XCircle size={15} aria-hidden="true" />
            取消订单
          </button>
        </>
      )}
      {error ? (
        <p role="alert" className="mt-2 break-words rounded-xl bg-rose-50 px-3 py-2 text-[11px] leading-5 text-rose-700">
          {error}
        </p>
      ) : null}
    </section>
  )
}
