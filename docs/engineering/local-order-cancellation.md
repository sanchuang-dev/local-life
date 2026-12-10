# 居民主动取消本地订单（ORD-01）

居民在 H5 订单详情可取消尚未完成的本地商品订单。入口由服务端判定，客户端不能提交状态、居民、金额或支付结果。

## 接口

- `POST /api/local-orders/:localOrderId/cancel`（`LOCAL_ORDER_ROUTES.myCancel`）
- 居民会话 + CSRF double-submit token + 可信 Origin；订单归属取自会话，他人订单一律 404。
- 成功返回 `{ cancelled: true, alreadyCancelled, order }`，`order` 是共享 `localOrderDetailSchema` 的真实服务端投影。重复请求不是第二次状态变更：已取消时返回 `alreadyCancelled: true`。
- 详情读取新增可选 `cancellationAllowed`，只用于显示入口；取消接口会重新校验全部事实，不能只信这个标志。

## 可取消范围

状态机允许 `registered`、`processing`、`pending_review` → `cancelled`。`verified`、`online_completed`、`cancelled`、`rejected` 均不可取消。`pending_review` 取消与工作人员“取消订单”共用同一条状态转换。

## 资金与支付竞态

取消不是退款，不写经营流水，不改历史金额。存在以下事实时直接拒绝：

- 已有 `local_order_online_completions`；
- 已有 `ledger_payment_order_links`（含人工实收关联）；
- 任一支付意图为 `paid`；
- 任一订单支付异常为 `open`；
- 任一支付证据复核异常为 `open`。

通过前置检查后，按支付单渠道先收敛：

- Mock：仅在隔离 Mock 环境启用时，由服务端驱动 `cancel`，经 PAY-03 落为可信终态；客户端不能提交成功标志。
- 微信：使用 PAY-11 的签名查单 → 关单请求 → 关单后签名查单。只有 `CLOSED`/`REVOKED`/`PAYERROR` 的可信结果才继续；`paid` 拒绝取消，`pending`/`uncertain`/`needs_review` 或关单未确认一律拒绝，订单和消费券保持原状。
- 未配置对应商户/渠道时无法证明关单，返回不可用，不猜测成功。

渠道收敛完成后，在一个 SQLite `BEGIN IMMEDIATE` 事务中重新读取全部支付事实；若支付通知或查单先一步写入 `paid`/完成事实，则取消失败。若取消先提交，之后到达的迟到成功由 PAY-03 保存为 open 复核异常，不完成订单、不重新占用已释放的消费券。

## 订单与消费券

取消事务内使用既有 `releaseUnpaidOrderCoupon`：

- 订单原商品/金额/券快照不变；
- 仅当券仍由本订单 `reserved` 时释放一次并写 `released` 事件；
- `void` 券保持不可用；已核销/已释放/状态异常时取消失败而不是重复返券；
- 审计写 `local_order.cancelled_by_resident`，时间线写居民发起的 `order.status_changed`。

## 居民交互

- 付款（包括零元兑换）与取消共用同一同步操作锁，执行期间另一操作不可用；服务端资金与事务保护仍为最终裁决。
- 取消成功直接应用写接口返回的订单详情，不依赖另一次 GET；旧请求的结果不能覆盖本次更新。失败保留真实订单状态并给出简明反馈。
- 取消作为支付区下方的次级操作，二次确认不暴露支付内部术语。

## 验证

```bash
pnpm --filter @sanchuang-dev/local-life-api exec node --import tsx --test test/local-order-cancellation.test.ts
```

覆盖：本人/他人/匿名/CSRF、重复取消、`pending_review`、Mock 待支付关闭与消费券只释放一次、Mock 迟到成功、open 支付异常阻断、微信可信关单、关单未确认、查单已付款完成订单、取消后迟到微信成功进入复核。真实微信资金验收仍由 #323 承担。
