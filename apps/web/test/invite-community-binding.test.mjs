import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const page = read('../src/pages/SilverNeighborhoodCampaignPage.tsx')
const binding = read('../src/components/activity/InviteCommunityBinding.tsx')

test('invite binding is scoped to an authenticated resident and explicit active invitation', () => {
  assert.match(page, /activity\.id === requestedActivityId && inviteParam\.code && auth\.session/)
  assert.match(page, /activity\.status === 'published'/)
  assert.match(page, /activityCommunityId=\{activity\.community\.id\}/)
  assert.match(page, /csrfToken=\{auth\.session\.csrfToken\}/)
  assert.match(page, /inviteCode=\{inviteParam\.code\}/)
  assert.match(binding, /canOfferConfirmation\(status\)/)
  assert.match(binding, /useState\(activityCommunityId\)/)
  assert.match(binding, /publicCommunityListSchema\.safeParse/)
})

test('radio selection and dismissal cannot submit a binding or join a team', () => {
  assert.match(binding, /type="radio"/)
  assert.match(binding, /onChange=\{\(\) => setSelectedId\(item\.id\)\}/)
  assert.match(binding, /if \(!canConfirm \|\| !open \|\| !selected \|\| inFlight\.current\) return/)
  assert.match(binding, /onClick=\{\(\) => void submit\(\)\}/)
  assert.equal(binding.match(/await confirmResidentCommunity\(/g)?.length, 1)
  assert.match(binding, /confirmResidentCommunity\(selected\.id, csrfToken\)/)
  assert.doesNotMatch(binding, /confirmParticipation|participation\.confirm|navigate\(|localStorage/)
  assert.match(binding, /暂不绑定/)
  assert.match(binding, /选择社区/)
  assert.match(binding, /确认后不可自行修改/)
  assert.match(binding, /无法加入本次邀请的三人团/)
  assert.match(binding, /confirmationErrorMessage\(shaped\)/)
  assert.match(binding, /binding\.id !== activityCommunityId/)
})
