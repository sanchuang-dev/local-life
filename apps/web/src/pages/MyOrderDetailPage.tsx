import { useRef, useState } from 'react'
import { Link, useParams } from 'react-router'
import { AlertTriangle, ArrowLeft, Clock, RefreshCw, Package, Store, ChevronDown } from 'lucide-react'
import type { LocalOrderDetail, LocalOrderEvent } from '@sanchuang-dev/local-life-contracts'
import {
  formatLocalDateTime,
  formatLocalPriceCents,
  localOrderStatusLabels,
} from '../components/life/localOrderLabels'
import { describeOrderAttribution } from '../components/life/localOrderAttribution'
import { localOrderAmountLines } from '../components/life/localOrderCoupon'
import { LocalOrderPaymentPanel } from '../components/life/LocalOrderPaymentPanel'
import { LocalOrderCancelPanel } from '../components/life/LocalOrderCancelPanel'
import { createOrderActionLock, type OrderAction, type OrderActionGate } from '../components/life/orderActionGate'
import { localOrderPaymentDisplay } from '../components/life/localOrderPayment'
import { useBackTarget } from '../hooks/useBackTarget'
import { useMyLocalOrder } from '../hooks/useLocalOrders'
import { useResidentAuth } from '../hooks/useResidentAuth'
import { buildResidentLoginHref } from '../components/auth/residentLogin'

const eventLabels: Record<LocalOrderEvent['event'], string> = {
  'order.registered': '登记订单',
  'order.created_on_behalf': '工作人员代录',
  'order.status_changed': '处理状态变更',
  'order.verified': '运营人工核验通过',
  'order.rejected': '未通过',
  'order.online_completed': '在线交易完成',
}

function OrderDetailBody({
  order, refreshOrder, applyOrder, actionGate,
}: {
  order: LocalOrderDetail
  refreshOrder: (signal?: AbortSignal) => Promise<LocalOrderDetail | null>
  applyOrder: (order: LocalOrderDetail) => void
  actionGate: OrderActionGate
}) {
  const display = localOrderPaymentDisplay(order)
  const [actionContainer, setActionContainer] = useState<HTMLDivElement | null>(null)
  const completed = order.status === 'online_completed'
  const terminal = order.status === 'cancelled' || order.status === 'rejected'
  const amountLines = localOrderAmountLines(order.snapshot, { completed })
  const amount = amountLines[2]!
  const label = completed ? '实付金额' : terminal ? '订单金额' : '应付金额'
  const description = display.kind === 'completed' ? display.description
    : display.kind === 'pending' ? '订单尚未支付。'
    : display.kind === 'confirming' ? display.description
    : order.status === 'cancelled' ? '这笔订单已取消。'
    : display.description
  const details = [
    { label: '订单编号', value: order.id },
    { label: '下单时间', value: formatLocalDateTime(order.createdAt) },
    { label: '来源活动', value: order.sourceActivity?.title },
    { label: '消费团', value: order.sourceActivity ? describeOrderAttribution(order) : null },
    { label: '订单备注', value: order.note },
  ].filter((row) => row.value)
  return (
    <>
      <section className="rounded-2xl bg-[#116d63] px-5 py-5 text-white">
        <p className="text-[23px] font-semibold tracking-tight">{display.label}</p>
        <p className="mt-1 text-[13px] leading-5 text-white/85">{description}</p>
        {order.statusNote && <p className="mt-2 break-words text-xs leading-5 text-white/80">{order.statusNote}</p>}
      </section>
      <section className="mt-3 rounded-2xl bg-white px-4 py-4">
        <div className="flex items-center gap-2 text-[14px] font-semibold text-slate-800">
          <Store size={17} className="text-[#116d63]" aria-hidden="true" />{order.community.name}
        </div>
        <div className="mt-4 flex gap-3">
          <div className="grid size-[76px] shrink-0 place-items-center rounded-xl bg-[#eef5f1] text-[#7ba99b]"><Package size={32} strokeWidth={1.5} aria-hidden="true" /></div>
          <div className="min-w-0 flex-1">
            <h2 className="break-words text-[15px] font-semibold leading-6 text-slate-900">{order.snapshot.productName}</h2>
            <p className="mt-1 text-xs text-slate-400">数量 × {order.snapshot.quantity}</p>
            <p className="mt-2 text-[17px] font-semibold tabular-nums text-slate-900">{formatLocalPriceCents(order.snapshot.unitPriceCents)}</p>
          </div>
        </div>
        <dl className="mt-4 space-y-3 border-t border-slate-100 pt-4 text-[13px]">
          {amountLines.slice(0, 2).map(line => <div key={line.label} className="flex justify-between gap-3"><dt className="text-slate-500">{line.label === '券抵扣' ? '消费券优惠' : '商品金额'}</dt><dd className={line.cents && line.label === '券抵扣' ? 'text-rose-600' : 'text-slate-700'}>{line.text}</dd></div>)}
          <div className="flex items-baseline justify-end gap-2 border-t border-slate-100 pt-3"><dt className="text-sm text-slate-600">{label}</dt><dd className="text-[24px] font-bold tabular-nums text-[#116d63]">{amount.text}</dd></div>
        </dl>
      </section>
      <LocalOrderPaymentPanel order={order} onRefresh={refreshOrder} actionGate={actionGate} commerce actionContainer={actionContainer} />
      <section className="mt-3 rounded-2xl bg-white p-4">
        <h2 className="text-sm font-semibold text-slate-800">订单信息</h2>
        <dl className="mt-3 space-y-3">
          {details.map(row => <div key={row.label} className="flex items-start justify-between gap-3 text-xs leading-5"><dt className="shrink-0 text-slate-400">{row.label}</dt><dd className="min-w-0 break-all text-right text-slate-600">{row.value}</dd></div>)}
        </dl>
        {order.verification && <p className="mt-3 text-xs leading-5 text-slate-500">工作人员已核验订单信息，不代表已付款。{order.verification.note}</p>}
        {order.events.length > 0 && <details className="mt-4 border-t border-slate-100 pt-3">
          <summary className="flex cursor-pointer list-none items-center justify-between text-xs text-slate-500">订单记录<ChevronDown size={15} aria-hidden="true" /></summary>
          <ol className="mt-3 space-y-3">{order.events.map(event => <li key={event.id} className="text-xs leading-5 text-slate-500"><p className="font-medium text-slate-700">{event.toStatus ? localOrderStatusLabels[event.toStatus] : eventLabels[event.event]}</p><p>{formatLocalDateTime(event.createdAt)}</p>{event.note && <p className="break-words">{event.note}</p>}</li>)}</ol>
        </details>}
      </section>
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-100 bg-white pb-[max(env(safe-area-inset-bottom),8px)] shadow-[0_-4px_16px_rgba(0,0,0,0.04)]">
        <div className="mx-auto flex min-h-[64px] max-w-[720px] items-center justify-end gap-2 px-4 py-2">
          <LocalOrderCancelPanel key={order.id} order={order} onRefresh={refreshOrder} onCancelled={applyOrder} actionGate={actionGate} />
          <div ref={setActionContainer} className="flex min-w-0 items-center gap-2 empty:hidden" />
          {order.cancellationAllowed !== true && <Link to="/life" className="shrink-0 rounded-full border border-[#116d63] px-4 py-3 text-[14px] font-medium text-[#116d63]">继续逛逛</Link>}
        </div>
      </div>
    </>
  )
}

/**
 * `/me/orders/:localOrderId` — one of the resident's own orders.
 *
 * Read-only facts plus two server-derived actions: the payment panel and the
 * ORD-01 cancellation panel. The cancel entrance appears only when the API says
 * the order is still cancellable; the action itself settles any live payment
 * intent before the order becomes cancelled. A 404 (including another resident's
 * order) is shown as "订单不存在或无权查看" instead of implying the order might
 * exist elsewhere.
 */
export function MyOrderDetailPage() {
  const { localOrderId } = useParams()
  const { backTo, backLabel } = useBackTarget('/me/orders', '返回我的订单')
  const auth = useResidentAuth()
  const { state, reload, refreshNow, applyOrder } = useMyLocalOrder({
    orderId: localOrderId ?? null,
    sessionKey: auth.session?.user.id ?? null,
    authLoading: auth.loading,
  })
  const actionLock = useRef(createOrderActionLock())
  const [active, setActive] = useState<OrderAction | null>(null)
  const actionGate: OrderActionGate = {
    active,
    acquire(action) {
      if (!actionLock.current.acquire(action)) return false
      setActive(action)
      return true
    },
    release(action) {
      if (actionLock.current.release(action)) setActive(null)
    },
  }

  return (
    <div className="px-3 pb-24 pt-2">
      <header className="relative mb-3 flex min-h-[44px] items-center justify-center">
        <Link to={backTo} aria-label={backLabel} className="absolute left-0 grid size-11 place-items-center text-slate-700"><ArrowLeft size={21} aria-hidden="true" /></Link>
        <h1 className="text-base font-semibold text-slate-900">订单详情</h1>
        {state.status === 'ready' && <button type="button" aria-label="刷新订单" onClick={reload} disabled={active !== null} className="absolute right-0 grid size-11 place-items-center text-slate-500 disabled:opacity-50"><RefreshCw size={17} aria-hidden="true" /></button>}
      </header>

      {state.status === 'loading' ? (
        <p
          role="status"
          aria-live="polite"
          className="mt-6 flex items-center justify-center gap-2 text-[12px] font-medium text-slate-500"
        >
          <Clock size={15} className="animate-pulse text-teal-600" aria-hidden="true" />
          正在读取订单详情…
        </p>
      ) : null}

      {state.status === 'unauthenticated' ? (
        <section className="mt-4 rounded-2xl border border-slate-100 bg-white p-4 shadow-sm">
          <p className="text-[14px] font-bold text-slate-800">登录后查看订单详情</p>
          <p className="mt-1 text-[12px] leading-5 text-slate-500">
            订单绑定居民账户，登录后才能读取这笔订单。
          </p>
          <Link
            to={buildResidentLoginHref(
              `/me/orders/${encodeURIComponent(localOrderId ?? '')}`,
              { activityId: null, inviteCode: null, inviteInvalid: false },
            )}
            className="mt-3 inline-flex min-h-[44px] items-center rounded-xl bg-teal-700 px-4 text-[13px] font-semibold text-white"
          >
            去登录
          </Link>
        </section>
      ) : null}

      {state.status === 'error' ? (
        <section
          role="alert"
          className="mt-4 rounded-2xl border border-rose-100 bg-white px-4 py-4 shadow-sm"
        >
          <p className="flex items-center gap-1.5 text-[13px] font-bold text-rose-700">
            <AlertTriangle size={15} className="shrink-0" aria-hidden="true" />
            {state.notFound ? '订单不存在或无权查看' : '订单详情读取失败'}
          </p>
          <p className="mt-1 break-words text-[12px] leading-5 text-slate-500">{state.message}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {state.notFound ? null : (
              <button
                type="button"
                onClick={reload}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-teal-700 px-4 text-[13px] font-semibold text-white"
              >
                <RefreshCw size={14} aria-hidden="true" />
                重新读取
              </button>
            )}
            <Link
              to="/me/orders"
              className="inline-flex min-h-[44px] items-center rounded-xl border border-slate-200 px-4 text-[13px] font-semibold text-slate-600"
            >
              返回我的订单
            </Link>
          </div>
        </section>
      ) : null}

      {state.status === 'ready' ? (
        <OrderDetailBody key={state.order.id} order={state.order} refreshOrder={refreshNow} applyOrder={applyOrder} actionGate={actionGate} />
      ) : null}
    </div>
  )
}
