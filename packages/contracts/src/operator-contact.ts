import { z } from 'zod'

import { remoteHttpImageUrlSchema } from './media.js'

/**
 * Community operator Enterprise WeChat QR entry (#344 LL-OPS-003).
 *
 * One community has at most ONE explicitly configured operator QR. The chosen
 * operator is always an existing `staff_accounts` row with role `operator` and
 * an `operator_scope` assignment to that community; there is no second identity
 * system and no automatic selection among several authorized operators.
 *
 * This is a *contact* entry, not group management: only a personal Enterprise
 * WeChat add-contact QR image is stored. Promotion QRs belong to #345.
 */

const isoTimestamp = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, 'must be an ISO-8601 UTC timestamp')

export const COMMUNITY_OPERATOR_CONTACT_ROUTES = {
  /** Admin read/write of the one configured contact (PUT replaces). */
  admin: '/admin/communities/:communityId/operator-contact',
  /** Admin disable/enable of the stored contact. */
  adminEnabled: '/admin/communities/:communityId/operator-contact/enabled',
  /** Resident read derived from the caller's confirmed permanent community. */
  resident: '/resident-community/operator-contact',
} as const

export const communityOperatorContactSchema = z.strictObject({
  staffAccountId: z.string().uuid(),
  staffDisplayName: z.string().nullable(),
  staffUsername: z.string().min(1),
  staffStatus: z.enum(['active', 'disabled']),
  /** The chosen operator still holds `operator_scope` for this community. */
  operatorAuthorized: z.boolean(),
  enabled: z.boolean(),
  /** The contact can actually be shown to residents right now. */
  available: z.boolean(),
  /** Lenient read: an invalid stored URL must remain repairable by an admin. */
  qrImageUrl: z.string().min(1),
  updatedAt: isoTimestamp,
})
export type CommunityOperatorContact = z.infer<typeof communityOperatorContactSchema>

export const communityOperatorContactAdminResponseSchema = z.strictObject({
  communityId: z.string().uuid(),
  contact: communityOperatorContactSchema.nullable(),
})
export type CommunityOperatorContactAdminResponse = z.infer<
  typeof communityOperatorContactAdminResponseSchema
>

export const saveCommunityOperatorContactRequestSchema = z.strictObject({
  staffAccountId: z.string().uuid(),
  qrImageUrl: remoteHttpImageUrlSchema,
})
export type SaveCommunityOperatorContactRequest = z.infer<
  typeof saveCommunityOperatorContactRequestSchema
>

export const setCommunityOperatorContactEnabledRequestSchema = z.strictObject({
  enabled: z.boolean(),
})
export type SetCommunityOperatorContactEnabledRequest = z.infer<
  typeof setCommunityOperatorContactEnabledRequestSchema
>

/**
 * Resident projection. The community and operator are always resolved from the
 * server-side session and binding; the resident cannot ask for another
 * community's QR. `available: false` is also the answer for no binding, no
 * configuration, a disabled contact, a disabled operator account or a revoked
 * operator scope, so no stale entry can be shown.
 */
export const residentOperatorContactResponseSchema = z.discriminatedUnion('available', [
  z.strictObject({
    available: z.literal(true),
    community: z.strictObject({
      id: z.string().uuid(),
      name: z.string().min(1),
    }),
    operatorDisplayName: z.string().nullable(),
    qrImageUrl: remoteHttpImageUrlSchema,
  }),
  z.strictObject({
    available: z.literal(false),
  }),
])
export type ResidentOperatorContactResponse = z.infer<
  typeof residentOperatorContactResponseSchema
>
