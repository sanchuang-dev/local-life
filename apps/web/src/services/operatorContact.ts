import {
  COMMUNITY_OPERATOR_CONTACT_ROUTES,
  residentOperatorContactResponseSchema,
  type ResidentOperatorContactResponse,
} from '@sanchuang-dev/local-life-contracts'
import { API_PREFIX, requestLocal } from './localApi'

/**
 * Read the resident-facing operator Enterprise WeChat contact (#344).
 *
 * The caller cannot pass a community id: the API derives the community from the
 * resident's confirmed permanent binding, so a valid response can never be
 * another community's QR.
 */
export function getResidentOperatorContact(
  signal?: AbortSignal,
): Promise<ResidentOperatorContactResponse> {
  return requestLocal(
    `${API_PREFIX}${COMMUNITY_OPERATOR_CONTACT_ROUTES.resident}`,
    residentOperatorContactResponseSchema,
    '社区运营人员联系方式',
    { signal },
  )
}
