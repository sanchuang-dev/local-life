import { and, asc, eq, sql } from 'drizzle-orm'
import type { ApiConfig } from '../config.js'
import type { AppDatabase } from '../db/client.js'
import { auditLogs, localOrders, paymentIntents } from '../db/schema.js'
import { logEvent } from '../log.js'
import { cancelExpiredOrder } from './order-cancellation.js'
import { insertAudit, LocalError } from './shared.js'

const CLAIM_EVENT = 'local_order.expiry_attempt'
const FINALIZE_BLOCKED_EVENT = 'local_order.expiry_finalize_blocked'
const MAX_ATTEMPTS = 5
// Longer than PAY-11's worst-case three sequential HTTP timeouts (90 seconds).
const RETRY_MS = 5 * 60_000
const TICK_MS = 30_000

/** Existing immutable audit is also the durable retry claim; no separate queue. */
export async function runDueOrderExpiry(db: AppDatabase, config: ApiConfig, now = new Date()) {
  const result = { attempted: 0, cancelled: 0, deferred: 0 }
  if (!config.orderExpiryEnabled) return result
  const lastAttempt = sql<number>`COALESCE((SELECT MAX(a.created_at) FROM audit_logs a WHERE a.target_id = ${paymentIntents.id} AND a.event = ${CLAIM_EVENT}), 0)`
  const attemptCount = sql<number>`(SELECT COUNT(*) FROM audit_logs a WHERE a.target_id = ${paymentIntents.id} AND a.event = ${CLAIM_EVENT})`
  const rows = db.select({ id: paymentIntents.id, orderId: paymentIntents.localOrderId })
    .from(paymentIntents)
    .innerJoin(localOrders, eq(localOrders.id, paymentIntents.localOrderId))
    .where(and(eq(localOrders.recordSource, 'resident'), eq(localOrders.status, 'registered'),
      eq(paymentIntents.kind, 'channel'),
      sql`${paymentIntents.expiresAt} <= ${now.getTime()}`,
      // Terminal intent only if a previous scheduler attempt could have closed
      // it before crashing. A historical failed/closed payment is not a timer.
      sql`((${paymentIntents.status} IN ('pending','confirming') AND ${attemptCount} < ${MAX_ATTEMPTS}) OR
        (${paymentIntents.status} IN ('closed','failed') AND ${attemptCount} > 0 AND NOT EXISTS
          (SELECT 1 FROM audit_logs a WHERE a.target_id = ${paymentIntents.id} AND a.event = ${FINALIZE_BLOCKED_EVENT})))`,
      sql`NOT EXISTS (SELECT 1 FROM payment_intents newer WHERE newer.local_order_id = ${paymentIntents.localOrderId} AND (newer.created_at > ${paymentIntents.createdAt} OR (newer.created_at = ${paymentIntents.createdAt} AND newer.id > ${paymentIntents.id})))`,
      sql`${lastAttempt} <= ${now.getTime() - RETRY_MS}`,
    ))
    .orderBy(asc(lastAttempt), asc(paymentIntents.expiresAt), asc(paymentIntents.id)).limit(1).all()
  for (const row of rows) {
    // One candidate per tick keeps the persisted claim well within its lease.
    const claimed = db.transaction(tx => {
      const attempts = tx.select({createdAt:auditLogs.createdAt}).from(auditLogs)
        .where(and(eq(auditLogs.event, CLAIM_EVENT), eq(auditLogs.targetId,row.id)))
        .orderBy(asc(auditLogs.createdAt)).all()
      if ((attempts.at(-1)?.createdAt.getTime() ?? 0) > now.getTime() - RETRY_MS) return null
      const intent = tx.select({status:paymentIntents.status}).from(paymentIntents).where(eq(paymentIntents.id,row.id)).get()
      const terminal = intent?.status === 'closed' || intent?.status === 'failed'
      if (terminal) {
        if (!attempts.length || tx.select({id:auditLogs.id}).from(auditLogs)
          .where(and(eq(auditLogs.event,FINALIZE_BLOCKED_EVENT),eq(auditLogs.targetId,row.id))).get()) return null
      } else if (!intent || !['pending','confirming'].includes(intent.status) || attempts.length >= MAX_ATTEMPTS) return null
      // A known terminal channel needs no further provider call. Let it resume
      // even after the final network attempt was interrupted.
      insertAudit(tx, null, CLAIM_EVENT, row.id, now, {orderId:row.orderId,attempt:String(attempts.length+1),phase:terminal?'finalize':'channel'})
      return {terminal,attempt:attempts.length+1}
    }, {behavior:'immediate'})
    if (!claimed) continue
    result.attempted++
    try {
      const cancelled = await cancelExpiredOrder(db,config,row.orderId,row.id,now)
      if (!cancelled.alreadyCancelled) result.cancelled++
    } catch(error) {
      result.deferred++
      const code = error instanceof LocalError ? error.code : 'internal_error'
      db.transaction(tx => {
        insertAudit(tx, null, 'local_order.expiry_deferred', row.id, now, {orderId:row.orderId,code})
        if (claimed.terminal || claimed.attempt >= MAX_ATTEMPTS) {
          insertAudit(tx, null, claimed.terminal ? FINALIZE_BLOCKED_EVENT : 'local_order.expiry_parked', row.id, now, {orderId:row.orderId,code})
        }
      })
      logEvent('local_order.expiry_deferred',{orderId:row.orderId,intentId:row.id,code})
    }
  }
  return result
}

/** One in-flight tick per process; durable claims also protect across restart. */
export function startOrderExpiryScheduler(db: AppDatabase, config: ApiConfig, options: { intervalMs?: number; now?: () => Date } = {}) {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let active: Promise<void> | undefined
  const schedule = () => {
    if (stopped || !config.orderExpiryEnabled) return
    timer = setTimeout(() => {
      active = runDueOrderExpiry(db,config,options.now?.()).then(result => {
        if (result.attempted) logEvent('local_order.expiry_tick',result)
      }).catch(() => logEvent('local_order.expiry_tick_failed')).finally(() => {
        active = undefined
        schedule()
      })
    },options.intervalMs ?? TICK_MS)
    timer.unref()
  }
  schedule()
  return async () => {
    stopped = true
    if (timer) clearTimeout(timer)
    await active
  }
}
