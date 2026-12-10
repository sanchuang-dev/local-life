import { useEffect, useRef, useState } from 'react'
import { ChevronRight, Download, Gift, Heart, QrCode, Sparkles, X } from 'lucide-react'
import type { OperatorContactState } from '../../hooks/useOperatorContact'

type Props = { state: OperatorContactState; onReload: () => void }
type Contact = Extract<OperatorContactState, { status: 'ready' }>['data']

function ContactEntry({ data }: { data: Contact }) {
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const { community, operatorDisplayName, qrImageUrl } = data
  const name = operatorDisplayName || '社区小伙伴'

  useEffect(() => {
    const node = dialog.current
    if (open && node && !node.open) node.showModal()
    return () => { if (node?.open) node.close() }
  }, [open])

  const close = () => setOpen(false)
  return (
    <>
      <button type="button" aria-haspopup="dialog"
        onClick={() => { setFailed(false); setLoaded(false); setOpen(true) }}
        className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full bg-[#fff0d9] px-3 text-[13px] font-bold text-[#a85d24]">
        <Gift size={17} strokeWidth={2} aria-hidden="true" /> 街坊福利 <ChevronRight size={13} aria-hidden="true" />
      </button>
      <dialog ref={dialog} aria-labelledby="benefit-invite-title"
        onCancel={(event) => { event.preventDefault(); close() }}
        onClick={(event) => { if (event.target === event.currentTarget) close() }}
        className="fixed inset-0 m-auto max-h-[calc(100dvh-40px)] w-[calc(100%-32px)] max-w-[344px] overflow-y-auto rounded-3xl bg-[#fffaf1] p-0 text-[#20463a] shadow-2xl backdrop:bg-[#0b241c]/55">
        {open && <div className="relative overflow-hidden rounded-3xl">
          <div className="relative overflow-hidden bg-gradient-to-br from-[#fbe6b5] via-[#fff4d6] to-[#e3f2d9] px-5 pb-6 pt-8 text-center">
            <div aria-hidden="true" className="pointer-events-none absolute -left-10 -top-12 size-36 rounded-full bg-white/35" />
            <div aria-hidden="true" className="pointer-events-none absolute -bottom-10 -right-8 size-36 rounded-full bg-[#b3ddae]/35" />
            <Sparkles size={22} aria-hidden="true" className="absolute left-6 top-8 rotate-[-15deg] text-[#d8a24a]" />
            <Heart size={22} aria-hidden="true" className="absolute bottom-9 right-6 rotate-12 text-[#d8a24a]" />
            <button type="button" autoFocus onClick={close} aria-label="关闭福利邀请"
              className="absolute right-2 top-2 grid size-11 place-items-center rounded-full text-[#52695b] hover:bg-white/70"><X size={21} /></button>
            <div className="relative mx-auto grid size-14 place-items-center rounded-3xl bg-[#fffaf2] text-[#b97729] shadow-[0_4px_18px_#b8843726]"><Gift size={30} strokeWidth={1.8} aria-hidden="true" /></div>
            <p className="relative mt-3 text-xs font-medium text-[#627b58]">{community.name}</p>
            <h2 id="benefit-invite-title" className="relative mt-1 break-words text-[26px] font-extrabold leading-tight tracking-tight text-[#17664f]">街坊福利，一起薅！</h2>
            <p className="relative mt-3 break-words text-[14px] leading-6 text-[#526b52]"><strong className="text-[#275e48]">{name}</strong> 邀请你来看看<br />社区好物、优惠和身边的新活动</p>
          </div>
          <div className="px-6 pb-6 pt-1 text-center">
            <div className="-mt-3 relative mx-auto grid min-h-[200px] w-full max-w-[218px] place-items-center rounded-2xl border border-[#e9e8d7] bg-white p-3 shadow-[0_6px_18px_#57784e0e]">
              {failed ? <div className="flex flex-col items-center gap-2 py-5 text-sm text-slate-500"><QrCode size={30} aria-hidden="true" />二维码暂时无法加载<button type="button" className="min-h-11 text-[#116d63]" onClick={() => { setFailed(false); setLoaded(false) }}>重试</button></div> :
                <img src={qrImageUrl} alt={name + '的企业微信二维码'} onLoad={() => setLoaded(true)} onError={() => setFailed(true)}
                  draggable={false} className="block h-auto max-h-[194px] w-full object-contain" style={{ WebkitTouchCallout: 'default', userSelect: 'auto' }} />}
            </div>
            {!failed && <>
              <p className="mt-4 text-[14px] font-semibold text-[#245c48]">长按二维码识别或保存</p>
              <p className="mt-1 text-xs leading-5 text-[#809080]">添加好友，及时了解社区福利</p>
              {loaded && <a href={qrImageUrl} download="社区福利二维码" className="mt-4 inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full bg-[#eaf3e7] px-5 text-[13px] font-semibold text-[#287052]"><Download size={15} aria-hidden="true" />保存二维码</a>}
            </>}
          </div>
        </div>}
      </dialog>
    </>
  )
}

export function OperatorContactCard({ state, onReload }: Props) {
  if (state.status === 'error') return <button type="button" onClick={onReload} className="min-h-11 shrink-0 text-xs text-[#116d63]">福利入口重试</button>
  if (state.status !== 'ready') return null
  return <ContactEntry key={state.data.community.id + ':' + state.data.operatorDisplayName} data={state.data} />
}
