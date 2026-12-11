import { useEffect, useMemo, useState } from 'react'
import {
  API_ROUTES,
  wechatJsSdkSignatureResponseSchema,
  type PublicActivityDetail,
} from '@sanchuang-dev/local-life-contracts'
import { buildActivityShareUrl } from '../components/activity/share'
import {
  configureWechatActivityShare,
  createWechatActivityShareData,
  isWechatBrowser,
  loadWechatSdk,
} from '../components/activity/wechatShare'

// Diagnostics only on the approved MVP origin; never log credentials or invite values.
function safeUrl(value: string): string {
  try {
    const url = new URL(value)
    const keys = [...new Set(url.searchParams.keys())]
    const query = keys.map(key => key === 'activityId' && /^[a-f0-9-]{36}$/i.test(url.searchParams.get(key) ?? '') ? key + '=' + url.searchParams.get(key) : key + '=[redacted]').join('&')
    return url.origin + url.pathname + (query ? '?' + query : '') + (url.hash ? '#[redacted]' : '')
  } catch { return '[invalid URL]' }
}

function safeResult(value: unknown): string {
  const message = value instanceof Error ? value.message :
    value && typeof value === 'object' && 'errMsg' in value ? String(value.errMsg) : typeof value === 'string' ? value : ''
  return message.replace(/https?:\/\/[^\s]+/gi, match => safeUrl(match))
    .replace(/\b(code|state|token|signature|nonceStr|invite|openid|appsecret)\s*[:=]\s*[^\s&,;]+/gi, '$1=[redacted]')
    .slice(0, 400)
}

export type WechatShareStatus = 'outside' | 'idle' | 'loading' | 'ready' | 'error'

/**
 * Both real H5 activity entry points use this hook. It initializes WeChat's
 * native share menu from the page's actual URL, not the invite destination URL.
 * Team eligibility remains in each page's existing shareUrl calculation.
 */
export function useWechatActivityShare(
  activity: PublicActivityDetail | null,
  inviteShareUrl: string | null,
): { isWechat: boolean; status: WechatShareStatus; diagnostic: string[] | null } {
  const isWechat = typeof navigator !== 'undefined' && isWechatBrowser(navigator.userAgent)
  const debug = typeof window !== 'undefined' &&
    window.location.origin === 'https://local.proto.3cgroup.cn' &&
    new URLSearchParams(window.location.search).get('shareDebug') === '1'
  const [diagnostic, setDiagnostic] = useState<string[]>([])
  const [status, setStatus] = useState<WechatShareStatus>(isWechat ? 'idle' : 'outside')

  const activityId = activity?.id ?? null

  // No open team / full / ineligible: share the public activity without an
  // invite parameter. Never carry an old invite code into a new team state.
  const activityOnlyUrl = activityId ? buildActivityShareUrl(activityId, null) : null
  const targetUrl = inviteShareUrl ?? activityOnlyUrl

  const payload = useMemo(() => {
    if (!activity || !targetUrl) return null
    // Share metadata follows *this* activity: promo title/subtitle and its
    // public poster/hero image, with the legacy artwork as the last fallback.
    return createWechatActivityShareData(
      activity,
      targetUrl,
      window.location.origin,
      import.meta.env.BASE_URL,
    )
  }, [activity, targetUrl])

  useEffect(() => {
    if (debug) setDiagnostic([])
    const trace = (stage: string, result?: unknown) => {
      if (!debug) return
      const detail = safeResult(result)
      const line = new Date().toISOString().slice(11, 23) + ' ' + stage + (detail ? ' ' + detail : '')
      console.info('[wechat-share]', line)
      setDiagnostic(previous => [...previous.slice(-39), line])
    }
    if (debug) {
      trace('environment', navigator.userAgent.match(/MicroMessenger\/[0-9.]+/i)?.[0] ?? 'not WeChat')
      trace('platform', /iPhone|iPad/i.test(navigator.userAgent) ? 'iOS' : /Android/i.test(navigator.userAgent) ? 'Android' : 'other')
      const navigation = performance.getEntriesByType('navigation')[0]
      if (navigation) trace('navigation.entry', navigation.name)
      trace('page', window.location.href)
    }
    if (!isWechat) {
      setStatus('outside')
      return
    }
    if (!payload) {
      trace('activity.not_shareable')
      setStatus('idle')
      return
    }

    let current = true
    let failed = false
    setStatus('loading')

    const initialize = async () => {
      try {
        // #122 strictly checks Origin and page URL. The share destination may
        // contain activityId/invite and must NEVER replace the signing URL.
        const signingUrl = window.location.href.split('#')[0]
        trace('signature.request', signingUrl)
        trace('payload.title', payload.title)
        trace('payload.desc', payload.desc)
        trace('payload.link', payload.link)
        trace('payload.imgUrl', payload.imgUrl)
        const response = await fetch(`/api${API_ROUTES.wechatJsSdkSignature}`, {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ url: signingUrl }),
        })
        if (!current) return
        trace('signature.http', String(response.status))
        if (!response.ok) {
          if (debug) {
            const body: unknown = await response.json().catch(() => null)
            if (!current) return
            if (body && typeof body === 'object' && 'error' in body && body.error && typeof body.error === 'object') {
              if ('code' in body.error && typeof body.error.code === 'string') trace('signature.error.code', body.error.code)
              if ('message' in body.error && typeof body.error.message === 'string') trace('signature.error.message', body.error.message)
            }
          }
          throw new Error('WeChat signing unavailable: HTTP ' + response.status)
        }
        const parsed = wechatJsSdkSignatureResponseSchema.safeParse(await response.json())
        if (!current) return
        if (!parsed.success) throw new Error('Invalid WeChat signing response')

        trace('signature.valid', 'appId suffix=' + parsed.data.appId.slice(-6) + ' timestamp=' + parsed.data.timestamp)
        trace('sdk.load', 'jweixin-1.6.0')
        const sdk = await loadWechatSdk()
        if (!current) return
        trace('sdk.loaded')
        await configureWechatActivityShare(
          sdk,
          parsed.data,
          payload,
          () => current,
          () => {
            failed = true
            if (current) setStatus('error')
          },
          (stage, result) => { if (current) trace(stage, result) },
        )
        if (current && !failed) { trace('registration.success'); setStatus('ready') }
      } catch (error) {
        if (current) { trace('registration.error', error); setStatus('error') }
      }
    }

    void initialize()
    return () => { current = false }
  }, [isWechat, payload, debug])

  return { isWechat, status, diagnostic: debug ? diagnostic : null }
}
