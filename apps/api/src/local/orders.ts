import { randomUUID } from 'node:crypto'
import { and, asc, count, desc, eq, gte, inArray, isNotNull, lte, or, sql, type SQL } from 'drizzle-orm'
import {
  API_ERROR_CODES,
  LOCAL_ORDER_EVENT_SOURCE_TYPE,
  LOCAL_ORDER_STATUS_TRANSITIONS,
  localOrderCreateResponseSchema,
  localOrderDetailSchema,
  localOrderEventListResponseSchema,
  localOrderEventSchema,
  localOrderListResponseSchema,
  localOrderSummarySchema,
  localOrderTeamOptionListResponseSchema,
  type AdminLocalOrderListQuery,
  type CreateLocalOrderOnBehalfRequest,
  type CreateLocalOrderRequest,
  type LocalOrderCreateResponse,
  type LocalOrderDetail,
  type LocalOrderEvent,
  type LocalOrderEventListResponse,
  type LocalOrderListQuery,
  type LocalOrderListResponse,
  type LocalOrderStatus,
  type LocalOrderSummary,
  type LocalOrderTeamOptionListResponse,
  type LocalOrderTransitionStatus,
  type LocalOrderVerifyRequest,
  type UpdateLocalOrderStatusRequest,
} from '@sanchuang-dev/local-life-contracts'
import type { AppDatabase } from '../db/client.js'
import {
  activities,
  auditLogs,
  activityParticipations,
  activityTeams,
  communities,
  localOrderEvents,
  localOrderOnlineCompletions,
  localOrderOnlineConflicts,
  localOrders,
  paymentIntents,
  residentProfiles,
  staffAccounts,
  staffCommunityAssignments,
  users,
} from '../db/schema.js'
import { assertResidentOfConfirmedCommunity } from '../resident-community/service.js'
import {
  LocalError,
  assertCommunityAccess,
  assertExpectedUpdatedAt,
  combine,
  escapedLike,
  insertAudit,
  iso,
  mapConstraintError,
  nextUpdatedAt,
  scopeCommunityIds,
  type LocalActor,
  type LocalTransaction,
} from './shared.js'
import { requireProduct, type ProductRow } from './products.js'
import { readCouponForOrder, reserveCouponForOrder, redeemCouponForOrder } from '../purchase-reward/coupon-usage.js'
import { assertCouponStillReservedForOrder, releaseUnpaidOrderCoupon } from '../purchase-reward/coupon-recovery.js'
import { projectLocalOrderFacts } from '../ledger/service.js'
import { assertManualPaymentBoundary, isManualPaymentAllowed } from '../payments/service.js'

/* ------------------------------- Selections ------------------------------- */

const orderSelection = {
  id: localOrders.id,
  communityId: localOrders.communityId,
  communityName: communities.name,
  productId: localOrders.productId,
  residentUserId: localOrders.residentUserId,
  idempotencyKey: localOrders.idempotencyKey,
  status: localOrders.status,
  recordSource: localOrders.recordSource,
  productName: localOrders.productName,
  unitPriceCents: localOrders.unitPriceCents,
  quantity: localOrders.quantity,
  totalCents: localOrders.totalCents,
  couponDiscountCents: localOrders.couponDiscountCents,
  couponId: localOrders.couponId,
  note: localOrders.note,
  createdByStaffId: localOrders.createdByStaffId,
  attributedStaffId: localOrders.attributedStaffId,
  sourceActivityId: localOrders.sourceActivityId,
  sourceTeamId: localOrders.sourceTeamId,
  verifiedByUserId: localOrders.verifiedByUserId,
  verifiedAt: localOrders.verifiedAt,
  verificationNote: localOrders.verificationNote,
  createdAt: localOrders.createdAt,
  updatedAt: localOrders.updatedAt,
}

interface OrderRow {
  id: string
  communityId: string
  communityName: string
  productId: string
  residentUserId: string
  idempotencyKey: string
  status: LocalOrderStatus
  recordSource: 'resident' | 'staff_on_behalf'
  productName: string
  unitPriceCents: number
  quantity: number
  totalCents: number
  couponDiscountCents: number
  couponId: string | null
  note: string | null
  createdByStaffId: string | null
  attributedStaffId: string | null
  sourceActivityId: string | null
  sourceTeamId: string | null
  verifiedByUserId: string | null
  verifiedAt: Date | null
  verificationNote: string | null
  createdAt: Date
  updatedAt: Date
}

function orderQuery(db: AppDatabase) {
  return db
    .select(orderSelection)
    .from(localOrders)
    .innerJoin(communities, eq(localOrders.communityId, communities.id))
}

function findOrder(db: AppDatabase, orderId: string): OrderRow | undefined {
  return orderQuery(db).where(eq(localOrders.id, orderId)).get()
}

function requireOrder(db: AppDatabase, orderId: string): OrderRow {
  const row = findOrder(db, orderId)
  if (!row) throw new LocalError(404, API_ERROR_CODES.notFound, '订单不存在')
  return row
}

function findByIdempotencyKey(
  db: AppDatabase,
  communityId: string,
  residentUserId: string,
  idempotencyKey: string,
): OrderRow | undefined {
  return orderQuery(db)
    .where(
      and(
        eq(localOrders.communityId, communityId),
        eq(localOrders.residentUserId, residentUserId),
        eq(localOrders.idempotencyKey, idempotencyKey),
      ),
    )
    .get()
}

/* --------------------------------- Helpers -------------------------------- */

function userRefMap(db: AppDatabase, ids: Array<string | null | undefined>) {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))]
  const map = new Map<string, { id: string; displayName: string | null }>()
  if (unique.length === 0) return map
  for (const row of db
    .select({ id: users.id, displayName: users.displayName })
    .from(users)
    .where(inArray(users.id, unique))
    .all()) {
    map.set(row.id, row)
  }
  return map
}

function staffRefMap(db: AppDatabase, ids: Array<string | null | undefined>) {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))]
  const map = new Map<string, { id: string; displayName: string | null }>()
  if (unique.length === 0) return map
  for (const row of db
    .select({ id: staffAccounts.id, displayName: users.displayName })
    .from(staffAccounts)
    .leftJoin(users, eq(staffAccounts.userId, users.id))
    .where(inArray(staffAccounts.id, unique))
    .all()) {
    map.set(row.id, { id: row.id, displayName: row.displayName ?? null })
  }
  return map
}

function activityRefMap(db: AppDatabase, ids: Array<string | null | undefined>) {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))]
  const map = new Map<string, { id: string; title: string }>()
  if (unique.length === 0) return map
  for (const row of db
    .select({ id: activities.id, title: activities.title })
    .from(activities)
    .where(inArray(activities.id, unique))
    .all()) {
    map.set(row.id, row)
  }
  return map
}

interface RefMaps {
  users: ReturnType<typeof userRefMap>
  staff: ReturnType<typeof staffRefMap>
  activities: ReturnType<typeof activityRefMap>
  payments: Map<string, typeof paymentIntents.$inferSelect>
  cancellations: Map<string, 'resident' | 'expiry'>
  expiryClaims: Set<string>
}

function latestPaymentMap(
  db: AppDatabase,
  orderIds: string[],
): Map<string, typeof paymentIntents.$inferSelect> {
  const map = new Map<string, typeof paymentIntents.$inferSelect>()
  if (orderIds.length === 0) return map
  const rows = db.select().from(paymentIntents)
    .where(inArray(paymentIntents.localOrderId, orderIds))
    .orderBy(desc(paymentIntents.updatedAt), desc(paymentIntents.id))
    .all()
  for (const row of rows) {
    if (!map.has(row.localOrderId)) map.set(row.localOrderId, row)
  }
  return map
}

function refMaps(db: AppDatabase, rows: OrderRow[], events: Array<typeof localOrderEvents.$inferSelect> = []): RefMaps {
  const cancellations = new Map<string, 'resident' | 'expiry'>()
  const ids = rows.filter(row => row.status === 'cancelled').map(row => row.id)
  if (ids.length) {
    const audits = db.select({targetId:auditLogs.targetId,event:auditLogs.event}).from(auditLogs)
      .where(and(inArray(auditLogs.targetId,ids),inArray(auditLogs.event,['local_order.cancelled_by_resident','local_order.cancelled_by_expiry']))).all()
    for (const audit of audits) if (audit.targetId) cancellations.set(audit.targetId,audit.event === 'local_order.cancelled_by_expiry' ? 'expiry' : 'resident')
  }
  const payments = latestPaymentMap(db, rows.map(row => row.id))
  const expiryClaims = new Set<string>()
  const terminalIds = rows.filter(row => row.status === 'registered' && row.recordSource === 'resident')
    .map(row => payments.get(row.id))
    .filter(payment => payment && ['closed','failed'].includes(payment.status)).map(payment => payment!.id)
  if (terminalIds.length) {
    for (const audit of db.select({targetId:auditLogs.targetId}).from(auditLogs)
      .where(and(inArray(auditLogs.targetId,terminalIds),eq(auditLogs.event,'local_order.expiry_attempt'))).all()) {
      if (audit.targetId) expiryClaims.add(audit.targetId)
    }
  }
  return {
    cancellations,
    expiryClaims,
    users: userRefMap(db, [
      ...rows.map((row) => row.residentUserId),
      ...rows.map((row) => row.verifiedByUserId),
      ...events.map((row) => row.actorUserId),
    ]),
    staff: staffRefMap(db, [
      ...rows.map((row) => row.createdByStaffId),
      ...rows.map((row) => row.attributedStaffId),
      ...events.map((row) => row.actorStaffId),
    ]),
    activities: activityRefMap(db, rows.map((row) => row.sourceActivityId)),
    payments,
  }
}

function userRef(map: RefMaps['users'], id: string | null) {
  if (!id) return null
  return map.get(id) ?? { id, displayName: null }
}

function staffRef(map: RefMaps['staff'], id: string | null) {
  if (!id) return null
  return map.get(id) ?? { id, displayName: null }
}

function toEvent(
  row: typeof localOrderEvents.$inferSelect,
  maps: RefMaps,
): LocalOrderEvent {
  return localOrderEventSchema.parse({
    id: row.id,
    orderId: row.orderId,
    event: row.event,
    fromStatus: row.fromStatus,
    toStatus: row.toStatus,
    actor: userRef(maps.users, row.actorUserId),
    actorStaff: staffRef(maps.staff, row.actorStaffId),
    note: row.note,
    sourceType: row.sourceType,
    sourceId: row.sourceId,
    createdAt: iso(row.createdAt),
  })
}

function toSummary(row: OrderRow, maps: RefMaps): LocalOrderSummary {
  const latestPayment = maps.payments.get(row.id)
  const expiryPending = Boolean(latestPayment && latestPayment.expiresAt.getTime() <= Date.now() &&
    (['pending','confirming'].includes(latestPayment.status) || (row.status === 'registered' && maps.expiryClaims.has(latestPayment.id))))
  return localOrderSummarySchema.parse({
    id: row.id,
    community: { id: row.communityId, name: row.communityName },
    resident: userRef(maps.users, row.residentUserId) ?? {
      id: row.residentUserId,
      displayName: null,
    },
    snapshot: {
      productId: row.productId,
      productName: row.productName,
      unitPriceCents: row.unitPriceCents,
      quantity: row.quantity,
      totalCents: row.totalCents,
      couponId: row.couponId,
      couponDiscountCents: row.couponDiscountCents,
      netPayableCents: row.totalCents - row.couponDiscountCents,
    },
    status: row.status,
    cancellationReason: maps.cancellations.get(row.id) ?? null,
    expiryPending,
    recordSource: row.recordSource,
    createdByStaff: staffRef(maps.staff, row.createdByStaffId),
    attributedStaff: staffRef(maps.staff, row.attributedStaffId),
    sourceActivity:
      row.sourceActivityId === null
        ? null
        : maps.activities.get(row.sourceActivityId) ?? null,
    sourceTeam:
      row.sourceTeamId === null || row.sourceActivityId === null
        ? null
        : { id: row.sourceTeamId, activityId: row.sourceActivityId },
    note: row.note,
    payment: (() => {
      const payment = maps.payments.get(row.id)
      return payment
        ? {
            intentId: payment.id,
            status: payment.status,
            channel: payment.channel,
            simulated: payment.simulated,
            netPayableCents: payment.netPayableCents,
            expiresAt: iso(payment.expiresAt),
            failureMessage: payment.failureMessage,
            updatedAt: iso(payment.updatedAt),
          }
        : null
    })(),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  })
}

function eventRows(db: AppDatabase, orderId: string) {
  return db
    .select()
    .from(localOrderEvents)
    .where(eq(localOrderEvents.orderId, orderId))
    .orderBy(asc(localOrderEvents.createdAt), asc(localOrderEvents.id))
    .all()
}

function toDetail(row: OrderRow, db: AppDatabase): LocalOrderDetail {
  const events = eventRows(db, row.id)
  const maps = refMaps(db, [row], events)
  const lastNote = [...events].reverse().find((event) => event.note)?.note ?? null
  const profile = db.select({ phone: residentProfiles.contactPhone, address: residentProfiles.contactAddress })
    .from(residentProfiles)
    .where(eq(residentProfiles.userId, row.residentUserId))
    .get()
  const phone = profile?.phone ?? null
  const address = profile?.address ?? null
  // PAY-05: the online completion projection is read from its own immutable
  // table, never derived from `verified_*` (a manual fact check) or a receipt.
  const completion = db.select()
    .from(localOrderOnlineCompletions)
    .where(eq(localOrderOnlineCompletions.localOrderId, row.id))
    .get()
  const conflicts = db.select()
    .from(localOrderOnlineConflicts)
    .where(eq(localOrderOnlineConflicts.localOrderId, row.id))
    .orderBy(asc(localOrderOnlineConflicts.createdAt), asc(localOrderOnlineConflicts.id))
    .all()
  return localOrderDetailSchema.parse({
    ...toSummary(row, maps),
    residentContact: { phone, address },
    verification:
      row.status === 'verified' && row.verifiedAt
        ? {
            verifiedBy: userRef(maps.users, row.verifiedByUserId),
            verifiedAt: iso(row.verifiedAt),
            note: row.verificationNote ?? '人工核验',
          }
        : null,
    onlineCompletion: completion
      ? {
          paymentIntentId: completion.paymentIntentId,
          kind: completion.kind,
          simulated: completion.simulated,
          amountCents: completion.amountCents,
          discountCents: completion.discountCents,
          providerTransactionId: completion.providerTransactionId,
          completedAt: iso(completion.completedAt),
        }
      : null,
    onlineConflicts: conflicts.map((conflict) => ({
      id: conflict.id,
      kind: conflict.kind,
      status: conflict.status,
      createdAt: iso(conflict.createdAt),
      resolvedAt: conflict.resolvedAt ? iso(conflict.resolvedAt) : null,
    })),
    statusNote: row.status === 'verified' ? null : lastNote,
    events: events.map((event) => toEvent(event, maps)),
  })
}

function detailById(db: AppDatabase, orderId: string): LocalOrderDetail {
  return toDetail(requireOrder(db, orderId), db)
}

/**
 * Scoped order detail read for PAY-05 completion. The caller has already proven
 * access; this only assembles the shared DTO after the write transaction commits.
 */
export function readLocalOrderDetail(db: AppDatabase, orderId: string): LocalOrderDetail {
  return detailById(db, orderId)
}

/* ------------------------------- Audit / events --------------------------- */

/**
 * Append one timeline row. Exported for PAY-05 online completion, which writes
 * `order.online_completed` in the same transaction as the completion fact.
 */
export function insertOrderEvent(
  tx: LocalTransaction,
  input: {
    orderId: string
    actorUserId: string | null
    actorStaffId: string | null
    event: LocalOrderEvent['event']
    fromStatus?: LocalOrderStatus | null
    toStatus?: LocalOrderStatus | null
    note?: string | null
    createdAt: Date
  },
): void {
  tx.insert(localOrderEvents)
    .values({
      id: randomUUID(),
      orderId: input.orderId,
      actorUserId: input.actorUserId,
      actorStaffId: input.actorStaffId,
      event: input.event,
      fromStatus: input.fromStatus ?? null,
      toStatus: input.toStatus ?? null,
      note: input.note ?? null,
      // Stable consumption contract (#64): every event names its own domain and
      // the order id, so a consumer never has to join to find out what it is.
      sourceType: LOCAL_ORDER_EVENT_SOURCE_TYPE,
      sourceId: input.orderId,
      createdAt: input.createdAt,
    })
    .run()
}

/* ------------------------------- Registration ----------------------------- */

interface RegistrationInput {
  actor: LocalActor
  productId: string
  quantity: number
  note?: string
  sourceActivityId?: string
  sourceTeamId?: string
  couponId?: string
  idempotencyKey: string
  /** Present only on the staff on-behalf path; resolved server-side from the session. */
  onBehalfOf?: { residentUserId: string; staffId: string }
}

function matchesIntent(row: OrderRow, input: RegistrationInput): boolean {
  return (
    row.productId === input.productId &&
    row.quantity === input.quantity &&
    (row.note ?? null) === (input.note ?? null) &&
    (row.sourceActivityId ?? null) === (input.sourceActivityId ?? null) &&
    (row.sourceTeamId ?? null) === (input.sourceTeamId ?? null) &&
    (row.couponId ?? null) === (input.couponId ?? null)
  )
}

/**
 * Community-scoped write guard for local orders (#171 LL-IDENTITY-001).
 *
 * The authority is the resident's own confirmed binding, not the historical
 * `resident_community_assignments` row: that table records "a relation was
 * observed" (and the retired #123 login wrote it automatically), so treating it as
 * permission would let a login from an activity page order in a community the
 * resident never confirmed. `assertResidentOfConfirmedCommunity` throws the shared
 * `ResidentCommunityError` (403 not-bound / 403 conflict / 404 unknown community)
 * whose message names the confirmed community, and the route maps it to the
 * standard envelope.
 */
function assertResidentOfCommunity(
  db: AppDatabase,
  residentUserId: string,
  communityId: string,
): void {
  assertResidentOfConfirmedCommunity(db, residentUserId, communityId)
}

interface SourceAttribution {
  activityId: string | null
  teamId: string | null
}

/**
 * Validates the optional activity/team attribution of a **new** order (#207).
 *
 * - no activity -> no team; a bare team id is a client bug, not a default;
 * - the activity must exist, belong to the order's community, and still be
 *   participable (draft is invisible, paused/ended/past-`ends_at` is refused);
 * - a team must belong to that activity and the resident must have joined that
 *   exact team no later than the order's creation time. Another activity's team
 *   and another resident's team get the same message, so neither is enumerable;
 * - nothing is inferred: an activity without an explicit team yields an order
 *   that contributes to no team.
 *
 * The migration repeats the membership rule in a trigger against
 * `NEW.resident_user_id`, so a service bug cannot write a fabricated relation.
 */
function resolveSourceAttribution(
  db: AppDatabase,
  input: {
    communityId: string
    residentUserId: string
    sourceActivityId?: string
    sourceTeamId?: string
    now: Date
  },
): SourceAttribution {
  if (!input.sourceActivityId) {
    if (input.sourceTeamId) {
      throw new LocalError(
        400,
        API_ERROR_CODES.invalidRequest,
        '指定消费团时必须同时指定来源活动',
      )
    }
    return { activityId: null, teamId: null }
  }

  const activity = db
    .select({
      id: activities.id,
      communityId: activities.communityId,
      status: activities.status,
      endsAt: activities.endsAt,
      purchaseRewardPlanJson: activities.purchaseRewardPlanJson,
    })
    .from(activities)
    .where(eq(activities.id, input.sourceActivityId))
    .get()
  if (!activity) throw new LocalError(404, API_ERROR_CODES.notFound, '来源活动不存在')
  if (activity.communityId !== input.communityId) {
    throw new LocalError(400, API_ERROR_CODES.invalidRequest, '来源活动不属于该社区')
  }
  if (activity.status === 'draft') {
    throw new LocalError(404, API_ERROR_CODES.notFound, '来源活动不存在或尚未发布')
  }
  if (activity.status !== 'published' || input.now.getTime() > activity.endsAt.getTime()) {
    throw new LocalError(
      409,
      API_ERROR_CODES.activityUnavailable,
      '来源活动当前不可参与，无法登记归属',
    )
  }

  if (!input.sourceTeamId) return { activityId: activity.id, teamId: null }

  // Source-only orders remain compatible; a *consumption team* must belong
  // to an activity that actually promises a consumption reward.
  if (activity.purchaseRewardPlanJson === null) {
    throw new LocalError(
      409,
      API_ERROR_CODES.activityUnavailable,
      '来源活动未配置消费组团奖励，不能绑定消费团',
    )
  }

  const team = db
    .select({ id: activityTeams.id, activityId: activityTeams.activityId })
    .from(activityTeams)
    .where(eq(activityTeams.id, input.sourceTeamId))
    .get()
  const participation =
    team === undefined
      ? undefined
      : db
          .select({ joinedAt: activityParticipations.joinedAt })
          .from(activityParticipations)
          .where(
            and(
              eq(activityParticipations.teamId, team.id),
              eq(activityParticipations.userId, input.residentUserId),
            ),
          )
          .get()
  if (
    !team ||
    team.activityId !== activity.id ||
    !participation ||
    participation.joinedAt.getTime() > input.now.getTime()
  ) {
    throw new LocalError(
      400,
      API_ERROR_CODES.invalidRequest,
      '所选消费团不是本人已加入的该活动团队',
    )
  }
  return { activityId: activity.id, teamId: team.id }
}

/**
 * Registers (or, on an idempotency replay, returns) one local order.
 *
 * Security properties enforced here, not in the route:
 * - the resident comes from the session (or, for on-behalf recording, from a
 *   resident that is proven to belong to the product's community);
 * - the community comes from the product row, never from the body;
 * - the product name / unit price / total are read from `local_products` now and
 *   frozen into the order, so a client cannot influence money and a later price
 *   edit cannot rewrite history;
 * - an off-shelf product refuses *new* registrations;
 * - `(community, resident, idempotencyKey)` is UNIQUE, so a replay — including a
 *   concurrent one that lost the race at the storage layer — returns the existing
 *   order instead of writing a second row.
 */
function registerOrder(db: AppDatabase, input: RegistrationInput): LocalOrderCreateResponse {
  const product = requireProduct(db, input.productId)

  const residentUserId = input.onBehalfOf?.residentUserId ?? input.actor.userId
  const createdByStaffId = input.onBehalfOf?.staffId ?? null
  const recordSource = input.onBehalfOf ? 'staff_on_behalf' : 'resident'

  if (input.onBehalfOf) {
    // Only inside an assigned community, and only for an account that already
    // belongs to that community: no cross-community recording, no ghost residents.
    assertCommunityAccess(db, input.actor, product.communityId)
    const resident = db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, residentUserId))
      .get()
    if (!resident) {
      throw new LocalError(404, API_ERROR_CODES.notFound, '代录目标居民账户不存在')
    }
    assertResidentOfCommunity(db, residentUserId, product.communityId)
  } else {
    // Self-service: the resident must actually belong to the product's community.
    assertResidentOfCommunity(db, residentUserId, product.communityId)
  }

  if (input.sourceTeamId && !input.sourceActivityId) {
    throw new LocalError(
      400,
      API_ERROR_CODES.invalidRequest,
      '指定消费团时必须同时指定来源活动',
    )
  }

  const replay = findByIdempotencyKey(
    db,
    product.communityId,
    residentUserId,
    input.idempotencyKey,
  )
  if (replay) {
    if (!matchesIntent(replay, input)) {
      throw new LocalError(
        409,
        API_ERROR_CODES.orderIdempotencyConflict,
        '幂等键已用于另一笔内容不同的登记，请刷新后重试',
      )
    }
    return localOrderCreateResponseSchema.parse({
      created: false,
      order: detailById(db, replay.id),
    })
  }

  if (product.status !== 'on_shelf') {
    throw new LocalError(409, API_ERROR_CODES.productOffShelf, '该商品已下架，无法登记')
  }

  const now = new Date()
  // Validated only for a fresh write: a genuine replay must still return the
  // existing order even if the activity has ended in the meantime.
  const attribution = resolveSourceAttribution(db, {
    communityId: product.communityId,
    residentUserId,
    ...(input.sourceActivityId === undefined
      ? {}
      : { sourceActivityId: input.sourceActivityId }),
    ...(input.sourceTeamId === undefined ? {} : { sourceTeamId: input.sourceTeamId }),
    now,
  })

  const orderId = randomUUID()
  const grossCents = product.unitPriceCents * input.quantity
  try {
    db.transaction((tx) => {
      // The discount and the order are born under the SAME SQLite write lock.
      const discountCents = input.couponId
        ? readCouponForOrder(tx, {
            couponId: input.couponId,
            buyerUserId: residentUserId,
            communityId: product.communityId,
            grossCents,
            now,
          })
        : 0
      tx.insert(localOrders)
        .values({
          id: orderId,
          communityId: product.communityId,
          productId: product.id,
          residentUserId,
          idempotencyKey: input.idempotencyKey,
          status: 'registered',
          recordSource,
          // Frozen snapshot, computed server-side only.
          productName: product.name,
          unitPriceCents: product.unitPriceCents,
          quantity: input.quantity,
          totalCents: grossCents,
          couponId: input.couponId ?? null,
          couponDiscountCents: discountCents,
          note: input.note ?? null,
          createdByStaffId,
          attributedStaffId: createdByStaffId,
          sourceActivityId: attribution.activityId,
          sourceTeamId: attribution.teamId,
          verifiedByUserId: null,
          verifiedAt: null,
          verificationNote: null,
          createdAt: now,
          updatedAt: now,
        })
        .run()
      if (input.couponId) {
        reserveCouponForOrder(tx, input.couponId, orderId, residentUserId, now)
      }
      insertOrderEvent(tx, {
        orderId,
        actorUserId: input.actor.userId,
        actorStaffId: createdByStaffId,
        event: input.onBehalfOf ? 'order.created_on_behalf' : 'order.registered',
        toStatus: 'registered',
        createdAt: now,
      })
      insertAudit(
        tx,
        input.actor.userId,
        input.onBehalfOf ? 'local_order.created_on_behalf' : 'local_order.registered',
        orderId,
        now,
        {
          communityId: product.communityId,
          productId: product.id,
          residentUserId,
          quantity: String(input.quantity),
          totalCents: String(grossCents),
          couponDiscountCents: String(discountCents),
          netPayableCents: String(grossCents - discountCents),
          ...(input.couponId ? { couponId: input.couponId } : {}),
          ...(attribution.activityId ? { sourceActivityId: attribution.activityId } : {}),
          ...(attribution.teamId ? { sourceTeamId: attribution.teamId } : {}),
          ...(input.onBehalfOf ? { delegatedBy: 'staff', recordSource } : { recordSource }),
        },
      )
    }, { behavior: 'immediate' })
  } catch (error) {
    // A concurrent writer may have won the UNIQUE race: in that case the correct
    // answer is still "one order exists", not a 500.
    const winner = findByIdempotencyKey(
      db,
      product.communityId,
      residentUserId,
      input.idempotencyKey,
    )
    if (winner) {
      if (!matchesIntent(winner, input)) {
        throw new LocalError(
          409,
          API_ERROR_CODES.orderIdempotencyConflict,
          '幂等键已用于另一笔内容不同的登记，请刷新后重试',
        )
      }
      return localOrderCreateResponseSchema.parse({
        created: false,
        order: detailById(db, winner.id),
      })
    }
    mapConstraintError(error)
  }
  return localOrderCreateResponseSchema.parse({
    created: true,
    order: detailById(db, orderId),
  })
}

export function registerResidentOrder(
  db: AppDatabase,
  actor: LocalActor,
  body: CreateLocalOrderRequest,
): LocalOrderCreateResponse {
  return registerOrder(db, {
    actor,
    productId: body.productId,
    quantity: body.quantity,
    idempotencyKey: body.idempotencyKey,
    ...(body.note === undefined ? {} : { note: body.note }),
    ...(body.sourceActivityId === undefined ? {} : { sourceActivityId: body.sourceActivityId }),
    ...(body.sourceTeamId === undefined ? {} : { sourceTeamId: body.sourceTeamId }),
    ...(body.couponId === undefined ? {} : { couponId: body.couponId }),
  })
}

export function registerOrderOnBehalf(
  db: AppDatabase,
  actor: LocalActor,
  body: CreateLocalOrderOnBehalfRequest,
): LocalOrderCreateResponse {
  if (!actor.staffId) {
    throw new LocalError(401, API_ERROR_CODES.unauthorized, '请先登录管理后台')
  }
  return registerOrder(db, {
    actor,
    productId: body.productId,
    quantity: body.quantity,
    idempotencyKey: body.idempotencyKey,
    onBehalfOf: { residentUserId: body.residentUserId, staffId: actor.staffId },
    ...(body.note === undefined ? {} : { note: body.note }),
    ...(body.sourceActivityId === undefined ? {} : { sourceActivityId: body.sourceActivityId }),
    ...(body.sourceTeamId === undefined ? {} : { sourceTeamId: body.sourceTeamId }),
    ...(body.couponId === undefined ? {} : { couponId: body.couponId }),
  })
}

/* --------------------------------- Reads ---------------------------------- */

function listOrders(
  db: AppDatabase,
  conditions: SQL<unknown>[],
  query: LocalOrderListQuery,
): LocalOrderListResponse {
  const where = combine(conditions)
  const total =
    db.select({ value: count() }).from(localOrders).where(where).get()?.value ?? 0
  const rows = orderQuery(db)
    .where(where)
    .orderBy(desc(localOrders.updatedAt), desc(localOrders.createdAt))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize)
    .all()
  const maps = refMaps(db, rows)
  return localOrderListResponseSchema.parse({
    items: rows.map((row) => toSummary(row, maps)),
    total,
    page: query.page,
    pageSize: query.pageSize,
  })
}

/**
 * Read-only "teams I may attribute a new order to" for one product's community
 * (#207, consumed by PUR-004).
 *
 * Reads only the caller's own `activity_participations`: no roster, no invite
 * code, no other resident's row. Teams in a different community, in a draft /
 * paused / ended activity, or past `ends_at` are not offered, because an order
 * attributed to them would be refused by `resolveSourceAttribution` anyway.
 */
export function listMyTeamOptions(
  db: AppDatabase,
  actor: LocalActor,
  productId: string,
): LocalOrderTeamOptionListResponse {
  const product = requireProduct(db, productId)
  const now = new Date()
  const rows = db
    .select({
      activityId: activities.id,
      activityTitle: activities.title,
      teamId: activityTeams.id,
      teamStatus: activityTeams.status,
      joinedAt: activityParticipations.joinedAt,
    })
    .from(activityParticipations)
    .innerJoin(activityTeams, eq(activityParticipations.teamId, activityTeams.id))
    .innerJoin(activities, eq(activityParticipations.activityId, activities.id))
    .where(
      and(
        eq(activityParticipations.userId, actor.userId),
        eq(activities.communityId, product.communityId),
        eq(activities.status, 'published'),
        isNotNull(activities.purchaseRewardPlanJson),
        gte(activities.endsAt, now),
      ),
    )
    .orderBy(desc(activityParticipations.joinedAt))
    .all()
  return localOrderTeamOptionListResponseSchema.parse({
    items: rows.map((row) => ({
      activity: { id: row.activityId, title: row.activityTitle },
      team: { id: row.teamId, status: row.teamStatus },
      joinedAt: iso(row.joinedAt),
    })),
  })
}

/** A resident only ever reads their own orders; the filter is not negotiable. */
export function listMyOrders(
  db: AppDatabase,
  actor: LocalActor,
  query: LocalOrderListQuery,
): LocalOrderListResponse {
  const conditions: SQL<unknown>[] = [eq(localOrders.residentUserId, actor.userId)]
  if (query.status) conditions.push(eq(localOrders.status, query.status))
  if (query.communityId) conditions.push(eq(localOrders.communityId, query.communityId))
  if (query.productId) conditions.push(eq(localOrders.productId, query.productId))
  return listOrders(db, conditions, query)
}

export function getMyOrder(
  db: AppDatabase,
  actor: LocalActor,
  orderId: string,
): LocalOrderDetail {
  const row = requireOrder(db, orderId)
  if (row.residentUserId !== actor.userId) {
    // 404, not 403: another resident's order must not be enumerable.
    throw new LocalError(404, API_ERROR_CODES.notFound, '订单不存在')
  }
  return toDetail(row, db)
}

/**
 * Staff list. `grid_worker`/`operator` are limited to their assigned communities;
 * `admin` is unscoped. An empty assignment yields an empty page, not an error.
 */
export function listStaffOrders(
  db: AppDatabase,
  actor: LocalActor,
  query: LocalOrderListQuery,
): LocalOrderListResponse {
  const scope = scopeCommunityIds(db, actor)
  const conditions: SQL<unknown>[] = []
  if (scope !== null) {
    if (scope.length === 0) {
      return localOrderListResponseSchema.parse({
        items: [],
        total: 0,
        page: query.page,
        pageSize: query.pageSize,
      })
    }
    conditions.push(inArray(localOrders.communityId, scope))
  }
  if (query.communityId) {
    assertCommunityAccess(db, actor, query.communityId)
    conditions.push(eq(localOrders.communityId, query.communityId))
  }
  if (query.status) conditions.push(eq(localOrders.status, query.status))
  if (query.productId) conditions.push(eq(localOrders.productId, query.productId))
  if (query.residentUserId) conditions.push(eq(localOrders.residentUserId, query.residentUserId))
  if (query.keyword) {
    const pattern = escapedLike(query.keyword)
    conditions.push(
      or(
        sql`${localOrders.id} LIKE ${pattern} ESCAPE '\\'`,
        sql`${localOrders.productName} LIKE ${pattern} ESCAPE '\\'`,
        sql`${localOrders.note} LIKE ${pattern} ESCAPE '\\'`,
      )!,
    )
  }
  return listOrders(db, conditions, query)
}

function emptyOrderPage(query: LocalOrderListQuery): LocalOrderListResponse {
  return localOrderListResponseSchema.parse({
    items: [],
    total: 0,
    page: query.page,
    pageSize: query.pageSize,
  })
}

/**
 * PAY-08 (#283) payment-fact filters for the back-office list.
 *
 * Each condition is an `EXISTS` against the existing payment truth tables, so
 * SQLite does the filtering and paging; the API never loads the whole table to
 * filter in JS. `paymentMode` deliberately matches only orders that actually
 * have a payment intent: a manual-only (legacy) order is neither simulated nor
 * a real channel payment, and pretending otherwise would fabricate history.
 */
function adminPaymentConditions(query: AdminLocalOrderListQuery): SQL<unknown>[] {
  const conditions: SQL<unknown>[] = []
  if (query.merchantOrderNo) {
    conditions.push(
      sql`EXISTS (
        SELECT 1 FROM payment_intents pi
        WHERE pi.local_order_id = ${localOrders.id}
          AND pi.merchant_order_no = ${query.merchantOrderNo}
      )`,
    )
  }
  if (query.providerTransactionId) {
    conditions.push(
      sql`(
        EXISTS (
          SELECT 1 FROM payment_attempts pa
          JOIN payment_intents pi ON pa.payment_intent_id = pi.id
          WHERE pi.local_order_id = ${localOrders.id}
            AND pa.provider_transaction_id = ${query.providerTransactionId}
        )
        OR EXISTS (
          SELECT 1 FROM local_order_online_completions loc
          WHERE loc.local_order_id = ${localOrders.id}
            AND loc.provider_transaction_id = ${query.providerTransactionId}
        )
        -- F2: late-success / amount / merchant / channel / terminal conflicts
        -- carry the channel transaction id only in the review-exception table;
        -- such an order has no paid attempt, so it must still be findable.
        OR EXISTS (
          SELECT 1 FROM payment_review_exceptions pre
          JOIN payment_intents pi ON pre.payment_intent_id = pi.id
          WHERE pi.local_order_id = ${localOrders.id}
            AND pre.provider_transaction_id = ${query.providerTransactionId}
        )
      )`,
    )
  }
  if (query.paymentStatus) {
    conditions.push(
      sql`EXISTS (
        SELECT 1 FROM payment_intents pi
        WHERE pi.local_order_id = ${localOrders.id}
          AND pi.status = ${query.paymentStatus}
      )`,
    )
  }
  if (query.paymentChannel) {
    conditions.push(
      sql`EXISTS (
        SELECT 1 FROM payment_intents pi
        WHERE pi.local_order_id = ${localOrders.id}
          AND pi.channel = ${query.paymentChannel}
      )`,
    )
  }
  if (query.paymentMode === 'simulated') {
    conditions.push(
      sql`EXISTS (
        SELECT 1 FROM payment_intents pi
        WHERE pi.local_order_id = ${localOrders.id}
          AND pi.simulated = 1
      )`,
    )
  } else if (query.paymentMode === 'real') {
    conditions.push(
      sql`EXISTS (
        SELECT 1 FROM payment_intents pi
        WHERE pi.local_order_id = ${localOrders.id}
          AND pi.simulated = 0
          AND pi.channel IS NOT NULL
      )`,
    )
  }
  return conditions
}

/**
 * Back-office list (#283). Identical community scoping to `listStaffOrders`
 * plus the payment-fact filters above; the response stays the shared
 * `localOrderListResponseSchema` whose items already carry the latest payment
 * intent summary. No payment data is returned for a community the caller
 * cannot access, and an operator with no assignment gets an empty page.
 */
export function listAdminOrders(
  db: AppDatabase,
  actor: LocalActor,
  query: AdminLocalOrderListQuery,
): LocalOrderListResponse {
  const scope = scopeCommunityIds(db, actor)
  const conditions: SQL<unknown>[] = []
  if (scope !== null) {
    if (scope.length === 0) return emptyOrderPage(query)
    conditions.push(inArray(localOrders.communityId, scope))
  }
  if (query.communityId) {
    assertCommunityAccess(db, actor, query.communityId)
    conditions.push(eq(localOrders.communityId, query.communityId))
  }
  if (query.orderId) conditions.push(eq(localOrders.id, query.orderId))
  if (query.status) conditions.push(eq(localOrders.status, query.status))
  if (query.productId) conditions.push(eq(localOrders.productId, query.productId))
  if (query.residentUserId) conditions.push(eq(localOrders.residentUserId, query.residentUserId))
  if (query.keyword) {
    const pattern = escapedLike(query.keyword)
    conditions.push(
      or(
        sql`${localOrders.id} LIKE ${pattern} ESCAPE '\\'`,
        sql`${localOrders.productName} LIKE ${pattern} ESCAPE '\\'`,
        sql`${localOrders.note} LIKE ${pattern} ESCAPE '\\'`,
      )!,
    )
  }
  if (query.createdFrom) {
    conditions.push(gte(localOrders.createdAt, new Date(query.createdFrom)))
  }
  if (query.createdTo) {
    conditions.push(lte(localOrders.createdAt, new Date(query.createdTo)))
  }
  conditions.push(...adminPaymentConditions(query))
  return listOrders(db, conditions, query)
}

export function getStaffOrder(
  db: AppDatabase,
  actor: LocalActor,
  orderId: string,
): LocalOrderDetail {
  const row = requireOrder(db, orderId)
  assertCommunityAccess(db, actor, row.communityId)
  return localOrderDetailSchema.parse({
    ...toDetail(row, db),
    manualPaymentAllowed: isManualPaymentAllowed(db, orderId),
  })
}

export function listOrderEvents(
  db: AppDatabase,
  actor: LocalActor,
  orderId: string,
): LocalOrderEventListResponse {
  const row = requireOrder(db, orderId)
  assertCommunityAccess(db, actor, row.communityId)
  const events = eventRows(db, orderId)
  const maps = refMaps(db, [row], events)
  return localOrderEventListResponseSchema.parse({
    items: events.map((event) => toEvent(event, maps)),
  })
}

/* -------------------------------- Writes ---------------------------------- */

/**
 * Moves an order along the frozen state machine. `verified` is rejected here:
 * only the operations verification endpoint may produce it.
 */
export function updateOrderStatus(
  db: AppDatabase,
  actor: LocalActor,
  orderId: string,
  body: UpdateLocalOrderStatusRequest,
): LocalOrderDetail {
  const row = requireOrder(db, orderId)
  assertCommunityAccess(db, actor, row.communityId)
  if (row.status === 'verified') {
    throw new LocalError(
      409,
      API_ERROR_CODES.orderAlreadyVerified,
      '订单已完成人工核验，不能再变更状态',
    )
  }
  if (row.status === 'online_completed') {
    throw new LocalError(
      409,
      API_ERROR_CODES.paymentOnlineCompletionConflict,
      '订单已在线完成，不能再变更状态',
    )
  }
  const next = body.status as LocalOrderTransitionStatus
  if (!LOCAL_ORDER_STATUS_TRANSITIONS[row.status].includes(next)) {
    throw new LocalError(409, API_ERROR_CODES.conflict, '当前状态不允许该流转')
  }
  if (next === 'rejected' && !body.note) {
    throw new LocalError(400, API_ERROR_CODES.invalidRequest, '拒绝登记必须填写原因')
  }
  assertExpectedUpdatedAt(row.updatedAt, body.expectedUpdatedAt)

  const now = new Date()
  const updatedAt = nextUpdatedAt(row.updatedAt, now)
  try {
    db.transaction((tx) => {
      const result = tx
        .update(localOrders)
        .set({ status: next, updatedAt })
        .where(
          and(
            eq(localOrders.id, orderId),
            eq(localOrders.status, row.status),
            eq(localOrders.updatedAt, row.updatedAt),
          ),
        )
        .run()
      if (result.changes !== 1) {
        throw new LocalError(409, API_ERROR_CODES.conflict, '订单已被其他操作更新，请刷新后重试')
      }
      let couponRelease: 'not_applicable' | 'released' | 'none' | 'void' | 'deferred' =
        'not_applicable'
      if (next === 'cancelled' || next === 'rejected') {
        // Terminal unpaid orders release exactly one reservation, but never
        // delete the original coupon/order snapshot or mint a second coupon.
        // PAY-05: if a trusted payment intent is still live or already paid, the
        // release is deferred instead of handing the coupon to another order while
        // the channel may still capture money (or already did).
        couponRelease = releaseUnpaidOrderCoupon(tx, orderId, now)
      }
      insertOrderEvent(tx, {
        orderId,
        actorUserId: actor.userId,
        actorStaffId: actor.staffId,
        event: next === 'rejected' ? 'order.rejected' : 'order.status_changed',
        fromStatus: row.status,
        toStatus: next,
        note: body.note ?? null,
        createdAt: now,
      })
      insertAudit(
        tx,
        actor.userId,
        next === 'rejected' ? 'local_order.rejected' : 'local_order.status_changed',
        orderId,
        now,
        { fromStatus: row.status, toStatus: next, couponRelease },
      )
    }, { behavior: 'immediate' })
  } catch (error) {
    mapConstraintError(error)
  }
  return detailById(db, orderId)
}

/**
 * Verification access is slightly narrower than ordinary staff reads:
 *
 * - admin: all communities;
 * - operator: any community in `staff_community_assignments`;
 * - grid worker: ONLY the community where they are the current
 *   `grid_territory` owner, re-read from SQLite on every write. A stale session
 *   that still lists an old community therefore cannot verify its orders.
 */
function assertVerificationCommunityAccess(
  db: AppDatabase,
  actor: LocalActor,
  communityId: string,
): void {
  if (actor.role !== 'grid_worker') {
    assertCommunityAccess(db, actor, communityId)
    return
  }
  if (!actor.staffId) {
    throw new LocalError(403, API_ERROR_CODES.forbidden, '无权核验该片区订单')
  }
  const current = db.select({ staffAccountId: staffCommunityAssignments.staffAccountId })
    .from(staffCommunityAssignments)
    .innerJoin(staffAccounts, eq(staffAccounts.id, staffCommunityAssignments.staffAccountId))
    .where(and(
      eq(staffCommunityAssignments.staffAccountId, actor.staffId),
      eq(staffCommunityAssignments.communityId, communityId),
      eq(staffCommunityAssignments.assignmentKind, 'grid_territory'),
      eq(staffAccounts.status, 'active'),
    ))
    .get()
  if (!current) {
    throw new LocalError(403, API_ERROR_CODES.forbidden, '当前账号不是该片区的经营网格员')
  }
}

/**
 * Operations manual verification. `verified` records that a human checked the
 * facts; it never means paid or activated, which is why no such field exists.
 *
 * Re-verifying an already verified order is an explicit 409
 * `order_already_verified` rather than a silent no-op: two "successes" on the
 * same order would read like two fulfilled deals.
 */
export function verifyOrder(
  db: AppDatabase,
  actor: LocalActor,
  orderId: string,
  body: LocalOrderVerifyRequest,
): LocalOrderDetail {
  const row = requireOrder(db, orderId)
  assertVerificationCommunityAccess(db, actor, row.communityId)
  if (row.status === 'verified') {
    throw new LocalError(
      409,
      API_ERROR_CODES.orderAlreadyVerified,
      '订单已核验，请勿重复核验',
    )
  }
  if (row.status === 'online_completed') {
    throw new LocalError(
      409,
      API_ERROR_CODES.paymentOnlineCompletionConflict,
      '订单已在线完成，不能再用人工核验改变终态',
    )
  }
  if (row.status !== 'pending_review') {
    throw new LocalError(409, API_ERROR_CODES.conflict, '只有待核验订单可以核验')
  }
  assertExpectedUpdatedAt(row.updatedAt, body.expectedUpdatedAt)

  const now = new Date()
  const updatedAt = nextUpdatedAt(row.updatedAt, now)
  const target: LocalOrderStatus = body.decision === 'verify' ? 'verified' : 'rejected'
  try {
    db.transaction((tx) => {
      // R1: the manual "verified" fact may only be written when the server can
      // prove no online money exists or is in flight. The check lives beside the
      // write inside this BEGIN IMMEDIATE transaction so a concurrent trusted
      // confirmation cannot interleave. Rejecting is not a payment assertion and
      // keeps its existing deferred-coupon protection.
      if (body.decision === 'verify') {
        assertManualPaymentBoundary(tx, orderId)
      }
      const result = tx
        .update(localOrders)
        .set(
          body.decision === 'verify'
            ? {
                status: 'verified',
                verifiedByUserId: actor.userId,
                verifiedAt: now,
                verificationNote: body.note,
                updatedAt,
              }
            : {
                status: 'rejected',
                verifiedByUserId: null,
                verifiedAt: null,
                verificationNote: null,
                updatedAt,
              },
        )
        .where(
          and(
            eq(localOrders.id, orderId),
            eq(localOrders.status, 'pending_review'),
            eq(localOrders.updatedAt, row.updatedAt),
          ),
        )
        .run()
      if (result.changes !== 1) {
        throw new LocalError(
          409,
          API_ERROR_CODES.conflict,
          '订单已被其他操作核验，请刷新后重试',
        )
      }
      let couponRelease: 'not_applicable' | 'released' | 'none' | 'void' | 'deferred' =
        'not_applicable'
      if (body.decision === 'reject') {
        couponRelease = releaseUnpaidOrderCoupon(tx, orderId, now)
      } else {
        // Invalidated source coupons cannot be turned into a valid order by
        // a business verification after the grant was revoked.
        assertCouponStillReservedForOrder(tx, orderId)
      }
      // Fully subsidised orders have net cash 0: no fake payment receipt.
      // Actual business verification consumes the reserved coupon atomically.
      if (body.decision === 'verify' && row.couponId &&
          row.totalCents === row.couponDiscountCents) {
        redeemCouponForOrder(tx, orderId, now)
      }
      if (body.decision === 'verify') {
        // Community-effective performance is projected in the same transaction:
        // a verified order becomes visible to the ledger immediately, without a
        // per-order attribution step or a second manual sync. The dedupe keys
        // make a later source sync a no-op.
        projectLocalOrderFacts(tx, {
          id: row.id,
          communityId: row.communityId,
          productId: row.productId,
          totalCents: row.totalCents,
          createdAt: row.createdAt,
          status: 'verified',
          verifiedAt: now,
          updatedAt,
        }, now)
      }
      insertOrderEvent(tx, {
        orderId,
        actorUserId: actor.userId,
        actorStaffId: actor.staffId,
        event: body.decision === 'verify' ? 'order.verified' : 'order.rejected',
        fromStatus: 'pending_review',
        toStatus: target,
        note: body.note,
        createdAt: now,
      })
      insertAudit(
        tx,
        actor.userId,
        body.decision === 'verify' ? 'local_order.verified' : 'local_order.rejected',
        orderId,
        now,
        { fromStatus: 'pending_review', toStatus: target, decision: body.decision, couponRelease },
      )
    }, { behavior: 'immediate' })
  } catch (error) {
    mapConstraintError(error)
  }
  return detailById(db, orderId)
}

/** Exposed for the routes' 404-vs-403 decisions without re-querying twice. */
export function orderCommunity(db: AppDatabase, orderId: string): string {
  const row = requireOrder(db, orderId)
  return row.communityId
}

export type { ProductRow }
