import type { ActivityVisualConfig, PublicActivityDetail } from '@sanchuang-dev/local-life-contracts'
// Explicit `.ts` keeps this pure helper importable by the Node test runner.
import { resolveActivityPromoCopy, resolveWechatShareImageUrl } from './activityVisual.ts'

/** Minimum WeChat JS-SDK surface required by the real activity share flow. */
export interface WechatShareData {
  title: string
  desc: string
  link: string
  imgUrl: string
}

/** Public activity data the share card is built from. */
export type WechatShareActivity = Pick<PublicActivityDetail, 'title' | 'summary'> & {
  /**
   * Optional so older callers/tests that predate #309 keep working; the real
   * hook always passes the public detail's visual config.
   */
  visualConfig?:
    | Pick<
        ActivityVisualConfig,
        'heroImageUrl' | 'posterImageUrl' | 'promoTitle' | 'promoSubtitle'
      >
    | null
}

export type WechatShareTrace = (stage: string, result?: unknown) => void
type ShareCallbacks = { success?: (result: unknown) => void; fail?: (result: unknown) => void }

export interface WechatSdk {
  config(config: {
    debug: false
    appId: string
    timestamp: number
    nonceStr: string
    signature: string
    jsApiList: string[]
  }): void
  ready(callback: () => void): void
  error(callback: (error: unknown) => void): void
  updateAppMessageShareData(data: WechatShareData & ShareCallbacks): void
  updateTimelineShareData(data: Omit<WechatShareData, 'desc'> & ShareCallbacks): void
}

export function isWechatBrowser(userAgent: string): boolean {
  return /MicroMessenger/i.test(userAgent)
}

/**
 * Build the WeChat payload from the same real URL used by QR and copy.
 * The caller owns invite eligibility; this utility NEVER generates invite codes.
 * With no eligible invite, use the existing activity-only URL.
 *
 * Title/description follow the current activity's promo copy (falling back to
 * the activity title/summary), and the cover uses its publicly reachable poster
 * or hero image, falling back to the bundled legacy artwork. Nothing here is
 * hard-coded to the historical silver-neighbourhood campaign.
 */
export function createWechatActivityShareData(
  activity: WechatShareActivity,
  link: string,
  origin: string,
  baseUrl: string,
): WechatShareData {
  const promo = resolveActivityPromoCopy(activity.visualConfig)
  return {
    title: promo.title ?? activity.title,
    desc: promo.subtitle?.trim() || activity.summary?.trim() || '来社区一起参加活动，认识更多街坊。',
    link,
    imgUrl: resolveWechatShareImageUrl(activity.visualConfig, origin, baseUrl, activity.title),
  }
}

const WECHAT_SDK_SCRIPT = 'https://res.wx.qq.com/open/js/jweixin-1.6.0.js'
let loadingScript: Promise<WechatSdk> | null = null

declare global {
  interface Window {
    wx?: WechatSdk
  }
}

/** One official script per page session; failed loads may be retried. */
export function loadWechatSdk(): Promise<WechatSdk> {
  if (window.wx) return Promise.resolve(window.wx)
  if (loadingScript) return loadingScript

  loadingScript = new Promise<WechatSdk>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = WECHAT_SDK_SCRIPT
    script.async = true
    let finished = false
    const finish = (sdk?: WechatSdk) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      if (sdk) resolve(sdk)
      else {
        script.remove()
        reject(new Error('WeChat JS-SDK failed to load'))
      }
    }
    const timer = window.setTimeout(() => finish(), 10_000)
    script.onload = () => finish(window.wx)
    script.onerror = () => finish()
    document.head.appendChild(script)
  }).catch((error: unknown) => {
    loadingScript = null
    throw error
  })
  return loadingScript
}

export interface JsSdkSignature {
  appId: string
  timestamp: number
  nonceStr: string
  signature: string
}

/**
 * Config and share-menu registration are performed only after wx.ready.
 * wx.error and share API fail callbacks report actual failure to the hook;
 * neither method attempts to launch an unsupported native sharing dialog.
 */
export function configureWechatActivityShare(
  sdk: WechatSdk,
  signature: JsSdkSignature,
  data: WechatShareData,
  isCurrent: () => boolean,
  onError: () => void,
  trace: WechatShareTrace = () => {},
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false
    let ready = false
    const pending = new Set(['friend', 'timeline'])
    const failures: string[] = []
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const fail = (stage: string, result: unknown) => {
      if (settled) return
      if (!isCurrent()) { finish(); return }
      trace(stage, result)
      settled = true
      clearTimeout(timer)
      onError()
      reject(new Error('WeChat JS-SDK: ' + stage))
    }
    const timer = window.setTimeout(() => fail(ready ? 'share.timeout:' + [...pending].join(',') : 'config.timeout', { errMsg: 'callback timeout' }), 10_000)
    const complete = (name: string, outcome: 'success' | 'fail' | 'exception', result: unknown) => {
      if (settled || !isCurrent() || !pending.has(name)) return
      const stage = name + '.' + outcome
      trace(stage, result)
      pending.delete(name)
      if (outcome !== 'success') failures.push(stage)
      if (!pending.size) {
        if (failures.length) {
          settled = true
          clearTimeout(timer)
          onError()
          reject(new Error('WeChat JS-SDK: ' + failures.join(', ')))
        } else finish()
      }
    }
    const callbacks = (name: string): ShareCallbacks => ({
      success: result => complete(name, 'success', result),
      fail: result => complete(name, 'fail', result),
    })
    sdk.error(result => fail('config.error', result))
    sdk.ready(() => {
      if (settled) return
      if (!isCurrent()) { finish(); return }
      if (ready) return
      ready = true
      trace('config.ready')
      try {
        trace('friend.invoke')
        sdk.updateAppMessageShareData({ ...data, ...callbacks('friend') })
      } catch (error) {
        complete('friend', 'exception', error)
      }
      if (settled || !isCurrent()) return
      try {
        trace('timeline.invoke')
        sdk.updateTimelineShareData({
          title: data.title,
          link: data.link,
          imgUrl: data.imgUrl,
          ...callbacks('timeline'),
        })
      } catch (error) {
        complete('timeline', 'exception', error)
      }
    })
    try {
      trace('config.invoke')
      sdk.config({
        debug: false,
        ...signature,
        jsApiList: ['updateAppMessageShareData', 'updateTimelineShareData'],
      })
    } catch (error) {
      fail('config.exception', error)
    }
  })
}
