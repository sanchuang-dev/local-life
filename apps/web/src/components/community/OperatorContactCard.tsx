import { useState } from 'react'
import { QrCode } from 'lucide-react'
import type { OperatorContactState } from '../../hooks/useOperatorContact'

type OperatorContactCardProps = {
  state: OperatorContactState
  onReload: () => void
}

/**
 * Resident-facing Enterprise WeChat add-contact entry (#344).
 *
 * This is deliberately a personal add-contact QR, never a group QR or a
 * promotion QR (#345). An unconfigured/disabled/revoked entry is not rendered at
 * all; a failed image load is reported instead of showing a broken image or
 * implying that scanning would work.
 */
export function OperatorContactCard({ state, onReload }: OperatorContactCardProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)

  if (state.status === 'idle' || state.status === 'loading' || state.status === 'hidden') {
    return null
  }

  if (state.status === 'error') {
    return (
      <section className="mt-3 rounded-2xl border border-slate-100 bg-white p-4 shadow-sm" role="status">
        <p className="text-[13px] leading-5 text-slate-500">{state.message}</p>
        <button
          type="button"
          onClick={onReload}
          className="mt-2 min-h-[44px] text-[13px] font-semibold text-[#116d63] underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#116d63]"
        >
          重新读取
        </button>
      </section>
    )
  }

  const { community, operatorDisplayName, qrImageUrl } = state.data
  const failed = failedUrl === qrImageUrl

  return (
    <section
      aria-labelledby="operator-contact-heading"
      className="mt-3 rounded-2xl border border-slate-100 bg-white p-4 shadow-sm"
    >
      <div className="flex items-center gap-2">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-[#e8f6f0] text-[#116d63]" aria-hidden="true">
          <QrCode size={19} />
        </span>
        <div className="min-w-0">
          <h2 id="operator-contact-heading" className="text-[15px] font-semibold text-slate-900">
            联系社区运营人员
          </h2>
          <p className="mt-0.5 text-[12px] leading-5 text-slate-400">
            {community.name}
            {operatorDisplayName ? ` · ${operatorDisplayName}` : ''}
          </p>
        </div>
      </div>

      {failed ? (
        <p className="mt-3 rounded-xl border border-[#f0d5bd] bg-[#fff7f0] p-3 text-[12px] leading-5 text-[#7a4a2c]" role="status">
          二维码图片暂时无法加载，请稍后刷新页面重试。
        </p>
      ) : (
        <div className="mx-auto mt-3 w-full max-w-[220px] overflow-hidden rounded-xl border border-slate-100 bg-white p-2">
          <img
            src={qrImageUrl}
            alt={`${community.name}运营人员企业微信二维码`}
            className="aspect-square w-full object-contain"
            loading="lazy"
            decoding="async"
            onError={() => setFailedUrl(qrImageUrl)}
          />
        </div>
      )}

      <p className="mt-3 text-center text-[12px] leading-5 text-slate-500">
        使用企业微信扫码添加社区运营人员
      </p>
      <p className="mt-1 text-center text-[11px] leading-4 text-slate-400">
        这是个人联系入口，不是微信群二维码。
      </p>
    </section>
  )
}
