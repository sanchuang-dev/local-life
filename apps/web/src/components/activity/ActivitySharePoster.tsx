import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import type { PublicActivityDetail } from '@sanchuang-dev/local-life-contracts'
import { ActivityImage } from './ActivityImage'
import {
  ACTIVITY_THEME_TOKENS,
  resolveActivityPosterCopy,
  resolveActivityPosterImageCandidates,
  resolveActivityThemeKey,
} from './activityVisual'
import { renderInvitePosterPng, type InvitePosterInput } from './invitePosterPng'
import './activityTheme.css'

type ActivitySharePosterProps = {
  activity: PublicActivityDetail
  /** Real activity URL from buildActivityShareUrl, including the team invite. */
  shareUrl: string
  seatsFilled: number | null
  seatsTotal: number | null
}

/** Both invite entry points share a single PNG generator and the same QR URL. */
export function ActivitySharePoster({ activity, shareUrl, seatsFilled, seatsTotal }: ActivitySharePosterProps) {
  const candidates = resolveActivityPosterImageCandidates(
    activity.visualConfig,
    import.meta.env.BASE_URL,
    activity.title,
  )
  const copy = resolveActivityPosterCopy(activity, seatsFilled, seatsTotal)
  const tokens = ACTIVITY_THEME_TOKENS[resolveActivityThemeKey(activity.visualConfig?.themeKey)]
  const progress = activity.community.name + ' · 已有 ' + (seatsFilled ?? 0) + ' / ' + (seatsTotal ?? 3) + ' 位街坊'
  const input: InvitePosterInput = {
    title: copy.title,
    subtitle: copy.subtitle === progress ? '' : copy.subtitle,
    progress,
    artworkCandidates: candidates,
    tokens,
    shareUrl,
  }

  // A new invite, artwork, copy or team status starts a fresh component.
  // A completed old render can never be shown for a different invitation.
  return <RasterInvitePoster key={JSON.stringify(input)} input={input} />
}

function RasterInvitePoster({ input }: { input: InvitePosterInput }) {
  const [source] = useState(input)
  const { tokens, shareUrl } = source
  const qrRef = useRef<HTMLDivElement>(null)
  const [png, setPng] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let current = true
    const qr = qrRef.current?.querySelector('svg')
    if (!qr) {
      setFailed(true)
      return
    }
    void renderInvitePosterPng(source, qr).then(
      (image) => { if (current) setPng(image) },
      () => { if (current) setFailed(true) },
    )
    return () => { current = false }
  }, [source])

  return (
    <div className="mx-auto w-full max-w-[300px] min-w-0">
      {png && !failed ? (
        <>
          <p className="mb-2 text-center text-[15px] font-bold leading-6" style={{ color: tokens.primaryStrong }}>
            长按海报，保存图片或发送给好友
          </p>
          <img
            src={png}
            alt={source.title + '三人团邀请海报，含本场活动专属邀请二维码'}
            className="block h-auto w-full rounded-2xl border shadow-[0_9px_25px_rgba(26,88,62,0.08)]"
            style={{ borderColor: tokens.border, WebkitTouchCallout: 'default', userSelect: 'auto' } as CSSProperties}
            onError={() => setFailed(true)}
          />
        </>
      ) : (
        <>
          <p role="status" className="mb-2 text-center text-[13px] leading-5" style={{ color: tokens.textMuted }}>
            {failed ? '海报生成失败，可扫码或复制邀请链接。' : '正在生成邀请海报…'}
          </p>
          <div className="activity-poster overflow-hidden rounded-2xl border" style={{ backgroundColor: tokens.surfaceMuted, borderColor: tokens.border }}>
            <div className="aspect-[3/4] w-full overflow-hidden" style={{ backgroundColor: tokens.surface }}>
              <ActivityImage candidates={source.artworkCandidates} alt={source.title} className="h-full w-full object-contain" />
            </div>
            <div className="px-3 py-3 text-center">
              <p className="break-words text-[17px] font-bold leading-6" style={{ color: tokens.primaryStrong }}>{source.title}</p>
              {source.subtitle && <p className="mt-1 break-words text-[12px] leading-5">{source.subtitle}</p>}
              <p className="mt-1 break-words text-[12px] leading-5">{source.progress}</p>
              <div className="activity-poster__qr mt-3 max-w-full rounded-xl border bg-white px-3 py-3 text-center">
                <div ref={qrRef} className="mx-auto w-fit max-w-full bg-white">
                  <QRCodeSVG
                    value={shareUrl}
                    size={148}
                    level="H"
                    marginSize={4}
                    fgColor={tokens.primaryStrong}
                    bgColor="#FFFFFF"
                    title="本场活动邀请二维码"
                  />
                </div>
                <p className="mt-2 text-[12px] font-semibold" style={{ color: tokens.primaryStrong }}>扫码加入三人团</p>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
