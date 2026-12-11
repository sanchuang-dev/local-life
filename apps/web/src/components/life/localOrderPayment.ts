import { localOrderCancellationLabels } from '@sanchuang-dev/local-life-contracts'
import type {
  LocalOrderDetail,
  LocalOrderPaymentSummary,
  LocalOrderSummary,
  PaymentCapabilities,
} from '@sanchuang-dev/local-life-contracts'
import {
  localOrderStatusDescriptions,
  localOrderStatusLabels,
  localOrderStatusTone,
} from './localOrderLabels.ts'

type PaymentOrder = Pick<LocalOrderSummary, 'status' | 'snapshot' | 'payment' | 'cancellationReason' | 'expiryPending'>
type DetailOrder = Pick<LocalOrderDetail, 'status' | 'snapshot' | 'payment' | 'onlineCompletion'>

export type LocalOrderPaymentKind =
  | 'completed'
  | 'zero'
  | 'pending'
  | 'confirming'
  | 'failed'
  | 'closed'
  | 'manual'

export interface LocalOrderPaymentDisplay {
  kind: LocalOrderPaymentKind
  label: string
  tone: 'mint' | 'amber' | 'rose' | 'slate' | 'teal'
  description: string
  payment: LocalOrderPaymentSummary | null
}

const PAYABLE_STATUSES: ReadonlySet<string> = new Set([
  'registered',
  'processing',
  'pending_review',
])

/**
 * Presentation only. It never decides that a payment succeeded; completed is
 * derived from `online_completed` (the server's PAY-05 fact), and every other
 * state comes from the latest server-owned payment summary.
 */
export function localOrderPaymentDisplay(order: PaymentOrder): LocalOrderPaymentDisplay {
  if (order.status === 'online_completed') {
    const completion = (order as DetailOrder).onlineCompletion ?? null
    const payment = order.payment ?? null
    const description = completion?.kind === 'zero_amount'
      ? '已使用消费券兑换。'
      : (completion?.simulated || payment?.simulated)
        ? '模拟支付完成，未实际扣款。'
        : '订单交易已完成。'
    return {
      kind: 'completed',
      label: '交易完成',
      tone: 'mint',
      description,
      payment,
    }
  }

  if (order.status === 'verified') {
    return {
      kind: 'manual',
      label: localOrderStatusLabels.verified,
      tone: localOrderStatusTone('verified'),
      description: localOrderStatusDescriptions.verified,
      payment: order.payment ?? null,
    }
  }

  const payment = order.payment ?? null
  // A paid/confirming channel fact is never presented as an order completion
  // until the order itself is online_completed. Even if the order is cancelled,
  // this stays a pending/manual-review message rather than a success claim.
  if (order.expiryPending || payment?.status === 'confirming' || payment?.status === 'paid') {
    return {
      kind: 'confirming',
      label: '支付确认中',
      tone: 'amber',
      description:
        payment?.status === 'paid'
          ? '已收到付款，正在确认订单。请勿重复付款。'
          : order.expiryPending ? '支付已到期，等待渠道确认，请勿重复付款。' : '支付结果待确认，请勿重复付款。',
      payment,
    }
  }
  // A cancelled/rejected order's own terminal state is the label. Its intent may
  // be `failed` because the resident cancelled the payment, or `closed` because
  // the channel close was verified; neither means the *order* failed. Paid or
  // confirming money still wins above so the resident is warned not to pay again.
  if (order.status === 'cancelled' || order.status === 'rejected') {
    return {
      kind: 'manual',
      label: order.status === 'cancelled' && order.cancellationReason ? localOrderCancellationLabels[order.cancellationReason] : localOrderStatusLabels[order.status],
      tone: localOrderStatusTone(order.status),
      description: localOrderStatusDescriptions[order.status],
      payment,
    }
  }
  if (payment?.status === 'failed') {
    return {
      kind: 'failed',
      label: '支付失败',
      tone: 'rose',
      description: '支付未完成，请重试。',
      payment,
    }
  }
  if (payment?.status === 'closed') {
    return {
      kind: 'closed',
      label: '支付已关闭',
      tone: 'slate',
      description: '本次支付已关闭。',
      payment,
    }
  }

  if (PAYABLE_STATUSES.has(order.status) && order.snapshot.netPayableCents === 0) {
    // The server's zero-amount completion requires a full coupon snapshot. A
    // genuinely free product with no coupon is a manual follow-up, not a
    // channel/zero-payment action the resident can finish here.
    if (order.snapshot.couponDiscountCents <= 0) {
      return {
        kind: 'manual',
        label: '待处理',
        tone: 'slate',
        description: '商品应付金额为 ¥0.00，且没有全额消费券抵扣；无需在线支付，由工作人员跟进。',
        payment,
      }
    }
    return {
      kind: 'zero',
      label: '待兑换',
      tone: 'amber',
      description: '无需付款，请确认兑换。',
      payment,
    }
  }

  if (payment?.status === 'pending') {
    return {
      kind: 'pending',
      label: '待支付',
      tone: 'amber',
      description: '订单待付款。',
      payment,
    }
  }

  if (PAYABLE_STATUSES.has(order.status)) {
    return {
      kind: 'pending',
      label: '待支付',
      tone: 'amber',
      description: '订单待付款。',
      payment,
    }
  }

  return {
    kind: 'manual',
    label: localOrderStatusLabels[order.status],
    tone: localOrderStatusTone(order.status),
    description: localOrderStatusDescriptions[order.status],
    payment,
  }
}

export function paymentActionLabel(
  capabilities: PaymentCapabilities,
  amountCents: number,
  inWechat: boolean,
): { label: string; disabledReason: string | null } {
  if (capabilities.mockAvailable) {
    return { label: `模拟支付 ¥${(amountCents / 100).toFixed(2)}（测试环境）`, disabledReason: null }
  }
  if (capabilities.wechatJsapiAvailable) {
    if (!inWechat) {
      return { label: `微信支付 ¥${(amountCents / 100).toFixed(2)}`, disabledReason: '请在微信内打开后完成支付。' }
    }
    return { label: `微信支付 ¥${(amountCents / 100).toFixed(2)}`, disabledReason: null }
  }
  return {
    label: '支付暂不可用',
    disabledReason:
      capabilities.wechatUnavailableReason === 'not_configured'
        ? '暂不支持在线支付。'
        : '支付暂不可用，请稍后再试。',
  }
}

/** Does this browser look like WeChat? Used only for a user-facing guard. */
export function isWechatBrowser(userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent): boolean {
  return /MicroMessenger/i.test(userAgent)
}
