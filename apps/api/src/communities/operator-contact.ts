import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'

import {
  API_ERROR_CODES,
  communityOperatorContactAdminResponseSchema,
  remoteHttpImageUrlSchema,
  residentOperatorContactResponseSchema,
  type ApiErrorCode,
  type CommunityOperatorContactAdminResponse,
  type CommunityOperatorContact,
  type ResidentOperatorContactResponse,
} from '@sanchuang-dev/local-life-contracts'

import type { AppDatabase } from '../db/client.js'
import {
  auditLogs,
  communities,
  communityOperatorContacts,
  residentCommunityBindings,
  staffAccounts,
  staffCommunityAssignments,
  users,
} from '../db/schema.js'
import type { HttpErrorStatus } from '../http.js'

/** Domain failure carrying the exact HTTP status/envelope code the routes return. */
export class CommunityOperatorContactError extends Error {
  readonly status: HttpErrorStatus
  readonly code: ApiErrorCode

  constructor(status: HttpErrorStatus, code: ApiErrorCode, message: string) {
    super(message)
    this.name = 'CommunityOperatorContactError'
    this.status = status
    this.code = code
  }
}

interface ContactRow {
  communityId: string
  communityName: string
  staffAccountId: string
  staffDisplayName: string | null
  staffUsername: string
  staffRole: string
  staffStatus: 'active' | 'disabled'
  qrImageUrl: string
  enabled: boolean
  updatedAt: Date
}

function readContactRow(db: AppDatabase, communityId: string): ContactRow | undefined {
  return db
    .select({
      communityId: communities.id,
      communityName: communities.name,
      staffAccountId: staffAccounts.id,
      staffDisplayName: users.displayName,
      staffUsername: staffAccounts.username,
      staffRole: staffAccounts.role,
      staffStatus: staffAccounts.status,
      qrImageUrl: communityOperatorContacts.qrImageUrl,
      enabled: communityOperatorContacts.enabled,
      updatedAt: communityOperatorContacts.updatedAt,
    })
    .from(communityOperatorContacts)
    .innerJoin(communities, eq(communityOperatorContacts.communityId, communities.id))
    .innerJoin(staffAccounts, eq(communityOperatorContacts.staffAccountId, staffAccounts.id))
    .innerJoin(users, eq(staffAccounts.userId, users.id))
    .where(eq(communityOperatorContacts.communityId, communityId))
    .get()
}

function hasOperatorScope(
  db: AppDatabase,
  staffAccountId: string,
  communityId: string,
): boolean {
  return Boolean(
    db
      .select({ staffAccountId: staffCommunityAssignments.staffAccountId })
      .from(staffCommunityAssignments)
      .where(and(
        eq(staffCommunityAssignments.staffAccountId, staffAccountId),
        eq(staffCommunityAssignments.communityId, communityId),
        eq(staffCommunityAssignments.assignmentKind, 'operator_scope'),
      ))
      .get(),
  )
}

/**
 * The stored row stays visible to admins even when it is no longer showable, so
 * a revoked operator or disabled account can be repaired instead of silently
 * disappearing. `available` is derived on every read.
 */
function toContact(row: ContactRow, operatorAuthorized: boolean): CommunityOperatorContact {
  const imageUrlValid = remoteHttpImageUrlSchema.safeParse(row.qrImageUrl).success
  return {
    staffAccountId: row.staffAccountId,
    staffDisplayName: row.staffDisplayName,
    staffUsername: row.staffUsername,
    staffStatus: row.staffStatus,
    operatorAuthorized,
    enabled: row.enabled,
    available:
      row.enabled &&
      row.staffStatus === 'active' &&
      row.staffRole === 'operator' &&
      operatorAuthorized &&
      imageUrlValid,
    qrImageUrl: row.qrImageUrl,
    updatedAt: row.updatedAt.toISOString(),
  }
}

export function getCommunityOperatorContact(
  db: AppDatabase,
  communityId: string,
): CommunityOperatorContactAdminResponse {
  const row = readContactRow(db, communityId)
  return communityOperatorContactAdminResponseSchema.parse({
    communityId,
    contact: row ? toContact(row, hasOperatorScope(db, row.staffAccountId, communityId)) : null,
  })
}

export interface SaveCommunityOperatorContactInput {
  communityId: string
  staffAccountId: string
  qrImageUrl: string
  actorUserId: string
}

/**
 * Configure or replace the one contact for a community.
 *
 * Role, account status and `operator_scope` are re-read inside the IMMEDIATE
 * transaction, so a concurrently revoked authorization cannot be persisted.
 */
export function saveCommunityOperatorContact(
  db: AppDatabase,
  input: SaveCommunityOperatorContactInput,
): CommunityOperatorContactAdminResponse {
  const { communityId, staffAccountId, qrImageUrl, actorUserId } = input

  db.transaction((tx) => {
    const community = tx.select({ id: communities.id }).from(communities)
      .where(eq(communities.id, communityId)).get()
    if (!community) {
      throw new CommunityOperatorContactError(404, API_ERROR_CODES.notFound, '社区不存在')
    }

    const staff = tx.select({
      id: staffAccounts.id,
      role: staffAccounts.role,
      status: staffAccounts.status,
    }).from(staffAccounts).where(eq(staffAccounts.id, staffAccountId)).get()
    if (!staff) {
      throw new CommunityOperatorContactError(404, API_ERROR_CODES.notFound, '后台账户不存在')
    }
    if (staff.role !== 'operator') {
      throw new CommunityOperatorContactError(
        400,
        API_ERROR_CODES.invalidRequest,
        '只能选择运营员作为社区企业微信承接人',
      )
    }
    if (staff.status !== 'active') {
      throw new CommunityOperatorContactError(409, API_ERROR_CODES.conflict, '不能选择已停用的运营员')
    }

    const scope = tx.select({ staffAccountId: staffCommunityAssignments.staffAccountId })
      .from(staffCommunityAssignments)
      .where(and(
        eq(staffCommunityAssignments.staffAccountId, staffAccountId),
        eq(staffCommunityAssignments.communityId, communityId),
        eq(staffCommunityAssignments.assignmentKind, 'operator_scope'),
      ))
      .get()
    if (!scope) {
      throw new CommunityOperatorContactError(
        409,
        API_ERROR_CODES.conflict,
        '该运营员未获本社区授权，不能作为本社区承接人',
      )
    }

    const existing = tx.select({ createdAt: communityOperatorContacts.createdAt })
      .from(communityOperatorContacts)
      .where(eq(communityOperatorContacts.communityId, communityId))
      .get()
    const now = new Date()
    if (existing) {
      tx.update(communityOperatorContacts).set({
        staffAccountId,
        qrImageUrl,
        enabled: true,
        updatedByUserId: actorUserId,
        updatedAt: now,
      }).where(eq(communityOperatorContacts.communityId, communityId)).run()
    } else {
      tx.insert(communityOperatorContacts).values({
        communityId,
        staffAccountId,
        qrImageUrl,
        enabled: true,
        updatedByUserId: actorUserId,
        createdAt: now,
        updatedAt: now,
      }).run()
    }
    tx.insert(auditLogs).values({
      id: randomUUID(),
      actorUserId,
      event: 'community.operator_contact_saved',
      targetId: communityId,
      metadata: JSON.stringify({
        staffAccountId,
        replaced: String(Boolean(existing)),
      }),
      createdAt: now,
    }).run()
  }, { behavior: 'immediate' })

  return getCommunityOperatorContact(db, communityId)
}

export interface SetCommunityOperatorContactEnabledInput {
  communityId: string
  enabled: boolean
  actorUserId: string
}

/** Disable or re-enable the configured contact without deleting its operator/URL. */
export function setCommunityOperatorContactEnabled(
  db: AppDatabase,
  input: SetCommunityOperatorContactEnabledInput,
): CommunityOperatorContactAdminResponse {
  const { communityId, enabled, actorUserId } = input

  db.transaction((tx) => {
    const current = tx.select({ enabled: communityOperatorContacts.enabled })
      .from(communityOperatorContacts)
      .where(eq(communityOperatorContacts.communityId, communityId))
      .get()
    if (!current) {
      throw new CommunityOperatorContactError(404, API_ERROR_CODES.notFound, '该社区尚未配置企业微信二维码')
    }
    if (current.enabled === enabled) return
    const now = new Date()
    tx.update(communityOperatorContacts).set({
      enabled,
      updatedByUserId: actorUserId,
      updatedAt: now,
    }).where(eq(communityOperatorContacts.communityId, communityId)).run()
    tx.insert(auditLogs).values({
      id: randomUUID(),
      actorUserId,
      event: enabled
        ? 'community.operator_contact_enabled'
        : 'community.operator_contact_disabled',
      targetId: communityId,
      metadata: null,
      createdAt: now,
    }).run()
  }, { behavior: 'immediate' })

  return getCommunityOperatorContact(db, communityId)
}

/**
 * Resident projection for the caller's confirmed permanent community.
 *
 * The community is never read from the request: `communityId` cannot be supplied
 * by the client, so one resident cannot fetch another community's QR. Any state
 * that makes the saved entry unusable (disabled, account disabled, scope revoked,
 * invalid URL) is reported as `available: false` rather than an expired entry.
 */
export function getResidentOperatorContact(
  db: AppDatabase,
  userId: string,
): ResidentOperatorContactResponse {
  const binding = db.select({ communityId: residentCommunityBindings.communityId })
    .from(residentCommunityBindings)
    .where(and(
      eq(residentCommunityBindings.userId, userId),
      eq(residentCommunityBindings.status, 'confirmed'),
    ))
    .get()
  if (!binding) return { available: false }

  const row = readContactRow(db, binding.communityId)
  if (!row) return { available: false }
  const contact = toContact(row, hasOperatorScope(db, row.staffAccountId, binding.communityId))
  if (!contact.available) return { available: false }

  return residentOperatorContactResponseSchema.parse({
    available: true,
    community: { id: row.communityId, name: row.communityName },
    operatorDisplayName: row.staffDisplayName,
    qrImageUrl: contact.qrImageUrl.trim(),
  })
}
