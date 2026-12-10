import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { eq } from 'drizzle-orm'
import test, { type TestContext } from 'node:test'
import { z } from 'zod'
import {
  API_ERROR_CODES,
  LOCAL_ORDER_ROUTES,
  PAYMENT_ROUTES,
  PAYMENT_WECHAT_ROUTES,
  apiErrorSchema,
  localOrderCancelResponseSchema,
  localOrderCreateResponseSchema,
  localOrderDetailSchema,
  localOrderListResponseSchema,
  paymentIntentCreateResponseSchema,
  type LocalOrderDetail,
} from '@sanchuang-dev/local-life-contracts'
import { createApp } from '../src/app.js'
import { loadConfig, type ApiConfig } from '../src/config.js'
import { createDatabase, type AppDatabase, type SqliteConnection } from '../src/db/client.js'
import {
  activities,
  activityParticipations,
  activityRuleVersions,
  activityTeams,
  auditLogs,
  communities,
  couponIssues,
  couponIssueEvents,
  couponTeamGrants,
  localOrderEvents,
  localOrderOnlineConflicts,
  localOrderOnlineCompletions,
  localOrders,
  localProducts,
  paymentIntents,
  paymentReviewExceptions,
} from '../src/db/schema.js'
import { seedConfirmedCommunity } from './resident-community-fixtures.js'
import { executeMockPaymentAction } from '../src/payments/mock-channel.js'
import {
  TEST_APPID,
  TEST_MCHID,
  TEST_MERCHANT_PRIVATE_KEY_PEM,
  TEST_MERCHANT_SERIAL,
  TEST_PLATFORM_KEY_ID,
  TEST_PLATFORM_PUBLIC_KEY_PEM,
  startFakeWechatServer,
  type CapturedWechatRequest,
  type FakeWechatResponse,
  type FakeWechatServer,
} from './fixtures/wechat-pay-test-support.js'

const MIGRATIONS = fileURLToPath(new URL('../db/migrations', import.meta.url))
const RESIDENT_ORIGIN = 'http://localhost:5173'
const INTERNAL_TOKEN = 'ORD01_TEST_ONLY_INTERNAL_TOKEN_DO_NOT_DEPLOY'
const API_V3_KEY = '0123456789ABCDEF0123456789ABCDEF'
const NOW = new Date('2026-12-10T02:00:00.000Z')

type App = ReturnType<typeof createApp>

interface Session {
  cookies: string
  csrfToken: string
  userId: string
}

interface World {
  app: App
  db: AppDatabase
  sqlite: SqliteConnection
  config: ApiConfig
  communityId: string
  productId: string
  resident: Session
  server: FakeWechatServer | null
}

const devLoginResponseSchema = z.object({
  user: z.object({ id: z.string().uuid() }),
  csrfToken: z.string().min(1),
})

function cookiePairs(response: Response): string[] {
  const value = response.headers.get('set-cookie') ?? ''
  return value
    .split(/,(?=[^;,]+=)/)
    .map((part) => part.split(';', 1)[0]?.trim() ?? '')
    .filter(Boolean)
}

function cookiePair(response: Response, name: string): string {
  const pair = cookiePairs(response).find((value) => value.startsWith(`${name}=`))
  assert.ok(pair, `expected ${name} cookie`)
  return pair
}

function cookieHeader(...pairs: string[]) {
  return pairs.join('; ')
}

async function csrf(app: App) {
  const response = await app.request('/auth/csrf')
  assert.equal(response.status, 200)
  const body = (await response.json()) as { csrfToken: string }
  return { token: body.csrfToken, cookie: cookiePair(response, 'll_csrf') }
}

async function loginResident(app: App, displayName: string): Promise<Session> {
  const state = await csrf(app)
  const response = await app.request('/auth/dev/login', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: state.cookie,
      'x-csrf-token': state.token,
      origin: RESIDENT_ORIGIN,
    },
    body: JSON.stringify({ displayName }),
  })
  const text = await response.text()
  assert.equal(response.status, 200, text)
  const body = devLoginResponseSchema.parse(JSON.parse(text) as unknown)
  return {
    cookies: cookieHeader(cookiePair(response, 'll_session'), cookiePair(response, 'll_csrf')),
    csrfToken: body.csrfToken,
    userId: body.user.id,
  }
}

function api(
  app: App,
  method: string,
  path: string,
  options: {
    session?: Session
    body?: unknown
    csrf?: boolean
    origin?: string | null
  } = {},
) {
  const { session, body, csrf: withCsrf = method !== 'GET', origin } = options
  const headers: Record<string, string> = {}
  if (session) headers.cookie = session.cookies
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (session && withCsrf) {
    headers['x-csrf-token'] = session.csrfToken
    if (origin !== null) headers.origin = origin ?? RESIDENT_ORIGIN
  }
  return app.request(path, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

async function errorCode(response: Response): Promise<string> {
  return apiErrorSchema.parse(await response.json()).error.code
}

function seedCommunityAndProduct(db: AppDatabase): { communityId: string; productId: string } {
  const communityId = randomUUID()
  const productId = randomUUID()
  db.insert(communities).values({ id: communityId, name: 'ORD-01 片区', createdAt: NOW }).run()
  db.insert(localProducts).values({
    id: productId,
    communityId,
    name: 'ORD-01 测试商品',
    unitPriceCents: 5_000,
    status: 'on_shelf',
    createdAt: NOW,
    updatedAt: NOW,
  }).run()
  return { communityId, productId }
}

/** A real reserved coupon, built on the existing activity/rule/team/grant chain. */
function seedCoupon(
  db: AppDatabase,
  input: { communityId: string; userId: string; faceValueCents?: number },
): string {
  const faceValueCents = input.faceValueCents ?? 2_000
  const activityId = randomUUID()
  const teamId = randomUUID()
  const ruleVersionId = randomUUID()
  const plan = {
    thresholdCents: 1_000,
    couponFaceValueCents: faceValueCents,
    maxRewardedTeams: 10,
  }
  db.insert(activities).values({
    id: activityId,
    communityId: input.communityId,
    title: 'ORD-01 消费团活动',
    summary: '取消释放测试',
    description: '取消释放测试',
    status: 'published',
    startsAt: new Date(NOW.getTime() - 3_600_000),
    endsAt: new Date(NOW.getTime() + 7 * 86_400_000),
    location: '测试社区',
    budgetCapCents: 100_000,
    prizeQuantityCap: 100,
    publicRulesJson: '{}',
    purchaseRewardPlanJson: JSON.stringify(plan),
    currentRuleVersionId: null,
    createdByUserId: input.userId,
    createdAt: NOW,
    updatedAt: NOW,
    publishedAt: NOW,
    pausedAt: null,
    endedAt: null,
  }).run()
  db.insert(activityRuleVersions).values({
    id: ruleVersionId,
    activityId,
    version: 1,
    snapshotJson: JSON.stringify({ purchaseRewardPlan: plan }),
    createdByUserId: input.userId,
    createdAt: NOW,
  }).run()
  db.update(activities).set({ currentRuleVersionId: ruleVersionId })
    .where(eq(activities.id, activityId)).run()
  db.insert(activityTeams).values({
    id: teamId,
    activityId,
    leaderUserId: input.userId,
    status: 'locked',
    createdAt: NOW,
    lockedAt: NOW,
  }).run()
  // The coupon trigger proves the issue belongs to a real team seat, so the
  // fixture creates the same participation row a genuine team would have.
  db.insert(activityParticipations).values({
    id: randomUUID(),
    activityId,
    teamId,
    userId: input.userId,
    seatNo: 1,
    role: 'leader',
    inviteSource: 'self',
    invitationId: null,
    joinedAt: new Date(NOW.getTime() - 60_000),
  }).run()
  const grantId = randomUUID()
  db.insert(couponTeamGrants).values({
    id: grantId,
    activityId,
    teamId,
    ruleVersionId,
    faceValueCents,
    totalValueCents: faceValueCents * 3,
    grantedAt: NOW,
  }).run()
  const couponId = randomUUID()
  db.insert(couponIssues).values({
    id: couponId,
    grantId,
    activityId,
    teamId,
    userId: input.userId,
    seatNo: 1,
    faceValueCents,
    status: 'available',
    issuedAt: NOW,
    expiresAt: new Date(NOW.getTime() + 30 * 86_400_000),
    reservedOrderId: null,
    reservedAt: null,
    redeemedAt: null,
    voidedAt: null,
    updatedAt: NOW,
  }).run()
  db.insert(couponIssueEvents).values({
    id: randomUUID(),
    couponId,
    kind: 'issued',
    orderId: null,
    createdAt: NOW,
  }).run()
  return couponId
}

async function createWorld(
  t: TestContext,
  options: {
    mock?: boolean
    wechat?: (request: CapturedWechatRequest) => FakeWechatResponse | Promise<FakeWechatResponse>
  } = {},
): Promise<World> {
  const directory = mkdtempSync(join(tmpdir(), 'ord-01-'))
  const dbPath = join(directory, 'ord01.sqlite')
  let server: FakeWechatServer | null = null
  const wechatConfig: Record<string, string> = {}
  if (options.wechat) {
    writeFileSync(join(directory, 'merchant.pem'), TEST_MERCHANT_PRIVATE_KEY_PEM, { mode: 0o600 })
    writeFileSync(join(directory, 'platform.pem'), TEST_PLATFORM_PUBLIC_KEY_PEM, { mode: 0o600 })
    writeFileSync(join(directory, 'api-v3-key'), API_V3_KEY, { mode: 0o600 })
    server = await startFakeWechatServer(options.wechat)
    Object.assign(wechatConfig, {
      WECHAT_PAY_MCHID: TEST_MCHID,
      WECHAT_PAY_APPID: TEST_APPID,
      WECHAT_PAY_MERCHANT_SERIAL_NO: TEST_MERCHANT_SERIAL,
      WECHAT_PAY_MERCHANT_PRIVATE_KEY_FILE: join(directory, 'merchant.pem'),
      WECHAT_PAY_PLATFORM_PUBLIC_KEY_FILE: join(directory, 'platform.pem'),
      WECHAT_PAY_PLATFORM_PUBLIC_KEY_ID: TEST_PLATFORM_KEY_ID,
      WECHAT_PAY_NOTIFY_URL: 'https://local-life.example.test/api/payments/wechat/notify',
      WECHAT_PAY_API_BASE_URL: server.baseUrl,
      WECHAT_PAY_API_V3_KEY_FILE: join(directory, 'api-v3-key'),
    })
  }
  const config = loadConfig({
    NODE_ENV: 'test',
    AUTH_DEV_ENABLED: 'true',
    PAYMENT_MOCK_ENABLED: options.mock ? 'true' : 'false',
    PAYMENT_INTERNAL_TOKEN: INTERNAL_TOKEN,
    DATABASE_PATH: dbPath,
    ...wechatConfig,
  })
  const { db, sqlite } = createDatabase(dbPath, MIGRATIONS)
  t.after(async () => {
    try { sqlite.close() } catch { /* a test may reopen the DB */ }
    if (server) await server.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const app = createApp({ db, config, logRequests: false })
  const resident = await loginResident(app, 'ORD-01 居民')
  const { communityId, productId } = seedCommunityAndProduct(db)
  seedConfirmedCommunity(db, resident.userId, communityId)
  return { app, db, sqlite, config, communityId, productId, resident, server }
}

async function registerOrder(
  world: World,
  input: { productId?: string; couponId?: string } = {},
): Promise<LocalOrderDetail> {
  const response = await api(world.app, 'POST', LOCAL_ORDER_ROUTES.myOrders, {
    session: world.resident,
    body: {
      productId: input.productId ?? world.productId,
      quantity: 1,
      ...(input.couponId ? { couponId: input.couponId } : {}),
      idempotencyKey: randomUUID(),
    },
  })
  const text = await response.text()
  assert.equal(response.status, 201, text)
  return localOrderCreateResponseSchema.parse(JSON.parse(text) as unknown).order
}

function cancel(world: World, orderId: string) {
  return api(world.app, 'POST', LOCAL_ORDER_ROUTES.myCancel.replace(':localOrderId', orderId), {
    session: world.resident,
  })
}

function detail(world: World, orderId: string) {
  return api(world.app, 'GET', LOCAL_ORDER_ROUTES.myOrderDetail.replace(':localOrderId', orderId), {
    session: world.resident,
  })
}

test('a resident cancels an unpaid own order once; retries are idempotent and traced', async (t) => {
  const world = await createWorld(t)
  const order = await registerOrder(world)

  const before = localOrderDetailSchema.parse(await (await detail(world, order.id)).json())
  assert.equal(before.cancellationAllowed, true)

  const response = await cancel(world, order.id)
  const text = await response.text()
  assert.equal(response.status, 200, text)
  const result = localOrderCancelResponseSchema.parse(JSON.parse(text))
  assert.equal(result.cancelled, true)
  assert.equal(result.alreadyCancelled, false)
  assert.equal(result.order.status, 'cancelled')
  assert.equal(result.order.cancellationAllowed, false)

  const stored = world.db.select().from(localOrders)
    .where(eq(localOrders.id, order.id)).get()
  assert.equal(stored?.status, 'cancelled')

  const events = world.db.select().from(localOrderEvents)
    .where(eq(localOrderEvents.orderId, order.id)).all()
  assert.deepEqual(events.map((event) => event.event), [
    'order.registered',
    'order.status_changed',
  ])
  const cancelEvent = events.at(-1)!
  assert.equal(cancelEvent.actorUserId, world.resident.userId)
  assert.equal(cancelEvent.fromStatus, 'registered')
  assert.equal(cancelEvent.toStatus, 'cancelled')
  assert.equal(cancelEvent.note, '居民主动取消订单')

  const audits = world.db.select().from(auditLogs)
    .where(eq(auditLogs.targetId, order.id)).all()
  assert.ok(audits.some((audit) =>
    audit.event === 'local_order.cancelled_by_resident' &&
    audit.actorUserId === world.resident.userId,
  ))

  const retry = await cancel(world, order.id)
  const retryText = await retry.text()
  assert.equal(retry.status, 200, retryText)
  const replay = localOrderCancelResponseSchema.parse(JSON.parse(retryText))
  assert.equal(replay.alreadyCancelled, true)
  assert.equal(replay.order.status, 'cancelled')
  assert.equal(
    world.db.select().from(localOrderEvents).where(eq(localOrderEvents.orderId, order.id)).all().length,
    events.length,
  )
  assert.equal(
    world.db.select().from(auditLogs)
      .where(eq(auditLogs.event, 'local_order.cancelled_by_resident')).all().length,
    1,
  )

  const list = await api(world.app, 'GET', `${LOCAL_ORDER_ROUTES.myOrders}?status=cancelled`, {
    session: world.resident,
  })
  const listText = await list.text()
  assert.equal(list.status, 200, listText)
  const listed = localOrderListResponseSchema.parse(JSON.parse(listText) as unknown)
  assert.deepEqual(listed.items.map((item) => [item.id, item.status]), [[order.id, 'cancelled']])
})

test('cancel is owner/session/CSRF bound and a pending_review order is cancellable', async (t) => {
  const world = await createWorld(t)
  const order = await registerOrder(world)

  assert.equal((await api(world.app, 'POST',
    LOCAL_ORDER_ROUTES.myCancel.replace(':localOrderId', order.id))).status, 401)

  const noCsrf = await api(world.app, 'POST',
    LOCAL_ORDER_ROUTES.myCancel.replace(':localOrderId', order.id), {
      session: world.resident,
      csrf: false,
    })
  assert.equal(noCsrf.status, 403)

  const other = await loginResident(world.app, 'ORD-01 其他人')
  const otherResponse = await api(world.app, 'POST',
    LOCAL_ORDER_ROUTES.myCancel.replace(':localOrderId', order.id), { session: other })
  assert.equal(otherResponse.status, 404)
  assert.equal(
    world.db.select().from(localOrders).where(eq(localOrders.id, order.id)).get()?.status,
    'registered',
  )

  world.db.update(localOrders).set({ status: 'pending_review', updatedAt: new Date() })
    .where(eq(localOrders.id, order.id)).run()
  const pending = localOrderDetailSchema.parse(await (await detail(world, order.id)).json())
  assert.equal(pending.status, 'pending_review')
  assert.equal(pending.cancellationAllowed, true)
  assert.equal((await cancel(world, order.id)).status, 200)
})

test('cancelling a Mock payment order closes the intent and releases its coupon exactly once', async (t) => {
  const world = await createWorld(t, { mock: true })
  const couponId = seedCoupon(world.db, {
    communityId: world.communityId,
    userId: world.resident.userId,
  })
  const order = await registerOrder(world, { couponId })

  const intentResponse = await api(world.app, 'POST', PAYMENT_ROUTES.createIntent, {
    session: world.resident,
    body: {
      localOrderId: order.id,
      channel: 'mock',
      idempotencyKey: randomUUID(),
    },
  })
  const intentText = await intentResponse.text()
  assert.equal(intentResponse.status, 201, intentText)
  const intent = paymentIntentCreateResponseSchema.parse(JSON.parse(intentText)).intent

  const before = localOrderDetailSchema.parse(await (await detail(world, order.id)).json())
  assert.equal(before.cancellationAllowed, true)

  const response = await cancel(world, order.id)
  const text = await response.text()
  assert.equal(response.status, 200, text)
  const result = localOrderCancelResponseSchema.parse(JSON.parse(text))
  assert.equal(result.order.status, 'cancelled')

  const closedIntent = world.db.select().from(paymentIntents)
    .where(eq(paymentIntents.id, intent.id)).get()
  assert.equal(closedIntent?.status, 'failed')
  assert.equal(closedIntent?.failureCode, 'MOCK_USER_CANCELLED')

  const coupon = world.db.select().from(couponIssues)
    .where(eq(couponIssues.id, couponId)).get()
  assert.equal(coupon?.status, 'available')
  assert.equal(coupon?.reservedOrderId, null)
  const released = world.db.select().from(couponIssueEvents)
    .where(eq(couponIssueEvents.couponId, couponId)).all()
    .filter((event) => event.kind === 'released')
  assert.equal(released.length, 1)

  const retry = await cancel(world, order.id)
  const retryText = await retry.text()
  assert.equal(retry.status, 200, retryText)
  assert.equal(localOrderCancelResponseSchema.parse(JSON.parse(retryText)).alreadyCancelled, true)
  assert.equal(
    world.db.select().from(couponIssueEvents)
      .where(eq(couponIssueEvents.couponId, couponId)).all()
      .filter((event) => event.kind === 'released').length,
    1,
  )

  // A late Mock success after the trusted cancel is preserved for review and
  // must never resurrect the order or re-reserve the released coupon.
  assert.throws(() => executeMockPaymentAction(world.db, world.config, {
    paymentIntentId: intent.id,
    action: 'succeed',
    source: 'notification',
  }))
  assert.equal(
    world.db.select().from(localOrders).where(eq(localOrders.id, order.id)).get()?.status,
    'cancelled',
  )
  assert.equal(
    world.db.select().from(localOrderOnlineCompletions)
      .where(eq(localOrderOnlineCompletions.localOrderId, order.id)).get(),
    undefined,
  )
  assert.equal(
    world.db.select().from(couponIssues).where(eq(couponIssues.id, couponId)).get()?.status,
    'available',
  )
  assert.ok(world.db.select().from(paymentReviewExceptions).all()
    .some((row) => row.kind === 'late_success_after_failed' && row.status === 'open'))
})

test('an open payment conflict blocks cancellation and the server hides the entrance', async (t) => {
  const world = await createWorld(t)
  const order = await registerOrder(world)

  world.db.insert(localOrderOnlineConflicts).values({
    id: randomUUID(),
    localOrderId: order.id,
    paymentIntentId: null,
    paymentOutboxId: null,
    dedupeKey: `ord01-open:${order.id}`,
    kind: 'late_success',
    detail: 'ORD-01 测试：可信支付证据待人工核对',
    status: 'open',
    createdAt: NOW,
    resolvedAt: null,
  }).run()

  const before = localOrderDetailSchema.parse(await (await detail(world, order.id)).json())
  assert.equal(before.cancellationAllowed, false)

  const response = await cancel(world, order.id)
  assert.equal(response.status, 409)
  assert.equal(await errorCode(response), API_ERROR_CODES.paymentOnlineCompletionConflict)
  assert.equal(
    world.db.select().from(localOrders).where(eq(localOrders.id, order.id)).get()?.status,
    'registered',
  )
})

function fakeQuery(merchantOrderNo: string, tradeState: string) {
  return JSON.stringify({
    appid: TEST_APPID,
    mchid: TEST_MCHID,
    out_trade_no: merchantOrderNo,
    transaction_id: '420000000020261210ORD01TESTTXN',
    trade_state: tradeState,
    success_time: new Date().toISOString(),
    ...(tradeState === 'SUCCESS'
      ? { amount: { total: 3_000, currency: 'CNY' } }
      : {}),
  })
}

async function createWechatIntent(world: World, orderId: string, merchantHolder: { no: string }) {
  const response = await api(world.app, 'POST', PAYMENT_ROUTES.createIntent, {
    session: world.resident,
    body: {
      localOrderId: orderId,
      channel: 'wechat_jsapi',
      idempotencyKey: randomUUID(),
    },
  })
  const text = await response.text()
  assert.equal(response.status, 201, text)
  const intent = paymentIntentCreateResponseSchema.parse(JSON.parse(text)).intent
  merchantHolder.no = intent.merchantOrderNo
  return intent
}

test('WeChat cancellation requires a verified close, then releases the coupon once', async (t) => {
  let state = 'NOTPAY'
  const holder = { no: '' }
  const w = await createWorld(t, {
    wechat: (request) => {
      if (request.method === 'POST' && request.url.endsWith('/close')) {
        state = 'CLOSED'
        return { status: 204, body: '' }
      }
      return { status: 200, body: fakeQuery(holder.no, state) }
    },
  })
  const couponId = seedCoupon(w.db, {
    communityId: w.communityId,
    userId: w.resident.userId,
  })
  const order = await registerOrder(w, { couponId })
  const intent = await createWechatIntent(w, order.id, holder)

  const response = await cancel(w, order.id)
  const text = await response.text()
  assert.equal(response.status, 200, text)
  const result = localOrderCancelResponseSchema.parse(JSON.parse(text))
  assert.equal(result.order.status, 'cancelled')

  assert.equal(
    w.db.select().from(paymentIntents).where(eq(paymentIntents.id, intent.id)).get()?.status,
    'closed',
  )
  assert.equal(
    w.db.select().from(couponIssues).where(eq(couponIssues.id, couponId)).get()?.status,
    'available',
  )
  assert.deepEqual(w.server?.requests.map((item) => item.method), ['GET', 'POST', 'GET'])
})

test('unverified WeChat close leaves the order and coupon untouched', async (t) => {
  const holder = { no: '' }
  const w = await createWorld(t, {
    wechat: (request) => {
      if (request.method === 'POST' && request.url.endsWith('/close')) {
        return { status: 204, body: '' }
      }
      // The provider never confirms CLOSED after the close acknowledgment.
      return { status: 200, body: fakeQuery(holder.no, 'NOTPAY') }
    },
  })
  const couponId = seedCoupon(w.db, {
    communityId: w.communityId,
    userId: w.resident.userId,
  })
  const order = await registerOrder(w, { couponId })
  const intent = await createWechatIntent(w, order.id, holder)

  const response = await cancel(w, order.id)
  assert.equal(response.status, 409)
  assert.equal(await errorCode(response), API_ERROR_CODES.paymentOnlineCompletionConflict)

  assert.equal(
    w.db.select().from(localOrders).where(eq(localOrders.id, order.id)).get()?.status,
    'registered',
  )
  assert.equal(
    w.db.select().from(paymentIntents).where(eq(paymentIntents.id, intent.id)).get()?.status,
    'confirming',
  )
  assert.equal(
    w.db.select().from(couponIssues).where(eq(couponIssues.id, couponId)).get()?.status,
    'reserved',
  )
  assert.equal(
    w.db.select().from(couponIssueEvents).where(eq(couponIssueEvents.couponId, couponId)).all()
      .filter((event) => event.kind === 'released').length,
    0,
  )
})

test('a trusted WeChat payment completes the order before cancellation can run', async (t) => {
  const holder = { no: '' }
  const w = await createWorld(t, {
    wechat: () => ({ status: 200, body: fakeQuery(holder.no, 'SUCCESS') }),
  })
  const couponId = seedCoupon(w.db, {
    communityId: w.communityId,
    userId: w.resident.userId,
  })
  const order = await registerOrder(w, { couponId })
  await createWechatIntent(w, order.id, holder)

  const response = await cancel(w, order.id)
  assert.equal(response.status, 409)
  assert.equal(await errorCode(response), API_ERROR_CODES.paymentAlreadyPaid)

  const stored = w.db.select().from(localOrders).where(eq(localOrders.id, order.id)).get()
  assert.equal(stored?.status, 'online_completed')
  const after = localOrderDetailSchema.parse(await (await detail(w, order.id)).json())
  assert.equal(after.cancellationAllowed, false)
  assert.equal(
    w.db.select().from(localOrderOnlineCompletions)
      .where(eq(localOrderOnlineCompletions.localOrderId, order.id)).all().length,
    1,
  )
  assert.equal(
    w.db.select().from(couponIssues).where(eq(couponIssues.id, couponId)).get()?.status,
    'redeemed',
  )
})

test('late WeChat success after cancellation stays a review exception', async (t) => {
  let state = 'NOTPAY'
  const holder = { no: '' }
  const w = await createWorld(t, {
    wechat: (request) => {
      if (request.method === 'POST' && request.url.endsWith('/close')) {
        state = 'CLOSED'
        return { status: 204, body: '' }
      }
      return { status: 200, body: fakeQuery(holder.no, state) }
    },
  })
  const couponId = seedCoupon(w.db, {
    communityId: w.communityId,
    userId: w.resident.userId,
  })
  const order = await registerOrder(w, { couponId })
  const intent = await createWechatIntent(w, order.id, holder)
  assert.equal((await cancel(w, order.id)).status, 200)

  state = 'SUCCESS'
  const query = await w.app.request(
    PAYMENT_WECHAT_ROUTES.query.replace(':paymentIntentId', intent.id),
    { method: 'POST', headers: { authorization: `Bearer ${INTERNAL_TOKEN}` } },
  )
  assert.equal(query.status, 409)

  assert.equal(
    w.db.select().from(localOrders).where(eq(localOrders.id, order.id)).get()?.status,
    'cancelled',
  )
  assert.equal(
    w.db.select().from(paymentIntents).where(eq(paymentIntents.id, intent.id)).get()?.status,
    'closed',
  )
  assert.equal(
    w.db.select().from(localOrderOnlineCompletions)
      .where(eq(localOrderOnlineCompletions.localOrderId, order.id)).get(),
    undefined,
  )
  assert.equal(
    w.db.select().from(couponIssues).where(eq(couponIssues.id, couponId)).get()?.status,
    'available',
  )
  assert.ok(w.db.select().from(paymentReviewExceptions).all()
    .some((row) => row.kind === 'late_success_after_closed' && row.status === 'open'))
})
