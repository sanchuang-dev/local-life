import { useEffect, useRef, useState } from 'react'
import { PUBLIC_COMMUNITY_ROUTE, publicCommunityListSchema, type PublicCommunity } from '@sanchuang-dev/local-life-contracts'
import { CampaignSheet } from '../CampaignSheet'
import { useResidentCommunity } from '../../hooks/useResidentCommunity'
import { canOfferConfirmation, confirmationErrorMessage, residentCommunitySummary } from '../../lib/residentCommunity'
import { confirmResidentCommunity } from '../../services/residentCommunity'
import { isLocalApiError } from '../../services/localApi'

type Directory =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; items: PublicCommunity[] }

/** A first binding is explicit and independent of team participation. */
export function InviteCommunityBinding({
  activityCommunityId,
  sessionKey,
  csrfToken,
  onBound,
}: {
  activityCommunityId: string
  sessionKey: string
  csrfToken: string
  onBound: () => void
}) {
  const residency = useResidentCommunity({ sessionKey, authLoading: false })
  const status = residency.state.status === 'ready' ? residency.state.data : null
  const [dismissed, setDismissed] = useState(false)
  const [directory, setDirectory] = useState<Directory>({ status: 'loading' })
  const [retryToken, setRetryToken] = useState(0)
  const [selectedId, setSelectedId] = useState(activityCommunityId)
  const [submitting, setSubmitting] = useState(false)
  const inFlight = useRef(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState<{ id: string; name: string } | null>(null)
  const canConfirm = status !== null && canOfferConfirmation(status) && confirmed === null
  const open = canConfirm && !dismissed
  const selected = directory.status === 'ready'
    ? directory.items.find((item) => item.id === selectedId) ?? null
    : null
  const binding = confirmed ?? status?.binding?.community ?? null

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setDirectory({ status: 'loading' })
    fetch(`/api${PUBLIC_COMMUNITY_ROUTE}`, {
      credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
    }).then(async (response) => {
      if (!response.ok) throw new Error(`社区列表加载失败（HTTP ${response.status}）`)
      const parsed = publicCommunityListSchema.safeParse(await response.json())
      if (!parsed.success) throw new Error('社区列表数据格式异常')
      if (!controller.signal.aborted) setDirectory({ status: 'ready', items: parsed.data.items })
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setDirectory({
        status: 'error',
        message: cause instanceof Error ? cause.message : '社区列表加载失败',
      })
    })
    return () => controller.abort()
  }, [open, retryToken])

  function close() {
    if (!inFlight.current) setDismissed(true)
  }

  async function submit() {
    if (!canConfirm || !open || !selected || inFlight.current) return
    inFlight.current = true
    setSubmitting(true)
    setFailure(null)
    try {
      const result = await confirmResidentCommunity(selected.id, csrfToken)
      setConfirmed(result.binding.community)
      residency.reload()
      onBound()
    } catch (cause) {
      const shaped = isLocalApiError(cause)
        ? { code: cause.code, status: cause.status, message: cause.message }
        : { code: null, status: 0, message: cause instanceof Error ? cause.message : '确认失败' }
      setFailure(confirmationErrorMessage(shaped))
      if (shaped.status === 409) residency.reload()
    } finally {
      inFlight.current = false
      setSubmitting(false)
    }
  }

  if (binding) {
    return binding.id !== activityCommunityId ? (
      <p role="status" className="mx-4 mb-3 rounded-xl bg-amber-50 px-3 py-3 text-[13px] leading-6 text-amber-900">
        你的常驻社区为「{binding.name}」，与本次邀请的社区不同，不能加入本团；仍可浏览活动。
      </p>
    ) : null
  }

  if (residency.state.status === 'error') {
    return (
      <div role="alert" className="mx-4 mb-3 rounded-xl bg-amber-50 px-3 py-3 text-[13px] text-amber-900">
        {residency.state.message}
        <button type="button" className="ml-2 min-h-11 font-semibold underline" onClick={residency.reload}>重新读取</button>
      </div>
    )
  }

  if (status && !canConfirm) {
    return <p role="status" className="mx-4 mb-3 rounded-xl bg-amber-50 px-3 py-3 text-[13px] leading-6 text-amber-900">{residentCommunitySummary(status).detail}</p>
  }

  if (!canConfirm) return null

  return (
    <>
      {dismissed ? (
        <div className="mx-4 mb-3 rounded-xl bg-white px-3 py-3 text-[13px] leading-6 text-slate-700">
          参加本活动前，请先确认常驻社区。
          <button type="button" className="ml-2 min-h-11 font-semibold text-teal-700 underline" onClick={() => setDismissed(false)}>选择社区</button>
        </div>
      ) : null}
      <CampaignSheet
        open={open}
        variant="poster"
        title="请选择您所在的社区"
        onClose={close}
        footer={
          <>
            <button
              type="button"
              disabled={!selected || submitting || !canConfirm}
              onClick={() => void submit()}
              className="activity-themed-cta min-h-12 w-full rounded-xl px-3 text-[15px] font-semibold disabled:opacity-50"
            >
              {submitting ? '正在确认…' : '确认社区'}
            </button>
            <button type="button" disabled={submitting} onClick={close} className="mt-1 min-h-11 w-full text-[13px] text-slate-500">暂不绑定</button>
          </>
        }
      >
        <p className="mb-3 text-[13px] leading-6">请选择您的真实常驻社区。确认后不可自行修改。</p>
        {directory.status === 'loading' ? <p role="status">正在读取社区列表…</p> : null}
        {directory.status === 'error' ? (
          <div role="alert">
            <p>{directory.message}</p>
            <button type="button" className="min-h-11 font-semibold text-teal-700 underline" onClick={() => setRetryToken((value) => value + 1)}>重试</button>
          </div>
        ) : null}
        {directory.status === 'ready' ? (
          directory.items.length === 0 ? <p role="status">暂无可绑定社区</p> : (
            <fieldset className="space-y-2" disabled={submitting}>
              <legend className="sr-only">常驻社区</legend>
              {directory.items.map((item) => (
                <label key={item.id} className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border border-slate-200 px-3 py-2">
                  <input type="radio" name="invite-resident-community" value={item.id} checked={selectedId === item.id} onChange={() => setSelectedId(item.id)} className="h-5 w-5 shrink-0 accent-teal-700" />
                  <span className="min-w-0 flex-1 break-words text-[14px] font-medium text-slate-800">
                    {item.name}
                    {item.id === activityCommunityId ? <span className="block text-[12px] font-normal text-teal-700">本次邀请所属社区</span> : null}
                  </span>
                </label>
              ))}
            </fieldset>
          )
        ) : null}
        {selected && selected.id !== activityCommunityId ? (
          <p role="status" className="mt-3 text-[13px] text-amber-800">选择此社区后，无法加入本次邀请的三人团。</p>
        ) : null}
        {failure ? <p role="alert" className="mt-3 text-[13px] text-red-700">{failure}</p> : null}
      </CampaignSheet>
    </>
  )
}
