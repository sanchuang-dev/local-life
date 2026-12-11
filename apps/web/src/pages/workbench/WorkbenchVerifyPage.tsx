import { useCallback, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { BadgeCheck, CircleSlash, ScanLine, TicketCheck } from 'lucide-react'
import {
  ACTIVITY_ROUTES,
  publicActivityListResponseSchema,
  type AdminActivityCheckinList,
  type ActivityCheckin,
  type PublicActivitySummary,
  type RewardRedeemResponse,
  type RewardRedeemPreview,
} from '@sanchuang-dev/local-life-contracts'
import { useStaffSession } from '../../hooks/useStaffSession'
import { DrawRedeemPanel } from '../../components/activity/DrawRedeemPanel'
import { useAsyncResource } from '../../hooks/useAsyncResource'
import { StaffGate, StaffIdentityCard } from '../../components/crm/StaffGate'
import {
  CrmBadge,
  EmptyBlock,
  ErrorBlock,
  Field,
  InfoRow,
  LoadingBlock,
  PageSection,
  StatusNotice,
  TextLink,
  inputClassName,
  primaryButtonClassName,
  secondaryButtonClassName,
} from '../../components/crm/WorkbenchUi'
import { formatCrmDateTime } from '../../components/crm/crmLabels'
import {
  formatRewardDateTime,
  isCredentialCodeShaped,
  normaliseCredentialCode,
} from '../../components/activity/rewardLabels'
import {
  getAdminRewardOverview,
  isRewardApiError,
  listActivityCheckins,
  redeemCredentialCode,
  revokeCheckin,
  previewRewardRedemption,
} from '../../services/rewards'

/** Priorities for the field flow: redeem a code, then inspect check-in records. */
type VerifyTab = 'redeem' | 'checkins' | 'draw'

const MAX_CODE_LENGTH = 10

/**
 * 网格员移动端 · 礼品核销与签到记录。
 *
 * Team prize redemption and check-in records:
 *
 * 1. **核销凭据码** — preview the code, then `POST /rewards/redeem` to confirm. The
 *    code resolves the activity and its community on the server; the worker never
 *    picks an activity first, and an out-of-scope code is a real 403.
 * 2. **参与者签到记录** — list an activity's check-ins
 *    (`GET /admin/activities/:id/checkins`), review records, or revoke
 *    a wrong one with a mandatory reason. Self check-ins are already effective.
 *
 * Role and community scope are never read from local state: they come from
 * `/auth/session`, and the API re-checks the scope on every call. The activity
 * picker uses the *public* activity list because `/admin/activities` correctly
 * rejects a grid worker with 403; the reward endpoints then enforce the real
 * community scope, and a 403 is rendered as a real 403.
 */
export function WorkbenchVerifyPage() {
  return (
    <StaffGate>
      <VerifyView />
    </StaffGate>
  )
}

function VerifyView() {
  const [searchParams, setSearchParams] = useSearchParams()
  const [tab, setTab] = useState<VerifyTab>('redeem')

  const activityParam = searchParams.get('activityId')
  const activities = useAsyncResource<PublicActivitySummary[]>('public-activities', async (signal) => {
    const response = await fetch(`/api${ACTIVITY_ROUTES.publicList}`, {
      signal,
      credentials: 'include',
      cache: 'no-store',
    })
    if (!response.ok) throw new Error(`活动列表请求失败（HTTP ${response.status}）`)
    const parsed = publicActivityListResponseSchema.safeParse(await response.json())
    if (!parsed.success) throw new Error('活动列表数据格式异常，无法安全展示')
    return parsed.data.items
  })

  const activityList = activities.state.status === 'ready' ? activities.state.data : []
  const activeActivity =
    activityList.find((item) => item.id === activityParam) ?? activityList[0] ?? null

  const selectActivity = (activityId: string) => {
    const next = new URLSearchParams(searchParams)
    next.set('activityId', activityId)
    setSearchParams(next, { replace: true })
  }

  return (
    <div className="px-4 pb-8 pt-4">
      <div className="flex items-start gap-3">
        <span
          className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#e8f6f0] text-[#388b77]"
          aria-hidden="true"
        >
          <ScanLine size={24} strokeWidth={1.7} />
        </span>
        <div className="min-w-0">
          <h1 className="text-[20px] font-semibold tracking-tight text-slate-900">现场核销</h1>
          <p className="mt-0.5 text-[12px] text-slate-500">
            团队礼品 · 签到记录 · 抽奖
          </p>
        </div>
      </div>

      <div className="mt-4">
        <StaffIdentityCard />
      </div>

      <div className="mt-4 grid grid-cols-3 rounded-xl bg-slate-100 p-1">
        <button
          type="button"
          aria-pressed={tab === 'redeem'}
          onClick={() => setTab('redeem')}
          className={`min-h-11 rounded-lg px-3 text-[13px] font-bold transition ${
            tab === 'redeem' ? 'bg-white text-teal-700 shadow-sm' : 'text-slate-500'
          }`}
        >
          礼品核销
        </button>
        <button
          type="button"
          aria-pressed={tab === 'checkins'}
          onClick={() => setTab('checkins')}
          className={`min-h-11 rounded-lg px-3 text-[13px] font-bold transition ${
            tab === 'checkins' ? 'bg-white text-teal-700 shadow-sm' : 'text-slate-500'
          }`}
        >
          签到记录
        </button>
        <button
          type="button"
          aria-pressed={tab === 'draw'}
          onClick={() => setTab('draw')}
          className={`min-h-11 rounded-lg px-2 text-[12px] font-bold transition ${
            tab === 'draw' ? 'bg-white text-teal-700 shadow-sm' : 'text-slate-500'
          }`}
        >
          抽奖核销
        </button>
      </div>

      {tab === 'redeem' ? (
        <RedeemPanel
          onRedeemed={(result) => {
            selectActivity(result.grant.activityId)
          }}
        />
      ) : tab === 'draw' ? (
        <DrawRedeemPanel
          activities={activityList}
          activityId={activeActivity?.id ?? null}
          onSelectActivity={selectActivity}
        />
      ) : (
        <CheckinPanel
          activities={activities.state}
          onRetryActivities={activities.reload}
          activeActivity={activeActivity}
          onSelectActivity={selectActivity}
        />
      )}

      <div className="mt-5">
        <TextLink to="/workbench/leads">返回我的线索</TextLink>
      </div>
    </div>
  )
}

/* --------------------------------- Redeem --------------------------------- */

function RedeemPanel({ onRedeemed }: { onRedeemed: (result: RewardRedeemResponse) => void }) {
  const { session } = useStaffSession()
  const [code, setCode] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const [preview, setPreview] = useState<{ code: string; data: RewardRedeemPreview } | null>(null)
  const [result, setResult] = useState<RewardRedeemResponse | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const normalised = normaliseCredentialCode(code)
  const shaped = isCredentialCodeShaped(normalised)
  const confirmedPreview = preview?.code === normalised ? preview.data : null

  const submit = async () => {
    if (inFlight.current || !shaped) return
    const csrfToken = session?.csrfToken
    if (!csrfToken) {
      setFailure('登录已失效，请重新登录。')
      return
    }
    inFlight.current = true
    setBusy(true)
    setFailure(null)
    setResult(null)
    try {
      if (!confirmedPreview) {
        const data = await previewRewardRedemption(csrfToken, normalised)
        setPreview({ code: normalised, data })
      } else {
        const response = await redeemCredentialCode(csrfToken, normalised, note.trim() || undefined)
        setResult(response)
        setCode('')
        setNote('')
        setPreview(null)
        onRedeemed(response)
      }
    } catch (cause) {
      setPreview(null)
      setFailure(isRewardApiError(cause) && cause.code === 'reward_already_redeemed'
        ? '该核销码已使用，请勿重复发放。'
        : isRewardApiError(cause) && cause.code === 'forbidden'
          ? '你无权核销该社区的礼品。'
          : cause instanceof Error ? cause.message : '操作未完成，请核对记录后重试。')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return (
    <section className="mt-4 rounded-2xl border border-slate-100 bg-white p-4 shadow-sm">
      <p className="flex items-center gap-1.5 text-[15px] font-semibold text-slate-800">
        <TicketCheck size={17} className="shrink-0 text-teal-700" aria-hidden="true" />
        礼品核销
      </p>
      <Field label="居民核销码" htmlFor="redeem-code" required hint="10 位字母或数字">
        <input
          id="redeem-code"
          name="code"
          value={code}
          disabled={busy}
          onChange={(event) => {
            setCode(event.target.value.toUpperCase())
            setPreview(null)
            setResult(null)
            setFailure(null)
          }}
          inputMode="text"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={MAX_CODE_LENGTH + 4}
          placeholder="输入核销码"
          className={`${inputClassName} font-mono tracking-[0.15em] uppercase`}
        />
      </Field>

      {confirmedPreview ? (
        <div className="mt-3">
          <StatusNotice tone="success">凭据有效，请核对礼品后确认发放。</StatusNotice>
          <dl className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-100 bg-white px-3.5">
            <InfoRow label="礼品" value={`${confirmedPreview.prizeName} × ${confirmedPreview.quantity}`} />
            <InfoRow label="领取人" value={confirmedPreview.recipientDisplayName ?? '未记录'} />
            <InfoRow label="团队" value={confirmedPreview.teamId.slice(-8)} />
            <InfoRow label="有效期至" value={formatRewardDateTime(confirmedPreview.expiresAt)} />
          </dl>
          <Field label="备注（选填）" htmlFor="redeem-note">
            <input id="redeem-note" value={note} disabled={busy} onChange={(event) => setNote(event.target.value)} maxLength={200} className={inputClassName} />
          </Field>
        </div>
      ) : null}

      <div className="mt-4">
        <button type="button" onClick={() => void submit()} disabled={busy || !shaped} className={primaryButtonClassName}>
          <BadgeCheck size={17} aria-hidden="true" />
          {busy ? '处理中…' : confirmedPreview ? '确认发放' : '检查核销码'}
        </button>
      </div>

      {failure ? <div className="mt-3"><StatusNotice tone="error">{failure}</StatusNotice></div> : null}
      {result ? (
        <div className="mt-3 space-y-2">
          <StatusNotice tone="success">{result.redeemed ? '发放已确认，核销成功。' : '该凭据已核销，请勿重复发放。'}</StatusNotice>
          <dl className="divide-y divide-slate-100 rounded-xl border border-slate-100 bg-white px-3.5">
            <InfoRow label="礼品" value={`${result.grant.prizeName} × ${result.grant.quantity}`} />
            <InfoRow label="领取人" value={result.grant.recipientDisplayName ?? '未记录'} />
            <InfoRow label="核销时间" value={formatRewardDateTime(result.grant.redeemedAt)} />
          </dl>
        </div>
      ) : null}
    </section>
  )
}

/* -------------------------------- Check-ins -------------------------------- */

function CheckinPanel({
  activities,
  onRetryActivities,
  activeActivity,
  onSelectActivity,
}: {
  activities: ReturnType<typeof useAsyncResource<PublicActivitySummary[]>>['state']
  onRetryActivities: () => void
  activeActivity: PublicActivitySummary | null
  onSelectActivity: (activityId: string) => void
}) {
  const activityId = activeActivity?.id ?? null
  const checkins = useAsyncResource<AdminActivityCheckinList | 'no_plan'>(
    activityId ? `checkins:${activityId}` : 'checkins:none',
    async (signal) => {
      if (!activityId) throw new Error('尚未选择活动')
      try {
        return await listActivityCheckins(activityId, signal)
      } catch (cause) {
        // A published activity without a frozen reward plan answers 409 on the
        // overview and has no reward scope at all; that is information, not a
        // crash. Real 401/403/404 still surface as errors.
        if (isRewardApiError(cause) && cause.status === 409) return 'no_plan'
        throw cause
      }
    },
  )

  const overview = useAsyncResource<{ planConfigured: boolean; prizeName: string | null }>(
    activityId ? `overview:${activityId}` : 'overview:none',
    async (signal) => {
      if (!activityId) throw new Error('尚未选择活动')
      try {
        const data = await getAdminRewardOverview(activityId, signal)
        return {
          planConfigured: data.planConfigured,
          prizeName: data.plan?.prizeName ?? null,
        }
      } catch (cause) {
        if (isRewardApiError(cause) && cause.status === 409) {
          return { planConfigured: false, prizeName: null }
        }
        throw cause
      }
    },
  )

  const planName = overview.state.status === 'ready' ? overview.state.data.prizeName : null
  const list = checkins.state.status === 'ready' && checkins.state.data !== 'no_plan'
    ? checkins.state.data
    : null

  return (
    <section className="mt-4">
      <PageSection title="选择活动" >
        {activities.status === 'loading' ? <LoadingBlock label="正在读取活动列表…" /> : null}
        {activities.status === 'error' ? (
          <ErrorBlock message={activities.message} onRetry={onRetryActivities} />
        ) : null}
        {activities.status === 'ready' && activities.data.length === 0 ? (
          <EmptyBlock
            title="当前没有已发布活动"
            description="暂无可查看的签到活动。"
          />
        ) : null}
        {activities.status === 'ready' && activities.data.length > 0 ? (
          <ul className="grid gap-2">
            {activities.data.map((activity) => {
              const selected = activity.id === activityId
              return (
                <li key={activity.id}>
                  <button
                    type="button"
                    aria-pressed={selected}
                    onClick={() => onSelectActivity(activity.id)}
                    className={`w-full rounded-2xl border px-3.5 py-3 text-left transition-colors ${
                      selected
                        ? 'border-teal-500 bg-[#f2f9f5]'
                        : 'border-slate-100 bg-white hover:border-teal-200'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="min-w-0 break-words text-[13px] font-semibold text-slate-800">
                        {activity.title}
                      </span>
                      {selected ? <CrmBadge tone="teal">已选择</CrmBadge> : null}
                    </div>
                    <span className="mt-0.5 block truncate text-[11px] text-slate-400">
                      {activity.community.name} · {formatCrmDateTime(activity.startsAt)} 起
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        ) : null}
      </PageSection>

      {activityId ? (
        <PageSection title="签到记录" note={planName ? `礼品：${planName}` : undefined}>
          {checkins.state.status === 'loading' ? (
            <LoadingBlock label="正在读取签到记录…" />
          ) : null}

          {checkins.state.status === 'error' ? (
            <ErrorBlock
              message={checkins.state.message}
              onRetry={checkins.reload}
              title="签到记录读取失败"
            />
          ) : null}

          {checkins.state.status === 'ready' && checkins.state.data === 'no_plan' ? (
            <EmptyBlock
              title="暂无签到奖励"
              description="本活动未开放签到奖励。"
            />
          ) : null}

          {list && list.items.length === 0 ? (
            <EmptyBlock
              title="还没有签到记录"
              description="居民签到后会显示在这里。"
            />
          ) : null}

          {list && list.items.length > 0 ? (
            <>
              <div className="mb-3 grid grid-cols-2 gap-2">
                <Stat label="已签到" value={list.counts.valid} tone="teal" />
                <Stat label="已撤销" value={list.counts.revoked} tone="amber" />
              </div>
              <ul className="grid gap-2.5">
                {list.items.map((checkin) => (
                  <CheckinRow
                    key={checkin.id}
                    checkin={checkin}
                    activityId={activityId}
                    onChanged={() => {
                      checkins.reload()
                      overview.reload()
                    }}
                  />
                ))}
              </ul>
            </>
          ) : null}
        </PageSection>
      ) : null}
    </section>
  )
}

function Stat({ label, value, tone }: { label: string; value: number; tone: 'teal' | 'mint' | 'amber' }) {
  const toneClass =
    tone === 'mint'
      ? 'border-teal-100 bg-[#f2f9f5] text-[#225c4c]'
      : tone === 'amber'
        ? 'border-[#f2dcc0] bg-[#fffaf2] text-[#8a6132]'
        : 'border-slate-100 bg-white text-slate-700'
  return (
    <div className={`rounded-xl border px-2 py-2.5 text-center ${toneClass}`}>
      <p className="text-[18px] font-semibold leading-none">{value}</p>
      <p className="mt-1 text-[11px] font-medium">{label}</p>
    </div>
  )
}

function CheckinRow({
  checkin,
  activityId,
  onChanged,
}: {
  checkin: ActivityCheckin
  activityId: string
  onChanged: () => void
}) {
  const { session } = useStaffSession()
  const [busy, setBusy] = useState<'revoke' | null>(null)
  const [revoking, setRevoking] = useState(false)
  const [reason, setReason] = useState('')
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null)

  const revoked = checkin.status === 'revoked'

  const run = useCallback(
    async (revokeReason: string) => {
      const csrfToken = session?.csrfToken
      if (!csrfToken) {
        setNotice({ tone: 'error', text: '登录状态已失效，请重新登录。' })
        return
      }
      setBusy('revoke')
      setNotice(null)
      try {
        await revokeCheckin(csrfToken, activityId, checkin.id, revokeReason)
        setNotice({ tone: 'success', text: '签到已撤销。' })
        setRevoking(false)
        setReason('')
        onChanged()
      } catch (cause) {
        setNotice({
          tone: 'error',
          text: cause instanceof Error ? cause.message : '操作未完成，请稍后重试。',
        })
      } finally {
        setBusy(null)
      }
    },
    [activityId, checkin.id, onChanged, session?.csrfToken],
  )

  const reasonValid = reason.trim().length >= 2

  return (
    <li className="rounded-2xl border border-slate-100 bg-white p-3.5 shadow-sm">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-[14px] font-semibold text-slate-800">
            {checkin.displayName}
            {checkin.seatNo !== null ? (
              <span className="ml-1 text-[11px] font-medium text-slate-400">
                {checkin.seatNo} 号位
              </span>
            ) : null}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-400">
            签到 {formatCrmDateTime(checkin.checkedInAt)}
            {checkin.verifiedAt ? ` · 历史核验 ${formatCrmDateTime(checkin.verifiedAt)}` : ''}
          </p>
        </div>
        {revoked ? (
          <CrmBadge tone="rose">已撤销</CrmBadge>
        ) : (
          <CrmBadge tone="mint">已签到</CrmBadge>
        )}
      </div>

      {revoked ? (
        <p className="mt-2 rounded-lg bg-rose-50 px-2.5 py-2 text-[11px] leading-[18px] text-rose-700">
          撤销原因：{checkin.revokeReason ?? '未填写'}
        </p>
      ) : null}

      {!revoked ? (
        <div className="mt-2.5 flex flex-wrap gap-2">
          {revoking ? null : (
            <button
              type="button"
              onClick={() => {
                setRevoking(true)
                setNotice(null)
              }}
              disabled={busy !== null}
              className={`${secondaryButtonClassName} min-h-11`}
            >
              <CircleSlash size={15} aria-hidden="true" />
              撤销签到
            </button>
          )}
        </div>
      ) : null}

      {revoking ? (
        <div className="mt-2.5 rounded-xl bg-slate-50 p-3">
          <Field label="撤销原因" htmlFor={`revoke-${checkin.id}`} required hint="请输入撤销原因">
            <input
              id={`revoke-${checkin.id}`}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={200}
              placeholder="例如 重复或异常签到"
              className={inputClassName}
            />
          </Field>
          <div className="mt-2.5 flex gap-2">
            <button
              type="button"
              onClick={() => void run(reason.trim())}
              disabled={!reasonValid || busy !== null}
              className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-4 text-[13px] font-semibold text-white disabled:opacity-50"
            >
              {busy === 'revoke' ? '撤销中…' : '确认撤销'}
            </button>
            <button
              type="button"
              onClick={() => {
                setRevoking(false)
                setReason('')
              }}
              disabled={busy !== null}
              className={`${secondaryButtonClassName} min-h-11`}
            >
              取消
            </button>
          </div>
        </div>
      ) : null}

      {notice ? (
        <div className="mt-2.5">
          <StatusNotice tone={notice.tone}>{notice.text}</StatusNotice>
        </div>
      ) : null}
    </li>
  )
}
