import type {
  ActivityRewardCredential,
  ActivityRewardGrant,
  RewardCredentialStatus,
  RewardGrantStatus,
  TeamRewardState,
} from '@sanchuang-dev/local-life-contracts'

/**
 * Presentation helpers for the real reward data.
 *
 * Everything here maps a *server* value to Chinese copy. No helper invents a
 * state: an unknown reason or status falls back to a neutral explanation instead
 * of a positive claim, so a contract change can never make the page look like a
 * successful award.
 */

const SHANGHAI = 'Asia/Shanghai'

/** Formats an ISO-8601 UTC timestamp as Shanghai wall-clock time. */
export function formatRewardDateTime(value: string | null | undefined): string {
  if (!value) return '—'
  const timestamp = Date.parse(value)
  if (Number.isNaN(timestamp)) return '—'
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: SHANGHAI,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(timestamp))
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`
}

/** `¥12.00` from integer cents. */
export function formatCents(cents: number): string {
  return `¥${(cents / 100).toFixed(2)}`
}

/* ------------------------------- Check-in -------------------------------- */

const CHECKIN_REASON_TEXT: Record<string, string> = {
  reward_plan_not_configured: '本活动尚未配置正式奖励计划，签到入口暂未开放。',
  activity_not_published: '活动尚未发布，暂不可签到。',
  activity_ended: '活动已结束，签到入口已关闭。',
  checkin_window_not_open: '签到尚未开始。',
  checkin_window_closed: '签到窗口已关闭。',
  not_a_team_member: '你还没有加入三人团，加入团队后才能签到。',
  already_checked_in: '本场活动你已签到。',
}

/** Why the self check-in is closed right now, in resident-facing copy. */
export function checkinReasonText(reason: string | null | undefined): string {
  if (!reason) return '现在可以签到。'
  return CHECKIN_REASON_TEXT[reason] ?? '当前暂不可签到。'
}

/* ----------------------------- Team reward ------------------------------- */

const REWARD_REASON_TEXT: Record<string, string> = {
  reward_plan_not_configured: '本活动尚未配置正式奖励计划，奖励入口暂未开放。',
  activity_not_published: '活动尚未发布，奖励暂不可领取。',
  activity_ended: '活动已结束，奖励暂不可领取。',
  team_missing: '你还没有组建或加入三人团，暂不满足奖励条件。',
  team_incomplete: '团队尚未满 3 人。',
  checkin_incomplete: '还有团员未签到。',
  checkin_not_verified: '签到记录不可用。',
  stock_exhausted: '奖品库存已发放完，暂不可领取。',
  budget_exhausted: '活动奖励预算已用完，暂不可领取。',
}

/** Why the team prize is not claimable, in resident-facing copy. */
export function rewardReasonText(reason: string | null | undefined): string {
  if (!reason) return '团队已满足全部奖励条件。'
  return REWARD_REASON_TEXT[reason] ?? '当前暂不满足奖励条件。'
}

export const claimRecipientLabels = {
  leader: '队长领取',
  any_member: '任一团员领取',
} as const

export const grantStatusLabels: Record<RewardGrantStatus, string> = {
  granted: '待领礼品',
  redeemed: '已领取',
  revoked: '已撤销',
  expired: '已过期',
  disputed: '争议中',
  reversed: '已冲正',
}

export const credentialStatusLabels: Record<RewardCredentialStatus, string> = {
  active: '待核销',
  redeemed: '已核销',
  superseded: '已换新码',
  expired: '已过期',
  revoked: '已作废',
}

/* -------------------------------- Wallet --------------------------------- */

/**
 * The five buckets the resident wallet groups rewards into. They are derived
 * from the grant + credential the server returned, never guessed from a local
 * counter.
 */
export type RewardBucket = 'pending' | 'claimable' | 'redeemed' | 'void' | 'disputed'

export const rewardBucketLabels: Record<RewardBucket, string> = {
  pending: '待达成',
  claimable: '待领取',
  redeemed: '已领取',
  void: '已失效',
  disputed: '争议',
}

/** Tone classes reused by the wallet cards and the campaign summary. */
export const rewardBucketClasses: Record<RewardBucket, string> = {
  pending: 'bg-slate-100 text-slate-500',
  claimable: 'bg-[#fff3e6] text-[#a96b2f]',
  redeemed: 'bg-[#e8f6f0] text-teal-700',
  void: 'bg-slate-100 text-slate-400',
  disputed: 'bg-rose-50 text-rose-600',
}

/**
 * One server-consistent bucket for a team reward state.
 *
 * Order matters: an open dispute overrides the redeemed/void reading, and an
 * issued credential is "待领取" until it is actually redeemed on site.
 */
export function rewardBucketOf(
  reward: Pick<TeamRewardState, 'eligible' | 'claimableByMe' | 'grant' | 'credential'>,
): RewardBucket {
  const { grant, credential } = reward
  if (grant) {
    if (grant.status === 'disputed' || grant.openDisputeId !== null) return 'disputed'
    if (grant.status === 'reversed') return 'void'
    if (grant.status === 'revoked' || grant.status === 'expired') return 'void'
    if (grant.status === 'redeemed') return 'redeemed'
  }
  if (credential) {
    if (credential.status === 'redeemed') return 'redeemed'
    if (credential.status === 'expired' || credential.status === 'revoked') return 'void'
  }
  // `granted` or an active credential both mean "claimed, not yet handed over".
  if (grant?.status === 'granted' || credential?.status === 'active') return 'claimable'
  return reward.eligible ? 'claimable' : 'pending'
}

/** A display state, not a new eligibility rule. Wallet filters retain their existing buckets. */
export function rewardStateLabel(reward: Pick<TeamRewardState, 'eligible' | 'claimableByMe' | 'grant' | 'credential'>): string {
  const bucket = rewardBucketOf(reward)
  if (bucket === 'redeemed') return '已领取'
  if (bucket === 'claimable') {
    if (reward.grant?.status === 'granted') return '待领礼品'
    return reward.claimableByMe ? '可领取' : '已达标'
  }
  return rewardBucketLabels[bucket]
}

/** Why a bucket entry is in that bucket, using only server facts. */
export function rewardBucketDetail(
  reward: Pick<TeamRewardState, 'eligible' | 'claimableByMe' | 'grant' | 'credential' | 'unavailableReason' | 'requirement'>,
): string {
  const bucket = rewardBucketOf(reward)
  const grant = reward.grant
  const credential = reward.credential

  if (bucket === 'disputed') {
    return '奖励存在争议，请联系工作人员。'
  }
  if (bucket === 'void') {
    if (grant?.status === 'revoked') return '该笔奖励已被工作人员撤销。'
    if (grant?.status === 'expired') return '该笔奖励已超过有效期。'
    if (grant?.status === 'reversed') return '该笔奖励已被冲正，不再可用。'
    if (credential?.status === 'expired') {
      return `核销凭据已于 ${formatRewardDateTime(credential.expiresAt)} 过期。`
    }
    return '核销凭据已作废，不再可用。'
  }
  if (bucket === 'redeemed') {
    const at = grant?.redeemedAt ?? credential?.redeemedAt ?? null
    return at ? `已于 ${formatRewardDateTime(at)} 领取礼品。` : '礼品已领取。'
  }
  if (bucket === 'claimable') {
    if (grant?.status === 'granted' || credential?.status === 'active') {
      const expiresAt = credential?.expiresAt ?? grant?.credentialExpiresAt ?? null
      return expiresAt
        ? `到现场领取礼品，有效期至 ${formatRewardDateTime(expiresAt)}。`
        : '到现场领取礼品。'
    }
    if (reward.claimableByMe) return '团队已达标，可以领取核销码。'
    return '团队已达标，请队长领取。'
  }
  // Lifecycle and stock failures outrank progress hints.
  if (reward.unavailableReason && reward.unavailableReason !== 'team_incomplete' && reward.unavailableReason !== 'checkin_incomplete') return rewardReasonText(reward.unavailableReason)
  const requirement = reward.requirement
  if (requirement && !requirement.seatsSatisfied) {
    return `还差 ${requirement.seatsRequired - requirement.seatsFilled} 人成团。`
  }
  if (requirement && !requirement.checkinsSatisfied) {
    return `还差 ${requirement.checkinsRequired - requirement.checkinsValid} 人签到。`
  }
  return rewardReasonText(reward.unavailableReason)
}

/** Short label for a credential's remaining life, used on the code card. */
export function credentialExpiryText(credential: ActivityRewardCredential): string {
  if (credential.status === 'redeemed') {
    return `已于 ${formatRewardDateTime(credential.redeemedAt)} 领取`
  }
  if (credential.status === 'expired') {
    return `已于 ${formatRewardDateTime(credential.expiresAt)} 过期`
  }
  if (credential.status === 'revoked' || credential.status === 'superseded') return '核销码已失效'
  return `有效期至 ${formatRewardDateTime(credential.expiresAt)}`
}

/** Recipient line of a grant: leader grants always name the person. */
export function grantRecipientText(grant: ActivityRewardGrant): string {
  if (grant.recipientRole === 'leader' && grant.recipientDisplayName) {
    return `队长 ${grant.recipientDisplayName}`
  }
  return grant.recipientDisplayName ?? '团员'
}

/** Normalises a code typed by staff: uppercase, no spaces, no ambiguous chars. */
export function normaliseCredentialCode(input: string): string {
  return input.replace(/\s+/gu, '').toUpperCase()
}

/** Client-side shape check that mirrors `credentialCodeSchema` (server still validates). */
export const CREDENTIAL_CODE_PATTERN = /^[0-9A-HJKMNP-TV-Z]{10}$/u

export function isCredentialCodeShaped(value: string): boolean {
  return CREDENTIAL_CODE_PATTERN.test(value)
}
