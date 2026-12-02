import { useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Clock3,
  Copy,
  Gift,
  RefreshCw,
  ShieldCheck,
  Ticket,
} from 'lucide-react'
import type { useResidentAuth } from '../../hooks/useResidentAuth'
import type { useRewardProgress } from '../../hooks/useRewardProgress'
import { browserLocation, buildWechatLoginRequest, saveActivityLoginContext } from './loginReturn'
import { isWeChatBrowser } from '../auth/wechatEnvironment'
import {
  claimRecipientLabels,
  credentialExpiryText,
  formatRewardDateTime,
  rewardBucketClasses,
  rewardBucketDetail,
  rewardStateLabel,
  grantRecipientText,
  checkinReasonText,
  rewardBucketOf,
} from './rewardLabels'

type ResidentAuth = ReturnType<typeof useResidentAuth>
type Progress = ReturnType<typeof useRewardProgress>

type Feedback = { tone: 'success' | 'error'; text: string } | null

const primaryButton =
  'activity-themed-cta flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl px-4 text-[14px] font-bold text-white transition-colors disabled:cursor-not-allowed disabled:bg-slate-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600'
const secondaryButton =
  'activity-themed-outline flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-teal-200 bg-white px-4 text-[12px] font-semibold text-teal-700 transition-colors disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600'

function ProgressBar({ value, total, label }: { value: number; total: number; label: string }) {
  const percent = total > 0 ? Math.min(100, Math.round((value / total) * 100)) : 0
  return (
    <div className="mt-1.5">
      <div
        className="h-2 w-full overflow-hidden rounded-full bg-slate-100"
        role="progressbar"
        aria-valuenow={value}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-label={label}
      >
        <div
          className="h-full rounded-full bg-teal-600 transition-[width] duration-300"
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  )
}

function LoadingLine({ text }: { text: string }) {
  return (
    <p
      className="mt-3 flex items-center gap-2 text-[12px] font-medium text-slate-500"
      role="status"
      aria-live="polite"
    >
      <span
        className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-teal-700/25 border-t-teal-700"
        aria-hidden="true"
      />
      {text}
    </p>
  )
}

/**
 * Real check-in progress, team reward qualification and the one-time credential.
 *
 * Everything rendered here is server truth from `GET/POST .../checkin` and
 * `GET/POST .../rewards`:
 *
 * - a self check-in counts immediately without a staff verification stamp; it
 *   never claims the reward requirement is satisfied;
 * - the claim button is enabled only by `claimableByMe`, which the API derives
 *   from the frozen plan's recipient rule;
 * - the plaintext code appears exactly once, in the claim response, and is
 *   shown as a one-time card instead of being stored.
 *
 * The demo panels (抽奖 / 大奖 / 里程碑) are deliberately not part of this card.
 */
export function RewardProgressCard({
  auth,
  progress,
  activityId,
  inviteCode,
  inviteInvalid,
}: {
  auth: ResidentAuth
  progress: Progress
  /** Return-to context for the WeChat login CTA (#92); login must come back here. */
  activityId: string | null
  inviteCode: string | null
  inviteInvalid: boolean
}) {
  const [feedback, setFeedback] = useState<Feedback>(null)
  const [issuedCode, setIssuedCode] = useState<{ code: string; prizeName: string; credentialId: string; userId: string | null } | null>(null)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle')
  const state = progress.state
  const userId = auth.session?.user.id ?? null
  const currentReward = state.status === 'ready' ? state.data.reward : null
  const ownsGrant = Boolean(userId && currentReward?.grant?.recipientUserId === userId)
  const usableCode = issuedCode && issuedCode.userId === userId && ownsGrant && currentReward?.grant?.status === 'granted' && currentReward.credential?.id === issuedCode.credentialId && currentReward.credential.status === 'active' ? issuedCode : null
  const canReplaceCode = ownsGrant && currentReward?.grant?.status === 'granted' && currentReward.unavailableReason === null

  const startWechatLogin = () => {
    // Same path as the participation card: save the pre-login activity context,
    // then let the API return the resident to this exact activity link.
    if (typeof navigator === 'undefined' || !isWeChatBrowser(navigator.userAgent)) return
    const request = buildWechatLoginRequest(browserLocation(), {
      activityId,
      inviteCode,
      inviteInvalid,
    })
    saveActivityLoginContext(request.context)
    window.location.assign(request.url)
  }

  const handleCheckIn = async () => {
    setFeedback(null)
    const outcome = await progress.checkIn()
    setFeedback(
      outcome.ok
        ? { tone: 'success', text: '签到成功。' }
        : { tone: 'error', text: outcome.message },
    )
  }

  const handleClaim = async () => {
    setFeedback(null)
    const outcome = await progress.claim()
    if (!outcome.ok) {
      setFeedback({ tone: 'error', text: outcome.message })
      return
    }
    setIssuedCode({ code: outcome.result.code, prizeName: outcome.result.grant.prizeName, credentialId: outcome.result.credential.id, userId })
    setCopyState('idle')
    setFeedback(
      outcome.result.created
        ? { tone: 'success', text: '核销码已生成，请截图保存。' }
        : { tone: 'success', text: '核销码已更新，旧码失效。' },
    )
  }

  const handleCopyCode = async () => {
    if (!usableCode) return
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(usableCode.code)
      } else {
        throw new Error('clipboard unavailable')
      }
      setCopyState('copied')
    } catch {
      setCopyState('error')
    }
  }

  return (
    <div className="mt-4 border-t border-slate-100 pt-4">
      {state.status === 'idle' || state.status === 'loading' ? (
        <LoadingLine text={auth.loading ? '正在读取登录状态…' : '正在读取签到与奖励状态…'} />
      ) : null}

      {state.status === 'unauthenticated' ? (
        <div className="rounded-xl bg-[#f6f8f7] px-3 py-3">
          <p className="text-[12px] leading-5 text-slate-600">
            登录后签到、领取团队奖励。
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {auth.methods?.wechat && typeof navigator !== 'undefined' && isWeChatBrowser(navigator.userAgent) ? (
              <button
                type="button"
                onClick={startWechatLogin}
                className={secondaryButton}
              >
                微信授权登录
              </button>
            ) : null}
            {auth.methods?.developmentResidentLogin ? (
              <button
                type="button"
                disabled={auth.busy}
                onClick={() => void auth.developmentLogin()}
                className={secondaryButton}
              >
                {auth.busy ? '登录中…' : '开发测试登录'}
              </button>
            ) : null}
          </div>
          {auth.methods && !auth.methods.wechat && !auth.methods.developmentResidentLogin ? (
            <p className="mt-2 rounded-xl bg-slate-50 px-3 py-2.5 text-[11px] leading-5 text-slate-500">
              微信登录暂不可用，请稍后重试。
            </p>
          ) : null}
          {auth.error ? (
            <p role="alert" className="mt-2 break-words text-[11px] leading-5 text-rose-600">
              {auth.error}
            </p>
          ) : null}
        </div>
      ) : null}

      {state.status === 'error' ? (
        <div className="rounded-xl bg-[#fff7f0] p-3 text-[#7a4a2c]">
          <p className="break-words text-[12px] leading-5">{state.message}</p>
          <button type="button" onClick={progress.refresh} className={`${secondaryButton} mt-2`}>
            <RefreshCw size={14} aria-hidden="true" />
            重新读取
          </button>
        </div>
      ) : null}

      {state.status === 'ready' ? (
        <div>
          {/* ------------------------------ Check-in ------------------------------ */}
          <section className="pb-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-[14px] font-bold text-slate-800">
                  <Clock3 size={15} className="shrink-0 text-teal-700" aria-hidden="true" />
                  我的签到
                </p>
                <p className="mt-1 text-[11px] leading-[18px] text-slate-500">
                  {state.data.checkin.checkinWindow
                    ? `签到时间 ${formatRewardDateTime(state.data.checkin.checkinWindow.opensAt)} 至 ${formatRewardDateTime(state.data.checkin.checkinWindow.closesAt)}`
                    : '签到暂未开放。'}
                </p>
              </div>
              {state.data.checkin.countsForReward ? (
                <span className="shrink-0 rounded-full bg-[#e8f6f0] px-2.5 py-1 text-[11px] font-bold text-teal-700">
                  已签到
                </span>
              ) : state.data.checkin.checkin ? (
                <span className="shrink-0 rounded-full bg-[#fff3e6] px-2.5 py-1 text-[11px] font-bold text-[#a96b2f]">
                  未计入
                </span>
              ) : (
                <span className="shrink-0 rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-bold text-slate-500">
                  未签到
                </span>
              )}
            </div>

            {state.data.checkin.checkin ? (
              <p className="mt-2 text-[12px] text-slate-500">签到于 {formatRewardDateTime(state.data.checkin.checkin.checkedInAt)}</p>
            ) : !state.data.checkin.available ? (
              <p className="mt-2 text-[12px] leading-5 text-slate-600">{checkinReasonText(state.data.checkin.unavailableReason)}</p>
            ) : null}

            {!state.data.checkin.checkin && state.data.checkin.available ? (
              <button
                type="button"
                onClick={() => void handleCheckIn()}
                disabled={progress.busy !== null}
                className={`${primaryButton} mt-3`}
              >
                <CheckCircle2 size={17} aria-hidden="true" />
                {progress.busy === 'checkin' ? '提交中…' : '我要签到'}
              </button>
            ) : null}

          </section>

          {/* ---------------------------- Team reward ---------------------------- */}
          <section className="border-t border-slate-100 pt-4">
            <div className="flex items-center justify-between gap-2">
              <p className="flex items-center gap-1.5 text-[14px] font-bold text-slate-800"><Gift size={15} className="shrink-0 text-teal-700" aria-hidden="true" />团队奖励</p>
              <button type="button" onClick={progress.refresh} disabled={progress.busy !== null} className="inline-flex min-h-11 items-center gap-1 text-[12px] text-teal-700"><RefreshCw size={14} aria-hidden="true" />刷新进度</button>
            </div>

            {state.data.gate?.kind === 'no_team' ? (
              <p className="mt-2 rounded-xl bg-slate-50 px-3 py-2.5 text-[12px] leading-5 text-slate-600">
                请先加入三人团。
              </p>
            ) : null}

            {state.data.gate?.kind === 'plan_missing' ? (
              <p className="mt-2 rounded-xl bg-slate-50 px-3 py-2.5 text-[12px] leading-5 text-slate-600">
                奖励暂未开放。
              </p>
            ) : null}

            {state.data.reward && state.data.reward.planConfigured && state.data.reward.reward ? (
              <>
                <div className="mt-2.5 rounded-xl bg-[#f4f9f6] px-3 py-2.5">
                  <p className="text-[13px] font-bold text-[#225c4c]">
                    {state.data.reward.reward.prizeName} · 每团 {state.data.reward.reward.prizeQuantityPerTeam} 份
                  </p>
                  <p className="mt-1 text-[11px] leading-[18px] text-slate-500">
                    {claimRecipientLabels[state.data.reward.reward.claimRecipient]} · 凭据有效期{' '}
                    {state.data.reward.reward.redemptionValidHours} 小时
                  </p>
                </div>

                <dl className="mt-3 grid gap-2.5">
                  <div>
                    <div className="flex items-baseline justify-between gap-3">
                      <dt className="text-[12px] font-semibold text-slate-600">团队人数</dt>
                      <dd className="text-[12px] font-bold text-slate-800">
                        {state.data.reward.requirement.seatsFilled}/3
                        {state.data.reward.requirement.seatsSatisfied ? (
                          <CheckCircle2
                            size={13}
                            className="ml-1 inline text-teal-600"
                            aria-label="已满足"
                          />
                        ) : null}
                      </dd>
                    </div>
                    <ProgressBar
                      value={state.data.reward.requirement.seatsFilled}
                      total={3}
                      label="团队人数进度"
                    />
                  </div>
                  <div>
                    <div className="flex items-baseline justify-between gap-3">
                      <dt className="text-[12px] font-semibold text-slate-600">团队签到</dt>
                      <dd className="text-[12px] font-bold text-slate-800">
                        {state.data.reward.requirement.checkinsValid}/3
                        {state.data.reward.requirement.checkinsSatisfied ? (
                          <CheckCircle2
                            size={13}
                            className="ml-1 inline text-teal-600"
                            aria-label="已满足"
                          />
                        ) : null}
                      </dd>
                    </div>
                    <ProgressBar
                      value={state.data.reward.requirement.checkinsValid}
                      total={3}
                      label="团队有效签到进度"
                    />
                  </div>
                </dl>


                {state.data.reward.grant || state.data.reward.credential ? (
                  <div className="mt-3 rounded-xl border border-slate-100 bg-[#fbfdfc] px-3 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[12px] font-bold text-slate-800">团队奖励状态</p>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          rewardBucketClasses[rewardBucketOf(state.data.reward)]
                        }`}
                      >
                        {rewardStateLabel(state.data.reward)}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] leading-[18px] text-slate-500">
                      {rewardBucketDetail(state.data.reward)}
                    </p>
                    {state.data.reward.credential ? (
                      <p className="mt-1.5 flex items-center gap-1.5 text-[12px] font-semibold text-slate-700">
                        <Ticket size={13} className="shrink-0 text-teal-700" aria-hidden="true" />
                        凭据尾号 {state.data.reward.credential.maskedCode}
                      </p>
                    ) : null}
                    {state.data.reward.credential ? (
                      <p className="mt-0.5 text-[11px] leading-[18px] text-slate-400">
                        {credentialExpiryText(state.data.reward.credential)}
                      </p>
                    ) : null}
                    {state.data.reward.grant ? (
                      <p className="mt-1 text-[12px] text-slate-600">领取人：{grantRecipientText(state.data.reward.grant)}</p>
                    ) : null}
                  </div>
                ) : null}

                {usableCode ? (
                  <div className="mt-3 rounded-xl border border-teal-200 bg-[#eef8f3] px-3 py-3">
                    <p className="flex items-center gap-1.5 text-[12px] font-bold text-[#225c4c]">
                      <ShieldCheck size={14} aria-hidden="true" />
                      {usableCode.prizeName} · 核销凭据码
                    </p>
                    <p className="mt-1.5 select-all break-all font-mono text-[20px] font-bold tracking-[0.18em] text-[#195B4C]">
                      {usableCode.code}
                    </p>
                    <p className="mt-1 text-[11px] leading-[18px] text-[#52786c]">
                      截图保存，到现场出示核销码领取礼品。
                    </p>
                    <button
                      type="button"
                      onClick={() => void handleCopyCode()}
                      className={`${secondaryButton} mt-2 w-full`}
                    >
                      <Copy size={14} aria-hidden="true" />
                      {copyState === 'copied' ? '已复制' : '复制核销码'}
                    </button>
                    {copyState === 'error' ? (
                      <p className="mt-1 text-[11px] leading-5 text-rose-600">
                        复制失败，请长按核销码复制。
                      </p>
                    ) : null}
                  </div>
                ) : null}

                {state.data.reward.claimableByMe && !state.data.reward.grant ? (
                  <button
                    type="button"
                    onClick={() => void handleClaim()}
                    disabled={progress.busy !== null}
                    className={`${primaryButton} mt-3`}
                  >
                    <Gift size={17} aria-hidden="true" />
                    {progress.busy === 'claim' ? '领取中…' : '领取核销码'}
                  </button>
                ) : null}

                {state.data.reward.eligible &&
                !state.data.reward.grant &&
                !state.data.reward.claimableByMe ? (
                  <p className="mt-2 rounded-xl bg-[#fff7ec] px-3 py-2 text-[11px] leading-[18px] text-[#8a6132]">
                    {state.data.reward.reward.claimRecipient === 'leader'
                      ? '请队长领取。'
                      : '请由有领取资格的团员领取。'}
                  </p>
                ) : null}

                {canReplaceCode && !usableCode ? (
                  <button type="button" onClick={() => void handleClaim()} disabled={progress.busy !== null} className={`${secondaryButton} mt-3 w-full`}>
                    {progress.busy === 'claim' ? '处理中…' : '重新获取核销码'}
                  </button>
                ) : null}

                {!state.data.reward.eligible && !state.data.reward.grant ? (
                  <p className="mt-2 rounded-xl bg-slate-50 px-3 py-2 text-[11px] leading-[18px] text-slate-600">
                    {rewardBucketDetail(state.data.reward)}
                  </p>
                ) : null}
              </>
            ) : null}
          </section>

          {feedback ? (
            <p
              role={feedback.tone === 'error' ? 'alert' : 'status'}
              className={`mt-3 flex items-start gap-1.5 rounded-xl px-3 py-2 text-[12px] leading-5 ${
                feedback.tone === 'error'
                  ? 'bg-rose-50 text-rose-700'
                  : 'bg-[#eef8f3] text-[#225c4c]'
              }`}
            >
              {feedback.tone === 'error' ? (
                <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
              ) : (
                <CheckCircle2 size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
              )}
              <span className="min-w-0 break-words">{feedback.text}</span>
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
