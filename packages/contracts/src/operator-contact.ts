import { z } from 'zod'

export const OPERATOR_CONTACT_IMAGE_MAX_BYTES = 512 * 1024
export const OPERATOR_CONTACT_IMAGE_MAX_LENGTH = 4 * Math.ceil(OPERATOR_CONTACT_IMAGE_MAX_BYTES / 3) + 23

// Only bounded raster data URLs from the upload control; never arbitrary external URLs or SVG.
export const operatorContactImageSchema = z.string().max(OPERATOR_CONTACT_IMAGE_MAX_LENGTH).refine((value) => {
  const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value)
  if (!match) return false
  const [, type, content] = match
  if (!content || content.length % 4 !== 0) return false
  const length = content.length / 4 * 3 - (content.endsWith('==') ? 2 : content.endsWith('=') ? 1 : 0)
  return length > 0 && length <= OPERATOR_CONTACT_IMAGE_MAX_BYTES &&
    (type === 'png' ? content.startsWith('iVBORw0KGgo') : content.startsWith('/9j/'))
}, 'invalid or oversized PNG/JPEG image')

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
  residentImage: '/resident-community/operator-contact/image',
} as const

export const OPERATOR_CONTACT_RESIDENT_IMAGE_URL = `/api${COMMUNITY_OPERATOR_CONTACT_ROUTES.residentImage}` as const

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
  /** Lenient admin read: an invalid stored image remains repairable. */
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
  qrImageUrl: operatorContactImageSchema,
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
    qrImageUrl: z.literal(OPERATOR_CONTACT_RESIDENT_IMAGE_URL),
  }),
  z.strictObject({
    available: z.literal(false),
  }),
])
export type ResidentOperatorContactResponse = z.infer<
  typeof residentOperatorContactResponseSchema
>
