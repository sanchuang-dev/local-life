import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import test from 'node:test'
import { createWechatShareLab } from '../scripts/wechat-share-lab.mjs'
import { communityRootRedirect } from '../src/lib/communityHomeRoute.ts'

const activityId='3b16253c-cd91-437f-86b1-8bf553129d12'
const inviteCode='1234567890abcdef1234567890abcdef'
const options={siteUrl:'https://local.proto.3cgroup.cn/',activityId,inviteCode}
test('all modes use identical canonical activity and invite context; SPA uses existing root redirect',()=>{
  const lab=createWechatShareLab(options)
  const direct=new URL(lab.urls.direct),spa=new URL(lab.urls.spa)
  assert.equal(direct.searchParams.get('activityId'),activityId)
  assert.equal(direct.searchParams.get('invite'),inviteCode)
  assert.equal(communityRootRedirect(spa.search,null),direct.pathname+direct.search)
  for(const url of Object.values(lab.urls)) assert.equal(new URL(url).origin,direct.origin)
  const local=createWechatShareLab({...options,siteUrl:'http://localhost:5173/local-life/'})
  const d=new URL(local.urls.direct),s=new URL(local.urls.spa)
  assert.equal(d.pathname,'/local-life/')
  assert.equal(communityRootRedirect(s.hash.slice(2),null),d.hash.slice(1))
  assert.equal(new URL(createWechatShareLab({...options,inviteCode:null}).urls.direct).searchParams.has('invite'),false)
})
test('fixture refuses malformed IDs, invite codes, nonlocal HTTP, userinfo, foreign base paths, and URL overrides',()=>{
  for(const patch of [
    {activityId:'not-a-uuid'}, {inviteCode:'<script>'}, {siteUrl:'http://example.org/'},
    {siteUrl:'https://a:b@example.org/'},{siteUrl:'https://example.org/api/'},
    {siteUrl:'https://example.org/?target=evil'}, {siteUrl:'https://example.org/#/'},
  ]) assert.throws(()=>createWechatShareLab({...options,...patch}))
})
test('actual HTTP 302, JS replace, and user navigation preserve the exact target without open redirects',async t=>{
  const lab=createWechatShareLab(options)
  const server=createServer(lab.handle).listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>new Promise(resolve=>server.close(resolve)))
  const address='http://127.0.0.1:'+server.address().port
  const target=new URL(lab.urls.direct)
  const path=target.pathname+target.search
  const get=(mode,opts)=>fetch(address+lab.prefix+mode,{redirect:'manual',...opts})
  const redirect=await get('302')
  assert.equal(redirect.status,302)
  assert.equal(redirect.headers.get('location'),path)
  assert.equal(redirect.headers.get('cache-control'),'no-store')
  const js=await get('replace')
  const html=await js.text()
  assert.equal(js.status,200)
  assert.ok(html.includes('location.replace('+JSON.stringify(path)+')'))
  assert.match(js.headers.get('content-security-policy'),/script-src 'nonce-/)
  assert.equal(html.match(/nonce="([^"]+)"/)[1],js.headers.get('content-security-policy').match(/nonce-([^']+)/)[1])
  const click=await get('click')
  const clickHtml=await click.text()
  assert.ok(clickHtml.includes('href="'+path.replaceAll('&','&amp;')+'"'))
  assert.ok(!clickHtml.includes('<script'))
  const tracking=await get('302?from=singlemessage&isappinstalled=0&target=https://evil.example')
  assert.equal(tracking.status,302)
  assert.equal(tracking.headers.get('location'),path)
  assert.ok(!(await (await get('click?target=https://evil.example')).text()).includes('evil.example'))
  assert.equal((await get('click',{method:'POST'})).status,405)
  assert.equal((await get('not-a-mode')).status,404)
  assert.equal((await fetch(address+'/other')).status,404)
})
