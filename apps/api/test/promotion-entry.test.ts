import assert from 'node:assert/strict'
import test from 'node:test'
import { resolvePromotionEntry } from '../src/promotion-entry.js'
import { createApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { createDatabase } from '../src/db/client.js'
import { staffAccounts, users } from '../src/db/schema.js'
import { hashPassword } from '../src/auth/security.js'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

test('promotion target is the configured home, classified without replacing it or adding attribution', () => {
  for (const [webBaseUrl, nodeEnv, url, environment] of [
    ['https://local-life.3cgroup.cn/', 'production', 'https://local-life.3cgroup.cn/', 'production'],
    ['https://local.proto.3cgroup.cn/', 'production', 'https://local.proto.3cgroup.cn/', 'mvp'],
    ['http://localhost:5222/local-life/', 'development', 'http://localhost:5222/local-life/', 'local'],
    ['https://local-life.3cgroup.cn/', 'test', 'https://local-life.3cgroup.cn/', 'other'],
    ['https://preview.example.org/', 'production', 'https://preview.example.org/', 'other'],
  ] as const) assert.deepEqual(resolvePromotionEntry({webBaseUrl,nodeEnv}), {url,environment})
  for (const webBaseUrl of ['https://a.test/?invite=x','https://a.test/#/me','ftp://a.test/','https://u:p@a.test/']) {
    assert.equal(resolvePromotionEntry({webBaseUrl,nodeEnv:'test'}),null)
  }
})

test('only authenticated administrators and operators can read the environment home', async () => {
  const {db,sqlite}=createDatabase(':memory:',fileURLToPath(new URL('../db/migrations',import.meta.url)))
  try {
    const origin='http://localhost:5174'
    const config=loadConfig({NODE_ENV:'test',AUTH_DEV_ENABLED:'true',WEB_BASE_URL:'http://localhost:5173/local-life/',TRUSTED_ORIGINS:origin})
    const app=createApp({db,config,logRequests:false})
    const route='/admin/promotion-entry'
    assert.equal((await app.request(route)).status,401)
    const now=new Date(), password='Local-Test-Password-123!'
    for(const role of ['admin','operator','grid_worker'] as const){
      const id=randomUUID()
      db.insert(users).values({id,displayName:role,createdAt:now,updatedAt:now}).run()
      db.insert(staffAccounts).values({id:randomUUID(),userId:id,username:role,passwordHash:await hashPassword(password),role,status:'active',createdAt:now,updatedAt:now}).run()
      const csrf=await app.request('/auth/csrf')
      const {csrfToken}=await csrf.json() as {csrfToken:string}
      const cookie=csrf.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ')
      const login=await app.request('/auth/login',{method:'POST',headers:{cookie,origin,'content-type':'application/json','x-csrf-token':csrfToken},body:JSON.stringify({username:role,password})})
      assert.equal(login.status,200)
      const cookies=login.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ')
      const r=await app.request(route,{headers:{cookie:cookies}})
      assert.equal(r.status,role==='grid_worker'?403:200)
      if(role!=='grid_worker') assert.deepEqual(await r.json(),{url:'http://localhost:5173/local-life/',environment:'local'})
    }
  } finally {sqlite.close()}
})
