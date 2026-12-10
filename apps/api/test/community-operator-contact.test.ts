import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import type { Hono } from 'hono'

import {
  API_ERROR_CODES,
  COMMUNITY_OPERATOR_CONTACT_ROUTES,
  apiErrorSchema,
  authSessionResponseSchema,
  communityOperatorContactAdminResponseSchema,
  residentOperatorContactResponseSchema,
  type CommunityOperatorContactAdminResponse,
  type ResidentOperatorContactResponse,
} from '@sanchuang-dev/local-life-contracts'

import { createApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { createDatabase, type AppDatabase, type SqliteConnection } from '../src/db/client.js'
import {
  auditLogs,
  communities,
  communityOperatorContacts,
  staffAccounts,
  users,
} from '../src/db/schema.js'
import { hashPassword } from '../src/auth/security.js'
import type { AppBindings } from '../src/http.js'

/**
 * Real HTTP acceptance for #344 LL-OPS-003.
 *
 * One explicitly configured operator Enterprise WeChat QR per community:
 * admin-only configuration/replacement/disable, resident reads derived from the
 * confirmed permanent binding, no cross-community leakage, and every
 * authorization revocation hides the entry on the next request.
 */

const migrations = fileURLToPath(new URL('../db/migrations', import.meta.url))
const QR_A = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jPzQAAAAASUVORK5CYII='
const QR_B = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const IMAGE_URL = '/api/resident-community/operator-contact/image'
const ADMIN_PASSWORD = 'Admin-Password-123!'
const OPERATOR_PASSWORD = 'Operator-Password-123!'
const WEB_ORIGIN = 'http://localhost:5173'
const ADMIN_ORIGIN = 'http://localhost:5174'

type App = Hono<AppBindings>

interface Session {
  cookies: string
  csrfToken: string
}

const csrfResponseSchema = z.object({ csrfToken: z.string().min(20) })
const createdStaffSchema = z.object({ id: z.string().uuid() })

function cookiePairs(response: Response): string[] {
  const values = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie') ?? '']
  return values
    .flatMap((value) => value.split(/,(?=[^;,]+=)/))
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

function writeHeaders(cookie: string, token: string, origin: string) {
  return {
    'content-type': 'application/json',
    cookie,
    'x-csrf-token': token,
    origin,
  }
}

async function csrf(app: App) {
  const response = await app.request('/auth/csrf')
  assert.equal(response.status, 200)
  const body = csrfResponseSchema.parse(await response.json())
  return { token: body.csrfToken, cookie: cookiePair(response, 'll_csrf') }
}

async function staffSession(app: App, username: string, password: string): Promise<Session> {
  const state = await csrf(app)
  const response = await app.request('/auth/login', {
    method: 'POST',
    headers: writeHeaders(state.cookie, state.token, ADMIN_ORIGIN),
    body: JSON.stringify({ username, password }),
  })
  assert.equal(response.status, 200, `${username} should be able to log in`)
  const body = authSessionResponseSchema.parse(await response.json())
  assert.equal(body.authenticated, true)
  return {
    cookies: cookieHeader(cookiePair(response, 'll_session'), cookiePair(response, 'll_csrf')),
    csrfToken: body.csrfToken,
  }
}

async function residentSession(app: App, displayName: string): Promise<Session> {
  const state = await csrf(app)
  const response = await app.request('/auth/dev/login', {
    method: 'POST',
    headers: writeHeaders(state.cookie, state.token, WEB_ORIGIN),
    body: JSON.stringify({ displayName }),
  })
  assert.equal(response.status, 200)
  const body = authSessionResponseSchema.parse(await response.json())
  assert.equal(body.authenticated, true)
  return {
    cookies: cookieHeader(cookiePair(response, 'll_session'), cookiePair(response, 'll_csrf')),
    csrfToken: body.csrfToken,
  }
}

interface ApiOptions {
  session?: Session
  body?: unknown
  origin?: string
  csrf?: boolean
}

function api(app: App, method: string, path: string, options: ApiOptions = {}) {
  const { session, body, origin = ADMIN_ORIGIN, csrf: withCsrf = method !== 'GET' } = options
  const headers: Record<string, string> = {}
  if (session) headers.cookie = session.cookies
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (session && withCsrf) {
    headers['x-csrf-token'] = session.csrfToken
    headers.origin = origin
  }
  return app.request(path, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

async function errorEnvelope(response: Response) {
  return apiErrorSchema.parse(await response.json())
}

function contactPath(communityId: string) {
  return COMMUNITY_OPERATOR_CONTACT_ROUTES.admin.replace(':communityId', communityId)
}

function enabledPath(communityId: string) {
  return COMMUNITY_OPERATOR_CONTACT_ROUTES.adminEnabled.replace(':communityId', communityId)
}

async function createAdmin(db: AppDatabase, username = 'admin'): Promise<void> {
  const now = new Date()
  const userId = randomUUID()
  db.insert(users)
    .values({ id: userId, displayName: '系统管理员', createdAt: now, updatedAt: now })
    .run()
  db.insert(staffAccounts)
    .values({
      id: randomUUID(),
      userId,
      username,
      passwordHash: await hashPassword(ADMIN_PASSWORD),
      role: 'admin',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    })
    .run()
}

interface Fixture {
  app: App
  db: AppDatabase
  sqlite: SqliteConnection
  communityA: string
  communityB: string
  admin: Session
}

async function fixture(): Promise<Fixture> {
  const { db, sqlite } = createDatabase(':memory:', migrations)
  const communityA = randomUUID()
  const communityB = randomUUID()
  const now = new Date()
  db.insert(communities).values([
    { id: communityA, name: '阳光社区', address: '阳光路 1 号', createdAt: now },
    { id: communityB, name: '和平社区', address: '和平路 2 号', createdAt: now },
  ]).run()
  await createAdmin(db)
  const config = loadConfig({
    NODE_ENV: 'test',
    AUTH_DEV_ENABLED: 'true',
    WEB_BASE_URL: WEB_ORIGIN,
    TRUSTED_ORIGINS: `${WEB_ORIGIN},${ADMIN_ORIGIN}`,
  })
  const app = createApp({ db, config, logRequests: false })
  const admin = await staffSession(app, 'admin', ADMIN_PASSWORD)
  return { app, db, sqlite, communityA, communityB, admin }
}

async function createOperator(
  f: Fixture,
  input: { username: string; displayName: string; communityIds: string[] },
): Promise<string> {
  const response = await api(f.app, 'POST', '/admin/staff', {
    session: f.admin,
    body: {
      username: input.username,
      displayName: input.displayName,
      password: OPERATOR_PASSWORD,
      role: 'operator',
      communityIds: input.communityIds,
    },
  })
  assert.equal(response.status, 201, await response.clone().text())
  return createdStaffSchema.parse(await response.json()).id
}

async function bindResident(f: Fixture, session: Session, communityId: string) {
  const response = await api(f.app, 'POST', '/resident-community/confirm', {
    session,
    body: { communityId },
    origin: WEB_ORIGIN,
  })
  assert.equal(response.status, 200, await response.clone().text())
}

function saveContact(
  f: Fixture,
  communityId: string,
  staffAccountId: string,
  qrImageUrl: string,
  options: { csrf?: boolean } = {},
) {
  return api(f.app, 'PUT', contactPath(communityId), {
    session: f.admin,
    body: { staffAccountId, qrImageUrl },
    ...options,
  })
}

async function readContact(response: Response): Promise<CommunityOperatorContactAdminResponse> {
  assert.equal(response.status, 200, await response.clone().text())
  return communityOperatorContactAdminResponseSchema.parse(await response.json())
}

async function residentContact(
  f: Fixture,
  session: Session,
): Promise<ResidentOperatorContactResponse> {
  const response = await api(f.app, 'GET', COMMUNITY_OPERATOR_CONTACT_ROUTES.resident, { session })
  assert.equal(response.status, 200, await response.clone().text())
  return residentOperatorContactResponseSchema.parse(await response.json())
}

/* -------------------------------------------------------------------------- */
/* Configure / replace / disable and resident isolation                        */
/* -------------------------------------------------------------------------- */

test('admin configures, replaces and disables one QR; only the bound community sees it', async () => {
  const f = await fixture()
  try {
    const operatorA = await createOperator(f, {
      username: 'operator.a', displayName: '王运营', communityIds: [f.communityA],
    })
    const operatorB = await createOperator(f, {
      username: 'operator.b', displayName: '李运营', communityIds: [f.communityA],
    })
    const residentA = await residentSession(f.app, '居民甲')
    const residentB = await residentSession(f.app, '居民乙')
    const unboundResident = await residentSession(f.app, '未绑定居民')
    await bindResident(f, residentA, f.communityA)
    await bindResident(f, residentB, f.communityB)

    assert.equal((await readContact(await api(f.app, 'GET', contactPath(f.communityA), {
      session: f.admin,
    }))).contact, null)
    assert.deepEqual(await residentContact(f, unboundResident), { available: false })
    assert.deepEqual(await residentContact(f, residentA), { available: false })
    assert.deepEqual(await residentContact(f, residentB), { available: false })

    const first = await readContact(await saveContact(
      f, f.communityA, operatorA, QR_A,
    ))
    assert.equal(first.contact?.staffAccountId, operatorA)
    assert.equal(first.contact?.available, true)
    assert.equal(first.contact?.enabled, true)

    const seenA = await residentContact(f, residentA)
    assert.ok(seenA.available)
    assert.equal(seenA.qrImageUrl, IMAGE_URL)
    const imageA = await api(f.app, 'GET', COMMUNITY_OPERATOR_CONTACT_ROUTES.residentImage, { session: residentA })
    assert.equal(imageA.status, 200)
    assert.equal(imageA.headers.get('content-type'), 'image/png')
    assert.equal(imageA.headers.get('cache-control'), 'private, no-store')
    assert.equal(Buffer.from(await imageA.arrayBuffer()).toString('base64'), QR_A.split(',')[1])
    assert.equal((await api(f.app, 'GET', COMMUNITY_OPERATOR_CONTACT_ROUTES.residentImage, { session: residentB })).status, 404)
    assert.equal((await f.app.request(COMMUNITY_OPERATOR_CONTACT_ROUTES.residentImage)).status, 401)
    assert.equal(seenA.community.id, f.communityA)
    // A client-supplied community id is ignored: the binding remains the source.
    const queried = await api(
      f.app,
      'GET',
      `${COMMUNITY_OPERATOR_CONTACT_ROUTES.resident}?communityId=${f.communityB}`,
      { session: residentA },
    )
    assert.equal(queried.status, 200)
    const queriedBody = residentOperatorContactResponseSchema.parse(await queried.json())
    assert.ok(queriedBody.available)
    assert.equal(queriedBody.community.id, f.communityA)
    // A resident bound elsewhere never sees community A's contact.
    const crossCommunity = await api(
      f.app,
      'GET',
      `${COMMUNITY_OPERATOR_CONTACT_ROUTES.resident}?communityId=${f.communityA}`,
      { session: residentB },
    )
    assert.deepEqual(
      residentOperatorContactResponseSchema.parse(await crossCommunity.json()),
      { available: false },
    )

    const replaced = await readContact(await saveContact(
      f, f.communityA, operatorB, QR_B,
    ))
    assert.equal(replaced.contact?.staffAccountId, operatorB)
    const seenAfterReplace = await residentContact(f, residentA)
    assert.ok(seenAfterReplace.available)
    assert.equal(seenAfterReplace.qrImageUrl, IMAGE_URL)
    const imageB = await api(f.app, 'GET', COMMUNITY_OPERATOR_CONTACT_ROUTES.residentImage, { session: residentA })
    assert.equal(Buffer.from(await imageB.arrayBuffer()).toString('base64'), QR_B.split(',')[1])
    // Replacement updates the single row instead of creating a second default.
    const rows = f.db.select().from(communityOperatorContacts)
      .where(eq(communityOperatorContacts.communityId, f.communityA)).all()
    assert.equal(rows.length, 1)

    const disabled = await readContact(await api(f.app, 'PATCH', enabledPath(f.communityA), {
      session: f.admin, body: { enabled: false },
    }))
    assert.equal(disabled.contact?.enabled, false)
    assert.deepEqual(await residentContact(f, residentA), { available: false })
    assert.equal((await api(f.app, 'GET', COMMUNITY_OPERATOR_CONTACT_ROUTES.residentImage, { session: residentA })).status, 404)
    // The admin keeps the stored configuration so it can be re-enabled.
    assert.equal(disabled.contact?.staffAccountId, operatorB)

    const enabled = await readContact(await api(f.app, 'PATCH', enabledPath(f.communityA), {
      session: f.admin, body: { enabled: true },
    }))
    assert.equal(enabled.contact?.enabled, true)
    assert.equal((await residentContact(f, residentA)).available, true)

    const auditEvents = f.db.select({ event: auditLogs.event }).from(auditLogs).all()
      .map((row) => row.event)
      .filter((event) => event.startsWith('community.operator_contact_'))
    assert.deepEqual(auditEvents, [
      'community.operator_contact_saved',
      'community.operator_contact_saved',
      'community.operator_contact_disabled',
      'community.operator_contact_enabled',
    ])
  } finally {
    f.sqlite.close()
  }
})

/* -------------------------------------------------------------------------- */
/* Permissions and validation                                                 */
/* -------------------------------------------------------------------------- */

test('permissions, role/scope validation and image URL boundary are enforced', async () => {
  const f = await fixture()
  try {
    const operatorA = await createOperator(f, {
      username: 'operator.a', displayName: '王运营', communityIds: [f.communityA],
    })
    const grid = await api(f.app, 'POST', '/admin/staff', {
      session: f.admin,
      body: {
        username: 'grid.a',
        displayName: '张网格',
        password: OPERATOR_PASSWORD,
        role: 'grid_worker',
        communityIds: [f.communityA],
      },
    })
    assert.equal(grid.status, 201)
    const gridId = createdStaffSchema.parse(await grid.json()).id

    const anonymous = await f.app.request(contactPath(f.communityA))
    assert.equal(anonymous.status, 401)
    assert.equal((await errorEnvelope(anonymous)).error.code, API_ERROR_CODES.unauthorized)

    const operatorSession = await staffSession(f.app, 'operator.a', OPERATOR_PASSWORD)
    const forbiddenRead = await api(f.app, 'GET', contactPath(f.communityA), {
      session: operatorSession,
    })
    assert.equal(forbiddenRead.status, 403)
    const forbiddenWrite = await api(f.app, 'PUT', contactPath(f.communityA), {
      session: operatorSession,
      body: {
        staffAccountId: operatorA,
        qrImageUrl: QR_A,
      },
    })
    assert.equal(forbiddenWrite.status, 403)
    assert.equal(f.db.select().from(communityOperatorContacts).all().length, 0)

    const noCsrf = await saveContact(
      f, f.communityA, operatorA, QR_A, { csrf: false },
    )
    assert.equal(noCsrf.status, 403)

    const unknownCommunity = await saveContact(
      f, randomUUID(), operatorA, QR_A,
    )
    assert.equal(unknownCommunity.status, 404)

    const unknownStaff = await saveContact(
      f, f.communityA, randomUUID(), QR_A,
    )
    assert.equal(unknownStaff.status, 404)

    for (const url of [
      'javascript:alert(1)',
      'data:image/png;base64,AAAA',
      'data:image/svg+xml;base64,PHN2Zz4=',
      'data:image/png;base64,iVBORw0KGgoAAAAA',
      'https://cdn.example.com/qr.png',
      `data:image/png;base64,${'iVBORw0KGgoA'.repeat(60000)}`,
      `https://cdn.example.com/${'x'.repeat(2050)}`,
    ]) {
      const invalidUrl = await saveContact(f, f.communityA, operatorA, url)
      assert.equal(invalidUrl.status, 400, `invalid URL must be refused: ${url.slice(0, 20)}`)
      assert.equal((await errorEnvelope(invalidUrl)).error.code, API_ERROR_CODES.invalidRequest)
    }

    const gridAsContact = await saveContact(
      f, f.communityA, gridId, QR_A,
    )
    assert.equal(gridAsContact.status, 400)

    const operatorNotScoped = await api(f.app, 'PUT', contactPath(f.communityB), {
      session: f.admin,
      body: { staffAccountId: operatorA, qrImageUrl: QR_A },
    })
    assert.equal(operatorNotScoped.status, 409)
    assert.equal((await errorEnvelope(operatorNotScoped)).error.code, API_ERROR_CODES.conflict)

    f.db.update(staffAccounts).set({ status: 'disabled' })
      .where(eq(staffAccounts.id, operatorA)).run()
    const disabledOperator = await saveContact(
      f, f.communityA, operatorA, QR_A,
    )
    assert.equal(disabledOperator.status, 409)

    const noConfigurationToToggle = await api(
      f.app, 'PATCH', enabledPath(f.communityB), { session: f.admin, body: { enabled: false } },
    )
    assert.equal(noConfigurationToToggle.status, 404)

    const anonymousResident = await f.app.request(COMMUNITY_OPERATOR_CONTACT_ROUTES.resident)
    assert.equal(anonymousResident.status, 401)
  } finally {
    f.sqlite.close()
  }
})

/* -------------------------------------------------------------------------- */
/* Revocation hides the entry immediately                                     */
/* -------------------------------------------------------------------------- */

test('removing the operator scope or disabling the account hides the resident entry', async () => {
  const f = await fixture()
  try {
    const operatorA = await createOperator(f, {
      username: 'operator.a', displayName: '王运营', communityIds: [f.communityA],
    })
    const resident = await residentSession(f.app, '居民甲')
    await bindResident(f, resident, f.communityA)
    await saveContact(f, f.communityA, operatorA, QR_A)
    assert.equal((await residentContact(f, resident)).available, true)

    const removed = await api(
      f.app, 'DELETE', `/admin/communities/${f.communityA}/staff/${operatorA}`,
      { session: f.admin },
    )
    assert.equal(removed.status, 204)
    assert.deepEqual(await residentContact(f, resident), { available: false })
    assert.equal((await api(f.app, 'GET', COMMUNITY_OPERATOR_CONTACT_ROUTES.residentImage, { session: resident })).status, 404)
    const afterRevoke = await readContact(await api(f.app, 'GET', contactPath(f.communityA), {
      session: f.admin,
    }))
    assert.equal(afterRevoke.contact?.operatorAuthorized, false)
    assert.equal(afterRevoke.contact?.available, false)

    const relinked = await api(f.app, 'POST', `/admin/communities/${f.communityA}/staff`, {
      session: f.admin,
      body: { staffAccountId: operatorA },
    })
    assert.equal(relinked.status, 201)
    assert.equal((await residentContact(f, resident)).available, true)

    f.db.update(staffAccounts).set({ status: 'disabled' })
      .where(eq(staffAccounts.id, operatorA)).run()
    assert.deepEqual(await residentContact(f, resident), { available: false })
    assert.equal((await api(f.app, 'GET', COMMUNITY_OPERATOR_CONTACT_ROUTES.residentImage, { session: resident })).status, 404)
    const afterDisable = await readContact(await api(f.app, 'GET', contactPath(f.communityA), {
      session: f.admin,
    }))
    assert.equal(afterDisable.contact?.staffStatus, 'disabled')
    assert.equal(afterDisable.contact?.available, false)
  } finally {
    f.sqlite.close()
  }
})
