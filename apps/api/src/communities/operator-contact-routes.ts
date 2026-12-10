import type { z } from 'zod'
import type { Hono } from 'hono'
import { eq } from 'drizzle-orm'
import { bodyLimit } from 'hono/body-limit'

import {
  API_ERROR_CODES,
  COMMUNITY_OPERATOR_CONTACT_ROUTES,
  OPERATOR_CONTACT_IMAGE_MAX_LENGTH,
  saveCommunityOperatorContactRequestSchema,
  setCommunityOperatorContactEnabledRequestSchema,
  type ApiErrorCode,
} from '@sanchuang-dev/local-life-contracts'

import type { ApiConfig } from '../config.js'
import type { AppDatabase } from '../db/client.js'
import { communities } from '../db/schema.js'
import type { AppBindings, AppContext, AuthSession, HttpErrorStatus } from '../http.js'
import {
  CommunityOperatorContactError,
  getCommunityOperatorContact,
  saveCommunityOperatorContact,
  setCommunityOperatorContactEnabled,
} from './operator-contact.js'

export interface CommunityOperatorContactRouteDeps {
  db: AppDatabase
  config: ApiConfig
  fail: (c: AppContext, status: HttpErrorStatus, code: ApiErrorCode, message: string) => Response
  validCsrf: (c: AppContext, config: ApiConfig, session?: AuthSession | null) => boolean
  bodySchemaError: <T>(value: unknown, schema: z.ZodType<T>) => T | null
}

/**
 * Admin surface for the one operator Enterprise WeChat contact (#344).
 *
 * Only a platform admin may read or mutate it: the configured operator is the
 * resident-facing 承接人, not an ordinary operator-editable profile field.
 * CSRF and trusted-Origin checks are the same as every other admin write.
 */
export function registerCommunityOperatorContactRoutes(
  app: Hono<AppBindings>,
  deps: CommunityOperatorContactRouteDeps,
): void {
  const { db, config, fail, validCsrf, bodySchemaError } = deps

  const failWithDomainError = (c: AppContext, error: unknown): Response => {
    if (error instanceof CommunityOperatorContactError) {
      return fail(c, error.status, error.code, error.message)
    }
    throw error
  }

  const requireAdmin = (c: AppContext): AuthSession | Response => {
    const session = c.get('authSession')
    if (!session?.staff) {
      return fail(c, 401, API_ERROR_CODES.unauthorized, '请先登录管理后台')
    }
    if (session.staff.role !== 'admin') {
      return fail(c, 403, API_ERROR_CODES.forbidden, '只有管理员可以配置社区企业微信承接人')
    }
    return session
  }

  app.get(COMMUNITY_OPERATOR_CONTACT_ROUTES.admin, (c) => {
    const session = requireAdmin(c)
    if (session instanceof Response) return session
    const communityId = c.req.param('communityId')
    const community = db.select({ id: communities.id }).from(communities)
      .where(eq(communities.id, communityId)).get()
    if (!community) return fail(c, 404, API_ERROR_CODES.notFound, '社区不存在')
    c.header('Cache-Control', 'no-store')
    try {
      return c.json(getCommunityOperatorContact(db, communityId))
    } catch (error) {
      return failWithDomainError(c, error)
    }
  })

  app.put(COMMUNITY_OPERATOR_CONTACT_ROUTES.admin, bodyLimit({
    maxSize: OPERATOR_CONTACT_IMAGE_MAX_LENGTH + 1024,
    onError: (c) => fail(c, 400, API_ERROR_CODES.invalidRequest, '二维码图片过大（不超过 512 KB）'),
  }), async (c) => {
    const session = requireAdmin(c)
    if (session instanceof Response) return session
    if (!validCsrf(c, config, session)) {
      return fail(c, 403, API_ERROR_CODES.forbidden, 'CSRF 校验失败')
    }
    const communityId = c.req.param('communityId')
    const body = bodySchemaError(
      await c.req.json().catch(() => null),
      saveCommunityOperatorContactRequestSchema,
    )
    if (!body) {
      return fail(c, 400, API_ERROR_CODES.invalidRequest, '运营人员或二维码图片不正确')
    }
    try {
      return c.json(saveCommunityOperatorContact(db, {
        communityId,
        staffAccountId: body.staffAccountId,
        qrImageUrl: body.qrImageUrl,
        actorUserId: session.userId,
      }))
    } catch (error) {
      return failWithDomainError(c, error)
    }
  })

  app.patch(COMMUNITY_OPERATOR_CONTACT_ROUTES.adminEnabled, async (c) => {
    const session = requireAdmin(c)
    if (session instanceof Response) return session
    if (!validCsrf(c, config, session)) {
      return fail(c, 403, API_ERROR_CODES.forbidden, 'CSRF 校验失败')
    }
    const communityId = c.req.param('communityId')
    const body = bodySchemaError(
      await c.req.json().catch(() => null),
      setCommunityOperatorContactEnabledRequestSchema,
    )
    if (!body) {
      return fail(c, 400, API_ERROR_CODES.invalidRequest, '配置状态不正确')
    }
    try {
      return c.json(setCommunityOperatorContactEnabled(db, {
        communityId,
        enabled: body.enabled,
        actorUserId: session.userId,
      }))
    } catch (error) {
      return failWithDomainError(c, error)
    }
  })
}
