import {
  Alert, App as AntdApp, Button, Card, Descriptions, Drawer,
  Space, Tag, Typography,
} from 'antd'
import { DataPanel, type DateRangeValue, type PanelColumn, type PanelFilter, type PanelQuery } from '../shared/components/DataPanel'
import { useEffect, useState } from 'react'
import type {
  PaymentDifference, PaymentDifferenceReason, PaymentDifferencesQuery,
} from '@sanchuang-dev/local-life-contracts'
import { OrderPaymentSection } from '../components/OrderPaymentSection'
import { PageInfoAlert } from '../components/PageInfoHelp'
import { describeLocalError } from '../services/localApi'
import {
  downloadPaymentReconciliation, getPaymentReconciliationDetail,
  listPaymentReconciliation, type PaymentDifferenceDetail,
} from '../services/payment-reconciliation'
import { formatCents } from '../services/ledger'
import { communityOptionsOf, useAdminFilterOptions } from './useAdminFilterOptions'

const REASONS: Record<PaymentDifferenceReason, string> = {
  local_consistent: '本地支付/完成/账本事实一致',
  awaiting_payment: '尚未完成支付',
  confirmation_timeout: '支付确认超时待查',
  provider_exception: '渠道证据或订单处理异常',
  duplicate_provider_event: '重复渠道事件待核对',
  manual_online_conflict: '人工与在线实收冲突',
  amount_mismatch: '金额或模拟属性不一致',
  channel_evidence_missing: '缺少渠道成功凭据',
  paid_not_projected: '已支付未形成订单完成',
  ledger_missing: '已完成但缺少线上账本',
  order_state_conflict: '订单与支付状态冲突',
  outbound_uncertain: '渠道预下单结果不确定',
}

const INITIAL: PaymentDifferencesQuery = {
  page: 1, pageSize: 20, source: 'all', status: 'difference',
}

function amount(value: number | null): string {
  return value === null ? '未产生事实' : formatCents(value)
}

type PaymentFilters = Omit<PaymentDifferencesQuery, 'page' | 'pageSize' | 'from' | 'to'> & { range?: DateRangeValue }
const INITIAL_FILTERS: PaymentFilters = { status: 'difference', source: 'all' }

/** Read-only payment reconciliation; independent of ledger batches. */
export function PaymentReconciliationPanel() {
  const { message } = AntdApp.useApp()
  const { communities, error: scopeError, retry: retryScope } = useAdminFilterOptions()
  const [query, setQuery] = useState<PaymentDifferencesQuery>(INITIAL)
  const [items, setItems] = useState<PaymentDifference[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<Error | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [exporting, setExporting] = useState(false)
  const [detailId, setDetailId] = useState<string | null>(null)
  const [detail, setDetail] = useState<PaymentDifferenceDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    listPaymentReconciliation(query, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        setItems(result.items)
        setTotal(result.total)
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return
        setItems([])
        setTotal(0)
        setError(new Error(describeLocalError(cause, '支付差异查询失败')))
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [query, refresh])

  useEffect(() => {
    if (!detailId) { setDetail(null); return }
    const controller = new AbortController()
    setDetail(null)
    setDetailError(null)
    setDetailLoading(true)
    getPaymentReconciliationDetail(detailId, controller.signal)
      .then((value) => { if (!controller.signal.aborted) setDetail(value) })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setDetailError(describeLocalError(cause, '无法读取支付差异详情'))
      })
      .finally(() => { if (!controller.signal.aborted) setDetailLoading(false) })
    return () => controller.abort()
  }, [detailId])

  const panelQuery: PanelQuery<PaymentFilters, never> = {
    page: query.page,
    pageSize: query.pageSize,
    filters: {
      status: query.status, source: query.source, reason: query.reason,
      communityId: query.communityId, range: { start: query.from, end: query.to },
    },
  }

  function applyQuery(next: PanelQuery<PaymentFilters, never>) {
    const { range, ...filters } = next.filters
    if (range?.start && range.end && range.start > range.end) {
      message.warning('结束日期不能早于开始日期')
      return false
    }
    setQuery({
      ...filters, status: filters.status ?? 'difference', source: filters.source ?? 'all',
      from: range?.start, to: range?.end, page: next.page, pageSize: next.pageSize,
    })
    return true
  }

  const filters: PanelFilter<PaymentFilters>[] = [
    { key: 'status', label: '核查状态', kind: 'select', options: [
      { label: '仅异常', value: 'difference' },
      { label: '全部', value: 'all' },
      { label: '本地一致', value: 'consistent' },
      { label: '待支付', value: 'awaiting' },
    ] },
    { key: 'source', label: '支付来源', kind: 'select', options: [
      { label: '全部来源', value: 'all' },
      { label: '模拟 Mock', value: 'mock' },
      { label: '微信 JSAPI', value: 'wechat_jsapi' },
      { label: '零元券单', value: 'zero_amount' },
    ] },
    { key: 'communityId', label: '社区', kind: 'select', options: communityOptionsOf(communities) },
    { key: 'reason', label: '差异类型', kind: 'select', options: Object.entries(REASONS).map(([value, label]) => ({ value, label })), advanced: true },
    { key: 'range', label: '业务日', kind: 'dateRange', advanced: true },
  ]

  async function exportCurrent() {
    setExporting(true)
    try {
      const result = await downloadPaymentReconciliation(query)
      message.success('已下载 ' + result.filename + '，本地核查结果 ' + (result.rows ?? '未知') + ' 行')
    } catch (cause) {
      message.error(describeLocalError(cause, '支付差异导出失败'))
    } finally {
      setExporting(false)
    }
  }

  const columns: PanelColumn<PaymentDifference, never>[] = [
    {
      title: '订单 / 商户单号',
      key: 'order', width: 220,
      render: (_value, row) => (
        <Space orientation="vertical" size={2}>
          <Typography.Text>{row.merchantOrderNo}</Typography.Text>
          <Typography.Text type="secondary">{row.businessDate} · {row.orderId.slice(0, 8)}</Typography.Text>
        </Space>
      ),
    },
    {
      title: '核查结论', key: 'reason', width: 215,
      render: (_value, row) => (
        <Space orientation="vertical" size={2}>
          <Tag color={row.status === 'difference' ? 'orange' : row.status === 'consistent' ? 'green' : 'default'}>
            {REASONS[row.reason]}
          </Tag>
          <Typography.Text type="secondary">
            {row.source === 'zero_amount' ? '零元券单，无渠道现金' : row.simulated ? 'Mock · 仅测试' : '微信 JSAPI'}
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: '金额（元）', key: 'amount', width: 180,
      render: (_value, row) => (
        <Space orientation="vertical" size={1}>
          <span>应付 {amount(row.netAmountCents)}</span>
          <Typography.Text type="secondary">完成 {amount(row.completionAmountCents)}</Typography.Text>
          <Typography.Text type="secondary">线上账本 {amount(row.ledgerAmountCents)}</Typography.Text>
        </Space>
      ),
    },
  ]

  return (
    <>
      <PageInfoAlert
        title="核查口径"
        description="业务日按北京时间的支付单创建日计算；Mock 不计入真实收款。"
      />
      {scopeError && <Alert type="warning" description={scopeError} action={<Button onClick={retryScope}>重试社区加载</Button>}/>}
      <DataPanel<PaymentDifference, PaymentFilters, never>
        id="payment-reconciliation"
        label="支付核查列表"
        rowKey={(row) => row.intentId}
        query={panelQuery}
        onQueryChange={applyQuery}
        initialFilters={INITIAL_FILTERS}
        data={{ rows: items, total, loading, error: error ?? undefined }}
        filters={filters}
        columns={columns}
        onRefresh={() => setRefresh((value) => value + 1)}
        toolbarExtra={<Button loading={exporting} onClick={() => void exportCurrent()}>导出当前筛选 CSV</Button>}
        rowActions={() => [{ key: 'detail', label: '核查详情', onClick: (row) => setDetailId(row.intentId) }]}
        pageSizeOptions={[10, 20, 50, 100]}
        errorTitle="支付核查加载失败"
        emptyText="当前条件没有支付核查记录"
      />
      <Drawer
        title="支付差异定位（只读）"
        open={detailId !== null}
        onClose={() => setDetailId(null)}
        size={640}
        destroyOnHidden
      >
        {detailLoading && <Typography.Text>核查中…</Typography.Text>}
        {detailError && <Alert type="error" description={detailError}/>}
        {detail && (
          <Space orientation="vertical" style={{ width: '100%' }} size={12}>
            <Alert
              type={detail.status === 'difference' ? 'warning' : 'info'}
              title={REASONS[detail.reason]}
              description="本页仅供核查，不修改支付或账本。"
            />
            <Descriptions bordered size="small" column={1}>
              <Descriptions.Item label="支付单">{detail.intentId}</Descriptions.Item>
              <Descriptions.Item label="订单">{detail.orderId}</Descriptions.Item>
              <Descriptions.Item label="来源">{detail.source} {detail.simulated ? '（仅测试）' : ''}</Descriptions.Item>
              <Descriptions.Item label="应付金额">{amount(detail.netAmountCents)}</Descriptions.Item>
              <Descriptions.Item label="完成金额">{amount(detail.completionAmountCents)}</Descriptions.Item>
              <Descriptions.Item label="线上账本">{amount(detail.ledgerAmountCents)}</Descriptions.Item>
              <Descriptions.Item label="渠道账单">未接入，不可判定匹配</Descriptions.Item>
              <Descriptions.Item label="银行结算">未核实</Descriptions.Item>
            </Descriptions>
            {detail.recoveryChecks.length > 0 && (
              <Card size="small" title="微信渠道恢复核查（只读）">
                <Space orientation="vertical" size={6}>
                  {detail.recoveryChecks.map((check, i) => (
                    <Typography.Text key={i} type="secondary">
                      {check.createdAt} · {check.operation} · {check.result} · {check.detailCode}
                    </Typography.Text>
                  ))}
                </Space>
              </Card>
            )}
            <OrderPaymentSection order={detail.order}/>
          </Space>
        )}
      </Drawer>
    </>
  )
}
