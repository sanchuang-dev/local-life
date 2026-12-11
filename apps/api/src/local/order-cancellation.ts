import { and, desc, eq, inArray } from 'drizzle-orm'
import {
  API_ERROR_CODES,
  localOrderCancelResponseSchema,
  type LocalOrderCancelResponse,
  type LocalOrderDetail,
  type LocalOrderStatus,
} from '@sanchuang-dev/local-life-contracts'
import type { ApiConfig } from '../config.js'
import type { AppDatabase } from '../db/client.js'
import {
  ledgerPaymentOrderLinks,
  localOrderOnlineCompletions,
  localOrderOnlineConflicts,
  localOrders,
  paymentIntents,
  paymentReviewExceptions,
} from '../db/schema.js'
import { executeMockPaymentAction } from '../payments/mock-channel.js'
import { closeAndVerifyWechatPayment } from '../wechat-pay/recovery-service.js'
import { releaseUnpaidOrderCoupon } from '../purchase-reward/coupon-recovery.js'
import { insertOrderEvent, readLocalOrderDetail } from './orders.js'
import {
  LocalError,
  insertAudit,
  nextUpdatedAt,
  type LocalActor,
  type LocalTransaction,
} from './shared.js'

/**
 * ORD-01 resident cancellation.
 *
 * A resident may withdraw an unfinished order, but "cancelled" must mean the
 * channel cannot later capture money for the same order/coupon:
 *
 * - no manual/online completion or linked receipt may exist;
 * - every live payment intent is FIRST settled through its trusted channel path:
 *   Mock uses the isolated cancel driver, WeChat uses PAY-11's signed query +
 *   close + post-close query. An unverified close, unknown funds or a paid result
 *   refuses the cancellation instead of pretending it finished;
 * - only then does one IMMEDIATE transaction move the order to `cancelled` and
 *   release the existing coupon reservation through the #213 routine.
 *
 * The channel calls deliberately happen outside that transaction: they are
 * network operations and PAY-03/PAY-11 own their own atomic persistence. The
 * final transaction re-reads every payment fact inside SQLite's write lock, so a
 * notification that wins the race either makes the order non-cancellable or the
 * cancellation commits first and PAY-03 preserves a later success as a review
 * exception (never a second completion).
 */
const RESIDENT_CANCELLABLE_ORDER_STATUSES: readonly LocalOrderStatus[] = [
  'registered',
  'processing',
  'pending_review',
]

type CancellationConfig = Pick<ApiConfig, 'paymentMockEnabled' | 'nodeEnv' | 'wechatPay'>

interface CancellationDeps {
  now?: Date
  fetcher?: typeof fetch
  /** Internal expiry trigger only; never read from an HTTP request. */
  expiryIntentId?: string
}

export interface ResidentCancellationResult {
  alreadyCancelled: boolean
  order: LocalOrderDetail
  cancellationAllowed: boolean
}

function isCancellableStatus(status: LocalOrderStatus): boolean {
  return RESIDENT_CANCELLABLE_ORDER_STATUSES.includes(status)
}

function requireOwnedOrder(
  db: AppDatabase,
  actor: LocalActor,
  orderId: string,
): typeof localOrders.$inferSelect {
  const order = db.select().from(localOrders)
    .where(eq(localOrders.id, orderId))
    .get()
  // Another resident's order is a 404, exactly like the read path.
  if (!order || order.residentUserId !== actor.userId) {
    throw new LocalError(404, API_ERROR_CODES.notFound, '订单不存在')
  }
  return order
}

/** Every intent must be in a trusted terminal unpaid state for a clean cancel. */
function assertNoLivePaymentIntent(
  tx: LocalTransaction,
  orderId: string,
): void {
  const live = tx.select({ id: paymentIntents.id, status: paymentIntents.status })
    .from(paymentIntents)
    .where(and(
      eq(paymentIntents.localOrderId, orderId),
      inArray(paymentIntents.status, ['pending', 'confirming']),
    ))
    .get()
  if (live) {
    throw new LocalError(
      409,
      API_ERROR_CODES.paymentOnlineCompletionConflict,
      `支付单 ${live.id}（${live.status}）结果尚未确认，不能取消订单`,
    )
  }
}

/**
 * Facts that prove money may already exist for this order. They block BOTH the
 * preflight and the final transaction; none of them is ever rewritten by a
 * cancellation.
 */
function assertNoConfirmedOrConflictingMoney(
  tx: LocalTransaction,
  orderId: string,
): void {
  const completion = tx.select({ id: localOrderOnlineCompletions.id })
    .from(localOrderOnlineCompletions)
    .where(eq(localOrderOnlineCompletions.localOrderId, orderId))
    .get()
  if (completion) {
    throw new LocalError(
      409,
      API_ERROR_CODES.paymentOnlineCompletionConflict,
      '订单已有在线交易完成事实，不能取消',
    )
  }

  const receipt = tx.select({ entryId: ledgerPaymentOrderLinks.entryId })
    .from(ledgerPaymentOrderLinks)
    .where(eq(ledgerPaymentOrderLinks.orderId, orderId))
    .get()
  if (receipt) {
    throw new LocalError(
      409,
      API_ERROR_CODES.paymentOnlineCompletionConflict,
      '订单已有实收关联记录，不能直接取消，请人工核对',
    )
  }

  const paid = tx.select({ id: paymentIntents.id })
    .from(paymentIntents)
    .where(and(
      eq(paymentIntents.localOrderId, orderId),
      eq(paymentIntents.status, 'paid'),
    ))
    .get()
  if (paid) {
    throw new LocalError(
      409,
      API_ERROR_CODES.paymentAlreadyPaid,
      '订单已有有效支付，不能取消',
    )
  }

  const conflict = tx.select({ kind: localOrderOnlineConflicts.kind })
    .from(localOrderOnlineConflicts)
    .where(and(
      eq(localOrderOnlineConflicts.localOrderId, orderId),
      eq(localOrderOnlineConflicts.status, 'open'),
    ))
    .get()
  if (conflict) {
    throw new LocalError(
      409,
      API_ERROR_CODES.paymentOnlineCompletionConflict,
      `订单存在待核对的支付异常（${conflict.kind}），不能直接取消`,
    )
  }

  const review = tx.select({ kind: paymentReviewExceptions.kind })
    .from(paymentReviewExceptions)
    .innerJoin(
      paymentIntents,
      eq(paymentReviewExceptions.paymentIntentId, paymentIntents.id),
    )
    .where(and(
      eq(paymentIntents.localOrderId, orderId),
      eq(paymentReviewExceptions.status, 'open'),
    ))
    .get()
  if (review) {
    throw new LocalError(
      409,
      API_ERROR_CODES.paymentOnlineCompletionConflict,
      `订单存在待复核的支付证据（${review.kind}），不能直接取消`,
    )
  }
}

function assertCancellationBoundary(
  tx: LocalTransaction,
  orderId: string,
  options: { allowLivePayment: boolean },
): void {
  assertNoConfirmedOrConflictingMoney(tx, orderId)
  if (!options.allowLivePayment) assertNoLivePaymentIntent(tx, orderId)
}

function paymentIntentIsSettleable(
  intent: typeof paymentIntents.$inferSelect,
  config: CancellationConfig,
): boolean {
  if (intent.status === 'paid') return false
  if (intent.status === 'closed' || intent.status === 'failed') return true
  if (intent.status !== 'pending' && intent.status !== 'confirming') return false
  if (intent.kind !== 'channel' || !intent.channel) return false
  if (intent.channel === 'mock') {
    // The isolated driver is unavailable in production or when disabled; without
    // it the server cannot prove the intent will not succeed later.
    return intent.simulated && config.paymentMockEnabled && config.nodeEnv !== 'production'
  }
  const runtime = config.wechatPay
  return Boolean(
    !intent.simulated &&
    runtime &&
    intent.merchantAppId === runtime.appId &&
    intent.merchantId === runtime.mchid,
  )
}

/**
 * Server-derived affordance for the resident detail page. It is intentionally
 * conservative: a live intent whose channel is not configured/closable makes the
 * order non-cancellable because the endpoint would have to refuse it anyway.
 */
function isResidentCancellationAllowed(
  db: AppDatabase,
  config: CancellationConfig,
  order: Pick<LocalOrderDetail, 'id' | 'status' | 'onlineCompletion' | 'onlineConflicts'>,
): boolean {
  if (!isCancellableStatus(order.status)) return false
  if (order.onlineCompletion !== null) return false
  if (order.onlineConflicts.some((conflict) => conflict.status === 'open')) return false

  const completion = db.select({ id: localOrderOnlineCompletions.id })
    .from(localOrderOnlineCompletions)
    .where(eq(localOrderOnlineCompletions.localOrderId, order.id))
    .get()
  if (completion) return false

  const receipt = db.select({ entryId: ledgerPaymentOrderLinks.entryId })
    .from(ledgerPaymentOrderLinks)
    .where(eq(ledgerPaymentOrderLinks.orderId, order.id))
    .get()
  if (receipt) return false

  const review = db.select({ id: paymentReviewExceptions.id })
    .from(paymentReviewExceptions)
    .innerJoin(
      paymentIntents,
      eq(paymentReviewExceptions.paymentIntentId, paymentIntents.id),
    )
    .where(and(
      eq(paymentIntents.localOrderId, order.id),
      eq(paymentReviewExceptions.status, 'open'),
    ))
    .get()
  if (review) return false

  const intents = db.select().from(paymentIntents)
    .where(eq(paymentIntents.localOrderId, order.id))
    .all()
  return intents.every((intent) => paymentIntentIsSettleable(intent, config))
}

/** Apply the read-only affordance to a resident detail payload. */
export function withResidentCancellationAvailability(
  db: AppDatabase,
  config: CancellationConfig,
  order: LocalOrderDetail,
): LocalOrderDetail {
  return {
    ...order,
    cancellationAllowed: isResidentCancellationAllowed(db, config, order),
  }
}

/**
 * Settle every live channel intent BEFORE the order transaction. Each intent
 * still goes through its channel's trusted state machine; this function never
 * edits payment status by hand.
 */
async function settleLivePaymentIntents(
  db: AppDatabase,
  config: CancellationConfig,
  orderId: string,
  deps: CancellationDeps,
): Promise<void> {
  const live = db.select().from(paymentIntents)
    .where(and(
      eq(paymentIntents.localOrderId, orderId),
      inArray(paymentIntents.status, ['pending', 'confirming']),
    ))
    .all()

  for (const intent of live) {
    if (deps.expiryIntentId && (intent.id !== deps.expiryIntentId || intent.expiresAt > (deps.now ?? new Date()))) {
      throw new LocalError(409, API_ERROR_CODES.conflict, '订单已有新的支付请求，不执行到期取消')
    }
    if (intent.channel === 'mock' && intent.simulated) {
      if (!config.paymentMockEnabled || config.nodeEnv === 'production') {
        throw new LocalError(
          503,
          API_ERROR_CODES.paymentChannelUnavailable,
          '模拟支付渠道未启用，无法确认关闭原支付单',
        )
      }
      // The isolated Mock channel is an in-process provider. A cancellation is a
      // trusted cancel result, not a client-side "paid succeeded" shortcut.
      executeMockPaymentAction(db, config, {
        paymentIntentId: intent.id,
        action: deps.expiryIntentId ? 'timeout' : 'cancel',
        source: 'query',
      }, deps.now ? { now: deps.now } : {})
      continue
    }

    if (intent.channel !== 'wechat_jsapi' || intent.simulated) {
      throw new LocalError(
        409,
        API_ERROR_CODES.paymentOnlineCompletionConflict,
        '存在无法核实关闭的支付单，不能取消订单',
      )
    }
    const runtime = config.wechatPay
    if (
      !runtime ||
      intent.merchantAppId !== runtime.appId ||
      intent.merchantId !== runtime.mchid
    ) {
      throw new LocalError(
        503,
        API_ERROR_CODES.paymentChannelUnavailable,
        '当前未配置该支付单的微信商户，无法确认关单结果',
      )
    }
    const result = await closeAndVerifyWechatPayment(db, runtime, intent.id, {
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.fetcher ? { fetcher: deps.fetcher } : {}),
    })
    if (result.outcome === 'paid') {
      throw new LocalError(
        409,
        API_ERROR_CODES.paymentAlreadyPaid,
        '支付渠道已确认付款，不能取消订单',
      )
    }
    if (result.outcome !== 'closed' && result.outcome !== 'failed') {
      throw new LocalError(
        409,
        API_ERROR_CODES.paymentOnlineCompletionConflict,
        '支付渠道关闭结果尚未确认，订单未取消，请稍后重试',
      )
    }
  }
}

/** Recheck system eligibility inside both preflight and final transactions. */
function assertExpiryCandidate(tx: LocalTransaction, orderId: string, intentId: string, now: Date): void {
  const order = tx.select().from(localOrders).where(eq(localOrders.id, orderId)).get()
  const intents = tx.select().from(paymentIntents).where(eq(paymentIntents.localOrderId, orderId))
    .orderBy(desc(paymentIntents.createdAt), desc(paymentIntents.id)).all()
  const latest = intents[0]
  // A staff-handled order has no agreed automatic deadline. A fresh payment
  // attempt also supersedes the old timer. Never close a new attempt.
  if (!order || order.recordSource !== 'resident' || order.status !== 'registered' ||
      !latest || latest.id !== intentId || latest.kind !== 'channel' || latest.expiresAt > now ||
      intents.some(intent => intent.status === 'paid' ||
        (intent.id !== intentId && ['pending', 'confirming'].includes(intent.status)))) {
    throw new LocalError(409, API_ERROR_CODES.conflict, '订单不符合到期取消条件')
  }
  assertCancellationBoundary(tx, orderId, { allowLivePayment: true })
}

/** Resident-initiated cancellation; preserves the original ownership boundary. */
export async function cancelResidentOrder(
  db: AppDatabase,
  config: CancellationConfig,
  actor: LocalActor,
  orderId: string,
  deps: CancellationDeps = {},
): Promise<ResidentCancellationResult> {
  // Only the system entry below can choose expiry attribution.
  return cancelOrder(db, config, actor, orderId, { ...deps, expiryIntentId: undefined })
}

/** Internal caller must first acquire the durable expiry claim. */
export async function cancelExpiredOrder(
  db: AppDatabase,
  config: CancellationConfig,
  orderId: string,
  intentId: string,
  now: Date,
): Promise<ResidentCancellationResult> {
  return cancelOrder(db, config, null, orderId, { now, expiryIntentId: intentId })
}

async function cancelOrder(
  db: AppDatabase,
  config: CancellationConfig,
  actor: LocalActor | null,
  orderId: string,
  deps: CancellationDeps,
): Promise<ResidentCancellationResult> {
  const now = deps.now ?? new Date()
  const expiry = actor === null
  const initial = actor ? requireOwnedOrder(db, actor, orderId)
    : db.select().from(localOrders).where(eq(localOrders.id, orderId)).get()
  if (!initial) throw new LocalError(404, API_ERROR_CODES.notFound, '订单不存在')
  if (initial.status === 'cancelled') {
    return {
      alreadyCancelled: true,
      order: readLocalOrderDetail(db, orderId),
      cancellationAllowed: false,
    }
  }
  if (!isCancellableStatus(initial.status)) {
    throw new LocalError(
      409,
      API_ERROR_CODES.conflict,
      '当前订单状态不可取消',
    )
  }

  // Refuse obvious money facts before making any outbound call; a replay after a
  // lost response is answered earlier by the `cancelled` branch.
  db.transaction((tx) => {
    if (expiry) assertExpiryCandidate(tx, orderId, deps.expiryIntentId!, now)
    else assertCancellationBoundary(tx, orderId, { allowLivePayment: true })
  })

  await settleLivePaymentIntents(db, config, orderId, deps)

  const created = db.transaction((tx): boolean => {
    const order = tx.select().from(localOrders)
      .where(eq(localOrders.id, orderId))
      .get()
    if (!order || (actor && order.residentUserId !== actor.userId)) {
      throw new LocalError(404, API_ERROR_CODES.notFound, '订单不存在')
    }
    if (order.status === 'cancelled') return false
    if (!isCancellableStatus(order.status)) {
      throw new LocalError(409, API_ERROR_CODES.conflict, '当前订单状态不可取消')
    }
    // A trusted notification can win the race between the channel calls and this
    // transaction. Re-check every money fact under SQLite's write lock.
    if (expiry) assertExpiryCandidate(tx, orderId, deps.expiryIntentId!, now)
    assertCancellationBoundary(tx, orderId, { allowLivePayment: false })

    const updatedAt = nextUpdatedAt(order.updatedAt, now)
    const updated = tx.update(localOrders)
      .set({ status: 'cancelled', updatedAt })
      .where(and(
        eq(localOrders.id, orderId),
        eq(localOrders.status, order.status),
        eq(localOrders.updatedAt, order.updatedAt),
      ))
      .run()
    if (updated.changes !== 1) {
      throw new LocalError(409, API_ERROR_CODES.conflict, '订单已被其他操作更新，请刷新后重试')
    }

    // The order is terminal in this same transaction, so the existing #213 rule
    // releases exactly one reservation and never mints/un-voids a coupon.
    const couponRelease = releaseUnpaidOrderCoupon(tx, orderId, now)
    insertOrderEvent(tx, {
      orderId,
      actorUserId: actor?.userId ?? null,
      actorStaffId: null,
      event: 'order.status_changed',
      fromStatus: order.status,
      toStatus: 'cancelled',
      note: expiry ? '支付到期，系统自动取消订单' : '居民主动取消订单',
      createdAt: now,
    })
    insertAudit(tx, actor?.userId ?? null, expiry ? 'local_order.cancelled_by_expiry' : 'local_order.cancelled_by_resident', orderId, now, {
      fromStatus: order.status,
      couponRelease,
    })
    return true
  }, { behavior: 'immediate' })

  return {
    alreadyCancelled: !created,
    order: readLocalOrderDetail(db, orderId),
    cancellationAllowed: false,
  }
}

/** Shared response projection; the route never invents a second payload shape. */
export function toCancellationResponse(
  result: ResidentCancellationResult,
): LocalOrderCancelResponse {
  return localOrderCancelResponseSchema.parse({
    cancelled: true,
    alreadyCancelled: result.alreadyCancelled,
    order: { ...result.order, cancellationAllowed: result.cancellationAllowed },
  })
}
