import { localOrderCancellationLabels } from '@sanchuang-dev/local-life-contracts'
import type { LocalOrderSummary, LocalOrderDetail } from '@sanchuang-dev/local-life-contracts'

/** Staff presentation only; authorization is returned separately by the API. */
export function workbenchPaymentLabel(order: Pick<LocalOrderSummary, 'status' | 'payment' | 'cancellationReason' | 'expiryPending'> & Partial<Pick<LocalOrderDetail, 'onlineCompletion'>>): string {
  const payment = order.payment
  if (order.status === 'online_completed') {
    if (order.onlineCompletion?.kind === 'zero_amount' || payment?.channel === null) return '消费券兑换 · 无现金'
    if (order.onlineCompletion?.simulated || payment?.simulated) return '模拟交易 · 未扣款'
    return '线上交易完成'
  }
  if (order.expiryPending) return '支付到期 · 待确认'
  if (payment?.status === 'paid' || payment?.status === 'confirming') return payment.simulated ? '模拟支付确认中' : '支付确认中'
  if (payment?.status === 'pending') return payment.simulated ? '待模拟支付' : '待支付'
  if (payment?.status === 'failed') return '支付失败'
  if (payment?.status === 'closed') return '支付已关闭'
  return order.status === 'pending_review' ? '待人工核验' : '未发起在线支付'
}

/** A payment in flight takes precedence over the old manual workflow label. */
export function workbenchOrderStatus(order: Pick<LocalOrderSummary, 'status' | 'payment' | 'cancellationReason' | 'expiryPending'>) {
  if (order.status === 'online_completed') return { label: order.payment?.simulated ? '模拟交易' : order.payment?.channel === null ? '已兑换' : '交易完成', tone: 'mint' as const }
  if (order.expiryPending) return { label: '支付确认中', tone: 'amber' as const }
  if (order.status === 'cancelled' && order.cancellationReason && !['paid','confirming'].includes(order.payment?.status ?? '')) return { label: localOrderCancellationLabels[order.cancellationReason], tone: 'slate' as const }
  if (order.payment?.status === 'pending' && ['registered', 'processing', 'pending_review'].includes(order.status)) return { label: '待支付', tone: 'amber' as const }
  if (order.payment?.status === 'paid' || order.payment?.status === 'confirming') return { label: '支付确认中', tone: 'amber' as const }
  return null
}
