import { CopyOutlined, DownloadOutlined, QrcodeOutlined } from '@ant-design/icons'
import { Button, Modal, QRCode, Space, Spin, Typography } from 'antd'
import { useEffect, useRef, useState } from 'react'
import type { PromotionEntry } from '@sanchuang-dev/local-life-contracts'
import { getPromotionEntry } from '../services/promotion-entry'

const labels: Record<PromotionEntry['environment'], string> = {
  production: '正式推广码',
  mvp: 'MVP 验收码 · 不用于正式推广',
  local: '本地测试码 · 仅开发机可访问',
  other: '非正式环境 · 不用于正式推广',
}

export function PromotionEntryControl() {
  const [open, setOpen] = useState(false)
  const [entry, setEntry] = useState<PromotionEntry | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [downloading, setDownloading] = useState(false)
  const qr = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setEntry(null)
    setError('')
    setNotice('')
    void getPromotionEntry(controller.signal).then(data => {
      if (!controller.signal.aborted) setEntry(data)
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '推广二维码暂不可用')
    })
    return () => controller.abort()
  }, [open, attempt])
  async function copy() {
    if (!entry) return
    try {
      await navigator.clipboard.writeText(entry.url)
      setNotice('地址已复制')
    } catch {
      setNotice('无法自动复制，请选中地址手动复制')
    }
  }
  async function download() {
    const svg = qr.current?.querySelector('svg')
    if (!entry || !svg || downloading) return
    setDownloading(true)
    setNotice('')
    let objectUrl: string | undefined
    try {
      const source = new XMLSerializer().serializeToString(svg)
      objectUrl = URL.createObjectURL(new Blob([source], { type: 'image/svg+xml;charset=utf-8' }))
      const image = new Image()
      image.src = objectUrl
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 720
      const context = canvas.getContext('2d')
      if (!context) throw new Error('无法生成图片')
      context.fillStyle = '#fff'
      context.fillRect(0, 0, 720, 720)
      context.imageSmoothingEnabled = false
      context.drawImage(image, 0, 0, 720, 720)
      const anchor = document.createElement('a')
      anchor.href = canvas.toDataURL('image/png')
      anchor.download = '本地生活-' + entry.environment + '-推广二维码.png'
      anchor.click()
    } catch {
      setNotice('图片下载失败，请重试')
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      setDownloading(false)
    }
  }
  return <>
    <Button aria-label="推广二维码" icon={<QrcodeOutlined />} onClick={() => { setEntry(null); setOpen(true) }}>推广二维码</Button>
    <Modal title="平台推广二维码" open={open} onCancel={() => setOpen(false)} footer={null} width={420} destroyOnHidden>
      <div style={{ textAlign: 'center', padding: '16px 0 8px' }}>
        {error ? <Space orientation="vertical"><Typography.Text type="danger" role="alert">{error}</Typography.Text><Button onClick={() => setAttempt(n => n + 1)}>重试</Button></Space>
          : !entry ? <Spin /> : <Space orientation="vertical" size={14} style={{ width: '100%' }}>
            <Typography.Text strong type={entry.environment === 'production' ? undefined : 'warning'}>{labels[entry.environment]}</Typography.Text>
            <div ref={qr} style={{ display: 'flex', justifyContent: 'center' }}>
              <QRCode type="svg" value={entry.url} size={224} marginSize={4} color="#000000" bgColor="#ffffff" bordered={false} errorLevel="M" aria-label="平台推广二维码图片" />
            </div>
            <Typography.Text style={{ overflowWrap: 'anywhere', userSelect: 'text' }}>{entry.url}</Typography.Text>
            <Space wrap>
              <Button aria-label="复制地址" icon={<CopyOutlined />} onClick={() => void copy()}>复制地址</Button>
              <Button aria-label="下载二维码" type="primary" icon={<DownloadOutlined />} loading={downloading} onClick={() => void download()}>下载二维码</Button>
            </Space>
            {notice && <Typography.Text type="secondary" role="status">{notice}</Typography.Text>}
          </Space>}
      </div>
    </Modal>
  </>
}
