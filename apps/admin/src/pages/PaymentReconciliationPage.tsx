import { Result } from 'antd'
import { useAdminAuth } from '../app/auth-context'
import { PageHeader } from '../components/PageHeader'
import { PaymentReconciliationPanel } from './PaymentReconciliationPanel'

export function PaymentReconciliationPage() {
  const { session } = useAdminAuth()
  return (
    <div className="page">
      <PageHeader title="支付异常核查" description="仅核查本地支付、订单与账本；微信渠道账单未核对，银行结算未核实。"/>
      <div className="page-stack">
        {session.staff.role === 'grid_worker' ? (
          <Result status="403" title="无支付核查权限"/>
        ) : <PaymentReconciliationPanel />}
      </div>
    </div>
  )
}
