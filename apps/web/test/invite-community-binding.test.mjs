import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const page = read('../src/pages/SilverNeighborhoodCampaignPage.tsx')
const binding = read('../src/components/activity/InviteCommunityBinding.tsx')
const team = read('../src/components/activity/ParticipationTeamCard.tsx')

test('invite binding is scoped to an authenticated resident and explicit active invitation', () => {
  assert.match(page, /shareableActivity && activity && activity\.id === requestedActivityId && inviteParam\.code && auth\.session/)
  assert.match(page, /activityCommunityId=\{activity\.community\.id\}/)
  assert.match(page, /csrfToken=\{auth\.session\.csrfToken\}/)
  assert.match(page, /inviteCode=\{inviteParam\.code\}/)
  assert.match(binding, /canOfferConfirmation\(status\)/)
  assert.match(binding, /useState\(activityCommunityId\)/)
  assert.match(binding, /requestLocal\(`\/api\$\{PUBLIC_COMMUNITY_ROUTE\}`, publicCommunityListSchema/)
})

test('radio selection and dismissal cannot submit a binding or join a team', () => {
  assert.match(binding, /type="radio"/)
  assert.match(binding, /setSelectedId\(item\.id\)/)
  assert.match(binding, /if \(!canConfirm \|\| !open \|\| !selected \|\| inFlight\.current\) return/)
  assert.match(binding, /onClick=\{\(\) => void submit\(\)\}/)
  assert.equal(binding.match(/await confirmResidentCommunity\(/g)?.length, 1)
  assert.match(binding, /confirmResidentCommunity\(selected\.id, csrfToken\)/)
  assert.doesNotMatch(binding, /confirmParticipation|participation\.confirm|navigate\(|localStorage/)
  assert.match(binding, /暂不绑定/)
  assert.match(binding, /绑定后不可自行修改/)
  assert.match(binding, /绑定此社区后，无法加入本团/)
  assert.match(binding, /confirmationErrorMessage\(shaped\)/)
  assert.match(binding, /binding\.id === activityCommunityId \? null/)
})

test('the team CTA opens the community chooser instead of submitting a doomed join', () => {
  assert.match(binding, /children\(\{ label: '选择社区', action: \(\) => setDismissed\(false\) \}\)/)
  assert.match(team, /if \(communityGate\) communityGate\.action\?\.\(\)/)
  assert.match(team, /else void handleConfirm\(\)/)
  assert.match(team, /disabled=\{!canAct \|\| participation\.confirming\}/)
  assert.doesNotMatch(team, /本团当前还有/)
  assert.match(page, /<DailyDrawCard\s+key=\{`\$\{activity\.id\}:\$\{bindingRefresh\}`\}/)
})
