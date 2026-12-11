import assert from 'node:assert/strict'
import test from 'node:test'
import { workbenchPaymentLabel, workbenchOrderStatus } from '../src/components/life/workbenchPayment.ts'

test('workbench payment labels distinguish channel, zero, simulated and manual facts', () => {
  assert.equal(workbenchPaymentLabel({ status: 'verified', payment: null }), '未发起在线支付')
  assert.equal(workbenchPaymentLabel({ status: 'pending_review', payment: { status: 'pending', simulated: false } }), '待支付')
  assert.equal(workbenchPaymentLabel({ status: 'pending_review', payment: { status: 'paid', simulated: false } }), '支付确认中')
  assert.equal(workbenchPaymentLabel({ status: 'online_completed', payment: { channel: null } }), '消费券兑换 · 无现金')
  assert.equal(workbenchPaymentLabel({ status: 'online_completed', payment: { channel: 'mock', simulated: true } }), '模拟交易 · 未扣款')
  assert.equal(workbenchPaymentLabel({ status: 'online_completed', payment: { channel: 'wechat_jsapi', simulated: false } }), '线上交易完成')
})

test('in-flight payments never appear as pending manual verification', () => {
  assert.equal(workbenchOrderStatus({status: 'pending_review', payment: {status: 'pending'}}).label, '待支付')
  assert.equal(workbenchOrderStatus({status: 'pending_review', payment: {status: 'paid'}}).label, '支付确认中')
  assert.equal(workbenchOrderStatus({status: 'pending_review', payment: null}), null)
  assert.equal(workbenchOrderStatus({status: 'online_completed', payment: {simulated: true}}).label, '模拟交易')
})

test('staff sees server-projected expiry and cancellation',()=>{
  assert.equal(workbenchOrderStatus({status:'registered',expiryPending:true,payment:{status:'pending'}}).label,'支付确认中')
  assert.equal(workbenchOrderStatus({status:'cancelled',cancellationReason:'expiry',payment:{status:'closed'}}).label,'到期取消')
})
