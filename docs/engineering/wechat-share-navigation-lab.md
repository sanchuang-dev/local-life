# LL-SHARE-01 (#346) 微信分享导航实验

目标：控制导航变量，不把 wx.ready 或分享 API 注册成功当成实际聊天卡片。只使用微信公开 JS-SDK 和标准导航；不改变业务分享 URL、身份、邀请码、签名逻辑或正式路由。

## 使用

在独立 worktree 安装冻结依赖，构建 contracts。实验脚本位于 apps/web/scripts/wechat-share-lab.mjs，通过真实业务 buildActivityShareUrl 生成同一活动目标。由操作者配置一个已发布、未结束的测试活动 UUID，以及有资格分享的测试团真实邀请码（可选；不生成、猜测或替换邀请码）。所有中转端点固定目标，忽略微信附加的请求参数（不允许覆盖固定目标），拒绝外站跳转和 POST，不持久化记录或自动发消息。

Windows 本地 PowerShell，在 apps/web 目录执行：

```powershell
$env:SHARE_LAB_SITE='http://localhost:5196/local-life/'
$env:SHARE_LAB_ACTIVITY_ID='<真实本地测试活动 UUID>'
# 可选：$env:SHARE_LAB_INVITE='<测试团有效邀请码>'
node --experimental-strip-types scripts/wechat-share-lab.mjs --vite
```

5196 是独立实验端口，不修改标准 dev:local 端口、数据库或常驻服务。此模式仅证明导航；现有签名 API 会拒绝未配置的 origin，不伪装真实公众号签名。Vite 使用原 H5 代码及已有 API proxy。

真机阶段必须另获在线实验部署授权：同一已获公众号 JS 安全域名授权的 HTTPS 预览站，将唯一前缀 /__share-lab/ 原样代理到本机回环 sidecar（仅该前缀；其它路径仍由原站处理）。SHARE_LAB_SITE 设置为实际该站根地址，SHARE_LAB_PORT 显式选择独立回环端口；运行相同脚本（不带 --vite）。不修改正式环境、公众号配置或用户身份；实验结束撤去专用代理及进程。未授权不部署。

## 对照设计

保持相同微信版本、测试账户、活动、有效邀请、标题/描述/封面、公众号与最终目标。每组用新聊天消息打开，不用上一轮的后退历史复用 WebView。记录初始 URL、到达 URL（脱敏 OAuth code/state 等）、实际签名请求 URL（保留 query、去 hash）、SDK ready/error、最终发送消息的截图。签名请求可通过获准的真机调试网络记录核对；无网络记录则标未核实。既有分享面板可观测 ready/error，未加入开放团的接收者可能没有该面板，不能将其当作签名失败。发送由测试者自己点击微信菜单「转发给朋友」，不得自动发消息。收到消息后重新打开再分享，记录二次传播；核对加入测试团时活动 ID/邀请码和实际归因，避免重复入团污染后续组。

| 组 | 进入方式 | 初始 URL | 本地入口验证 | Android / iOS 最终消息及二次传播 |
|---|---|---|---|---|
| A | 聊天普通 URL 直接打开 | direct | 目标与实际 H5 shell HTTP 200；未验微信渲染 | 待真机 |
| B | 同域 HTTP 302 | redirect | HTTP 302、Location 精确、跟随返回 H5 200 | 待真机 |
| C | HTML location.replace | javascript | HTTP 200，脚本目标及 CSP nonce 校验；未执行真机 JS | 待真机 |
| D | HTML 用户主动点击 href | click | HTTP 200，href 精确；未执行真机点击 | 待真机 |
| E | 原站 legacy 根 URL → SPA detail | spa | 现有根路由重定向纯函数测试通过 | 待真机 |
| F | 现有真实二维码扫码 | direct 对应二维码 | 原业务二维码不改 | 待真机 |
| G | 已有图文卡片打开 | 同一实际活动 | 不模拟卡片 | 待真机 |
| H | 合规微信 OAuth 返回 | 从 direct 通过原登录入口 | 原 returnTo 机制，不新增中转 | 待真机/公众号配置 |

重要：C/D 的中转 HTML 不注册 SDK，所有 SDK 操作发生在同一真实活动页。对照 E 使用现有 communityRootRedirect，不人工伪造 history。A 与 F 可共用完全相同目标。G 需要真实已生成的同活动卡片；无法取得则记录阻塞。真实设备最终结果为空，不支持工程化结论。

## Windows 离线证据（2026-12-10）

在独立 5196 Vite 实验服务使用本地已发布活动「【联调】健康生活体验日」；无真实团邀请，因此本地实际 HTTP 探测为 activity-only，邀请码透传由受控契约测试证明。11/11（wechat-share-lab、activity-share-url、wechat-share）通过；真实 HTTP 302、HTML 中转、点击页、实验入口均正确，跟随 302 返回实际 H5 shell 200。没有执行微信内置浏览器、真实 JS-SDK 认证、消息发送、二次分享或归因，不声称真机验收通过。
