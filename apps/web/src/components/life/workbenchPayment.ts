import type { LocalOrderSummary, LocalOrderDetail } from '@sanchuang-dev/local-life-contracts'

/** Staff presentation only; authorization is returned separately by the API. */
export function workbenchPaymentLabel(order: Pick<LocalOrderSummary, 'status' | 'payment'> & Partial<Pick<LocalOrderDetail, 'onlineCompletion'>>): string {
  const payment = order.payment
  if (order.status === 'online_completed') {
    if (order.onlineCompletion?.kind === 'zero_amount' || payment?.channel === null) return '消费券兑换 · 无现金'
    if (order.onlineCompletion?.simulated || payment?.simulated) return '模拟交易 · 未扣款'
    return '线上交易完成'
  }
  if (payment?.status === 'paid' || payment?.status === 'confirming') return payment.simulated ? '模拟支付确认中' : '支付确认中'
  if (payment?.status === 'pending') return payment.simulated ? '待模拟支付' : '待支付'
  if (payment?.status === 'failed') return '支付失败'
  if (payment?.status === 'closed') return '支付已关闭'
  return '未发起在线支付'
}
