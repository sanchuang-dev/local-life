# PAY-12：居民 H5 真实微信支付

任务 #322。官方接口：[JSAPI 调起支付](https://pay.wechatpay.cn/doc/v3/merchant/4012791857)。H5 调用现有 PAY-10 预下单契约，原样传递服务端签名参数给原生 bridge。浏览器回调只提供返回提示，实际交易完成依据 PAY-05 的 online_completed。

- 支付前重新读取所属订单；沿用未完成的同渠道 intent 和服务端预支付凭据复用机制；异常/过期由 PAY-11 确认，禁止盲目换单。
- 收银台返回后有限次读取订单；手动刷新和页面重新可见时再次读取，不提供客户端可信确认、内部 Token 或关单权限。
- 现有恢复入口 POST /api/internal/payments/wechat/recover、POST /api/internal/payments/outbox/consume 仍需要可信运行调度。PAY-11 文档明确未内置自动定时任务；本次不证明生产主机已配置外部调度。PAY-13 (#323) 必须核实实际调度、失败监控和真实交易证据；未确认前不得宣称正式资金闭环通过。
- 不改商户配置、后端支付状态机、账本、迁移及生产环境；真实收银台和资金验收归 PAY-13。
