import { type ReactNode, useEffect, useRef, useState } from 'react'
import { PUBLIC_COMMUNITY_ROUTE, publicCommunityListSchema, type PublicCommunity } from '@sanchuang-dev/local-life-contracts'
import { CampaignSheet } from '../CampaignSheet'
import { useResidentCommunity } from '../../hooks/useResidentCommunity'
import { canOfferConfirmation, confirmationErrorMessage, residentCommunitySummary } from '../../lib/residentCommunity'
import { confirmResidentCommunity } from '../../services/residentCommunity'
import { isLocalApiError, requestLocal } from '../../services/localApi'

type Directory =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; items: PublicCommunity[] }

/** Non-null gate replaces the join action until the resident can actually join. */
export type InviteCommunityGate = {
  label: string
  message?: string
  action?: () => void
}

/** A first binding is explicit and independent of team participation. */
export function InviteCommunityBinding({
  activityCommunityId,
  sessionKey,
  csrfToken,
  onBound,
  children,
}: {
  activityCommunityId: string
  sessionKey: string
  csrfToken: string
  onBound: () => void
  children: (gate: InviteCommunityGate | null) => ReactNode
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
    requestLocal(`/api${PUBLIC_COMMUNITY_ROUTE}`, publicCommunityListSchema, '社区列表', {
      signal: controller.signal,
    }).then((data) => {
      if (!controller.signal.aborted) setDirectory({ status: 'ready', items: data.items })
    }).catch(() => {
      if (!controller.signal.aborted) setDirectory({
        status: 'error',
        message: '社区列表加载失败，请重试。',
      })
    })
    return () => controller.abort()
  }, [open, retryToken])

  function close() {
    if (inFlight.current) return
    setDismissed(true)
    setDirectory({ status: 'loading' })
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
    return children(binding.id === activityCommunityId ? null : {
      label: '无法加入本团',
      message: `你的常驻社区是「${binding.name}」，与活动所属社区不同。`,
    })
  }
  if (residency.state.status === 'error') {
    return children({
      label: '重新读取社区',
      message: '暂时无法读取社区信息。',
      action: residency.reload,
    })
  }
  if (status && !canConfirm) {
    return children({ label: '暂不可参与', message: residentCommunitySummary(status).detail })
  }
  if (!canConfirm) return children({ label: '正在读取社区…' })

  return (
    <>
      {children({ label: '选择社区', action: () => setDismissed(false) })}
      <CampaignSheet
        open={open}
        variant="poster"
        title="选择常驻社区"
        onClose={close}
        footer={
          <>
            <button
              type="button"
              disabled={!selected || submitting || !canConfirm}
              onClick={() => void submit()}
              className="activity-themed-cta min-h-12 w-full rounded-xl px-3 text-[15px] font-semibold disabled:opacity-50"
            >
              {submitting ? '正在绑定…' : '确认绑定'}
            </button>
            <button type="button" disabled={submitting} onClick={close} className="mt-1 min-h-11 w-full text-[13px] text-slate-500">暂不绑定</button>
          </>
        }
      >
        <p className="mb-3 text-[13px] leading-6">绑定后不可自行修改。</p>
        {directory.status === 'loading' ? <p role="status">正在读取社区列表…</p> : null}
        {directory.status === 'error' ? (
          <div role="alert">
            <p>{directory.message}</p>
            <button type="button" className="min-h-11 font-semibold text-teal-700 underline" onClick={() => { setDirectory({ status: 'loading' }); setRetryToken((value) => value + 1) }}>重试</button>
          </div>
        ) : null}
        {directory.status === 'ready' ? (
          directory.items.length === 0 ? <p role="status">暂无可绑定社区</p> : (
            <fieldset className="space-y-2" disabled={submitting}>
              <legend className="sr-only">常驻社区</legend>
              {directory.items.map((item) => (
                <label key={item.id} className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border border-slate-200 px-3 py-2">
                  <input type="radio" name="invite-resident-community" value={item.id} checked={selectedId === item.id} onChange={() => { setSelectedId(item.id); setFailure(null) }} className="h-5 w-5 shrink-0 accent-teal-700" />
                  <span className="min-w-0 flex-1 break-words text-[14px] font-medium text-slate-800">
                    {item.name}
                    {item.id === activityCommunityId ? <span className="block text-[12px] font-normal text-teal-700">活动所在社区</span> : null}
                  </span>
                </label>
              ))}
            </fieldset>
          )
        ) : null}
        {selected && selected.id !== activityCommunityId ? (
          <p role="status" className="mt-3 text-[13px] text-amber-800">绑定此社区后，无法加入本团。</p>
        ) : null}
        {failure ? <p role="alert" className="mt-3 text-[13px] text-red-700">{failure}</p> : null}
      </CampaignSheet>
    </>
  )
}
