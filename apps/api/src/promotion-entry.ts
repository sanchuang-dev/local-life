import { promotionEntrySchema, type PromotionEntry } from '@sanchuang-dev/local-life-contracts'
import type { ApiConfig } from './config.js'

/** WEB_BASE_URL owns the address; known release domains only classify it. */
export function resolvePromotionEntry(config: Pick<ApiConfig, 'webBaseUrl' | 'nodeEnv'>): PromotionEntry | null {
  let url: URL
  try { url = new URL(config.webBaseUrl) } catch { return null }
  if (url.username || url.password || url.search || url.hash || !['http:', 'https:'].includes(url.protocol)) return null
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  const environment = local ? 'local'
    : url.origin === 'https://local-life.3cgroup.cn' && url.pathname === '/' && config.nodeEnv === 'production' ? 'production'
    : url.origin === 'https://local.proto.3cgroup.cn' && url.pathname === '/' ? 'mvp'
    : 'other'
  const result = promotionEntrySchema.safeParse({ url: url.href, environment })
  return result.success ? result.data : null
}
