import { useState } from 'react'
import { ChevronDown, MessageCircle } from 'lucide-react'
import type { OperatorContactState } from '../../hooks/useOperatorContact'

type OperatorContactCardProps = {
  state: OperatorContactState
  onReload: () => void
}

type Contact = Extract<OperatorContactState, { status: 'ready' }>['data']

function ContactEntry({ data }: { data: Contact }) {
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const { community, operatorDisplayName, qrImageUrl } = data
  return (
    <section className="mt-3 rounded-2xl border border-slate-100 bg-white px-4 shadow-sm">
      <button type="button" aria-expanded={open} aria-controls="operator-contact-qr"
        onClick={() => { setOpen(!open); setFailed(false) }}
        className="flex min-h-[56px] w-full items-center gap-3 py-2 text-left">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-[#e8f6f0] text-[#116d63]">
          <MessageCircle size={19} aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold text-slate-900">联系社区工作人员</span>
          {operatorDisplayName && <span className="block truncate text-[12px] text-slate-500">{operatorDisplayName}</span>}
        </span>
        <ChevronDown size={17} aria-hidden="true" className={open ? 'shrink-0 rotate-180 text-slate-400' : 'shrink-0 text-slate-400'} />
      </button>
      {open && (
        <div id="operator-contact-qr" className="border-t border-slate-100 pb-4 pt-3">
          {failed ? (
            <p role="status" className="rounded-xl bg-slate-50 p-3 text-[13px] text-slate-500">二维码暂时无法加载，请稍后重试。</p>
          ) : (
            <div className="mx-auto w-full max-w-[240px] rounded-xl bg-white p-2">
              <img src={qrImageUrl} alt={community.name + '工作人员企业微信二维码'}
                className="aspect-square w-full object-contain" onError={() => setFailed(true)} />
            </div>
          )}
          {!failed && <p className="mt-2 text-center text-[13px] text-slate-500">在微信中长按识别二维码，添加工作人员</p>}
        </div>
      )}
    </section>
  )
}

export function OperatorContactCard({ state, onReload }: OperatorContactCardProps) {
  if (state.status === 'idle' || state.status === 'loading' || state.status === 'hidden') return null
  if (state.status === 'error') return (
    <section className="mt-3 rounded-2xl border border-slate-100 bg-white p-4" role="status">
      <p className="text-[13px] text-slate-500">暂时无法获取社区联系方式。</p>
      <button type="button" onClick={onReload} className="min-h-[44px] text-[13px] font-semibold text-[#116d63]">重试</button>
    </section>
  )
  return <ContactEntry key={state.data.community.id} data={state.data} />
}
