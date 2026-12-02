import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { rewardStateLabel, rewardBucketDetail, grantRecipientText } from '../src/components/activity/rewardLabels.ts'

const state = { eligible: true, claimableByMe: true, grant: null, credential: null, unavailableReason: null, requirement: { seatsSatisfied: true, seatsFilled: 3, seatsRequired: 3, checkinsSatisfied: true, checkinsValid: 3, checkinsRequired: 3 } }

test('reward display distinguishes eligibility, code issuance and physical delivery', () => {
  assert.equal(rewardStateLabel(state), '可领取')
  assert.equal(rewardStateLabel({ ...state, claimableByMe: false }), '已达标')
  const grant = { status: 'granted', openDisputeId: null, recipientRole: 'member', recipientDisplayName: '居民乙' }
  assert.equal(rewardStateLabel({ ...state, eligible: false, grant }), '待领礼品')
  assert.equal(grantRecipientText(grant), '居民乙')
  assert.equal(rewardStateLabel({ ...state, grant: { ...grant, status: 'redeemed' } }), '已领取')
})

test('pending display explains the real reason, not a phantom review', () => {
  assert.equal(rewardBucketDetail({ ...state, eligible: false, unavailableReason: 'checkin_incomplete', requirement: { ...state.requirement, checkinsSatisfied: false, checkinsValid: 2 } }), '还差 1 人签到。')
  assert.match(rewardBucketDetail({ ...state, eligible: false, unavailableReason: 'activity_ended', requirement: { ...state.requirement, checkinsSatisfied: false } }), /活动已结束/)
  assert.match(rewardBucketDetail({ ...state, eligible: false, unavailableReason: 'stock_exhausted' }), /库存/)
})

test('field workbench previews before confirming and does not offer routine check-in verification', () => {
  const source = readFileSync(new URL('../src/pages/workbench/WorkbenchVerifyPage.tsx', import.meta.url), 'utf8')
  assert.match(source, /if \(!confirmedPreview\) \{[\s\S]*?await previewRewardRedemption[\s\S]*?else \{[\s\S]*?await redeemCredentialCode/)
  assert.match(source, /确认发放/)
  assert.doesNotMatch(source, /await verifyCheckin|待核验|现场核验.*计入/)
})
