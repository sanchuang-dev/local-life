import { API_ROUTES, promotionEntrySchema } from '@sanchuang-dev/local-life-contracts'
import { parsePayload, requestLocalJson } from './localApi'

export async function getPromotionEntry(signal?: AbortSignal) {
  return parsePayload(promotionEntrySchema, await requestLocalJson('/api' + API_ROUTES.adminPromotionEntry, { signal }), '推广入口')
}
