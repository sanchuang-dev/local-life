import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { publicActivitySummarySchema, participationInviteCodeSchema } from '@sanchuang-dev/local-life-contracts'
import { buildActivityShareUrl } from '../src/components/activity/share.ts'

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])
const escape = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const relative = url => url.pathname + url.search + url.hash

/** Fixed fixture, never a request-controlled redirect target. No business writes. */
export function createWechatShareLab({ siteUrl, activityId, inviteCode = null }) {
  const site = new URL(siteUrl)
  if (site.username || site.password || site.search || site.hash ||
    !(site.protocol === 'https:' || (site.protocol === 'http:' && LOOPBACK.has(site.hostname))) ||
    !['/', '/local-life/'].includes(site.pathname)) {
    throw new Error('Use the explicit resident HTTPS origin or local H5 base; no query or fragment')
  }
  const id = publicActivitySummarySchema.shape.id.parse(activityId)
  const invite = inviteCode === null ? null : participationInviteCodeSchema.parse(inviteCode)
  const target = new URL(buildActivityShareUrl(id, invite, { origin: site.origin, baseUrl: site.pathname }))
  const routeParams = new URLSearchParams({ activityId: id })
  if (invite) routeParams.set('invite', invite)
  const spa = new URL(site)
  if (site.pathname === '/') spa.search = routeParams.toString()
  else spa.hash = '/?' + routeParams.toString()
  const prefix = site.pathname + '__share-lab/'
  const urls = Object.freeze({
    direct: target.href,
    redirect: new URL(prefix + '302', site).href,
    javascript: new URL(prefix + 'replace', site).href,
    click: new URL(prefix + 'click', site).href,
    spa: spa.href,
  })
  function handle(req, res, next) {
    const path = req.url?.split('?')[0] ?? ''
    if (!path.startsWith(prefix)) {
      if (next) return next()
      res.writeHead(404, {'Cache-Control':'no-store'}).end()
      return
    }
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'same-origin')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (!['GET','HEAD'].includes(req.method)) {
      res.writeHead(405, {Allow:'GET, HEAD'}).end()
      return
    }
    // WeChat may append its own tracking query. It never changes the fixed target.
    // Do not reflect any request query into HTML, Location, or the shared link.
    const mode = path.slice(prefix.length)
    if (mode === '302') {
      res.writeHead(302, {Location:relative(target)}).end()
      return
    }
    if (!['','replace','click'].includes(mode)) {
      res.writeHead(404).end()
      return
    }
    const nonce = randomBytes(18).toString('base64')
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'nonce-" + nonce + "'; base-uri 'none'; frame-ancestors 'none'")
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    const title = mode === 'replace' ? 'C · JavaScript 完整导航' : mode === 'click' ? 'D · 主动点击完整导航' : '微信分享导航实验'
    const body = mode === '' ? '<ul>' + Object.entries(urls).map(([key,url])=>'<li><a href="'+escape(url)+'">'+key+'</a></li>').join('')+'</ul>'
      : '<p><a href="'+escape(relative(target))+'">进入同一活动页面</a></p>'
    const script = mode === 'replace' ? '<script nonce="'+nonce+'">location.replace('+JSON.stringify(relative(target))+')</script>' : ''
    res.writeHead(200)
    res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+title+'</title><h1>'+title+'</h1>'+body+script+'</html>')
  }
  return { urls, prefix, handle }
}

async function main() {
  const lab = createWechatShareLab({
    siteUrl: process.env.SHARE_LAB_SITE,
    activityId: process.env.SHARE_LAB_ACTIVITY_ID,
    inviteCode: process.env.SHARE_LAB_INVITE || null,
  })
  const site = new URL(process.env.SHARE_LAB_SITE)
  if (process.argv.includes('--vite')) {
    if (site.protocol !== 'http:' || !LOOPBACK.has(site.hostname) || !site.port || site.pathname !== '/local-life/') {
      throw new Error('Vite experiment is local-only; choose a separate explicit loopback port')
    }
    const { createServer: createViteServer } = await import('vite')
    const root = fileURLToPath(new URL('..', import.meta.url))
    const server = await createViteServer({
      root,
      configFile: resolve(root,'vite.config.ts'),
      server: {host:site.hostname,port:Number(site.port),strictPort:true},
      plugins:[{name:'isolated-wechat-share-lab',apply:'serve',configureServer(vite){vite.middlewares.use(lab.handle)}}],
    })
    await server.listen()
    console.log(JSON.stringify({mode:'local-navigation-only',entry:new URL(lab.prefix,site).href,urls:lab.urls}))
    return
  }
  const port = Number(process.env.SHARE_LAB_PORT)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Explicit SHARE_LAB_PORT required')
  // An authorized preview-domain reverse proxy may map ONLY lab.prefix here.
  // Never bind publicly or install a production route from this script.
  createServer(lab.handle).listen(port,'127.0.0.1',()=>{
    console.log(JSON.stringify({mode:'loopback-sidecar',port,prefix:lab.prefix,urls:lab.urls}))
  })
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
