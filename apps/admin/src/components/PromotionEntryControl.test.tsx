// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PromotionEntryControl } from './PromotionEntryControl'
import { getPromotionEntry } from '../services/promotion-entry'
vi.mock('../services/promotion-entry', () => ({getPromotionEntry:vi.fn()}))
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals()})
it('loads on demand, shows the local warning and copies exactly the QR target',async()=>{
  const url='http://localhost:5222/local-life/'
  vi.mocked(getPromotionEntry).mockResolvedValue({url,environment:'local'})
  const writeText=vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText}})
  render(<PromotionEntryControl/>)
  expect(getPromotionEntry).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:'推广二维码'}))
  expect(await screen.findByText(url)).toBeTruthy()
  expect(screen.getByText('本地测试码 · 仅开发机可访问')).toBeTruthy()
  expect(screen.getByRole('img', {name:'平台推广二维码图片'}).tagName.toLowerCase()).toBe('svg')
  expect(screen.getByRole('button',{name:'下载二维码'})).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'复制地址'}))
  await waitFor(()=>expect(writeText).toHaveBeenCalledWith(url))
  expect(await screen.findByText('地址已复制')).toBeTruthy()
  const drawImage=vi.fn(), fillRect=vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({drawImage,fillRect} as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype,'toDataURL').mockReturnValue('data:image/png;base64,AAAA')
  vi.stubGlobal('Image', class { src=''; decode=vi.fn().mockResolvedValue(undefined) })
  const NativeURL=URL
  const createObjectURL=vi.fn().mockReturnValue('blob:promotion-test')
  const revokeObjectURL=vi.fn()
  vi.stubGlobal('URL',class extends NativeURL {
    static createObjectURL=createObjectURL
    static revokeObjectURL=revokeObjectURL
  })
  let downloaded: {href:string; filename:string}|undefined
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(function(this:HTMLAnchorElement) {
    downloaded={href:this.href,filename:this.download}
  })
  fireEvent.click(screen.getByRole('button',{name:'下载二维码'}))
  await waitFor(()=>expect(downloaded).toEqual({href:'data:image/png;base64,AAAA',filename:'本地生活-local-推广二维码.png'}))
  expect(drawImage).toHaveBeenCalledWith(expect.anything(),0,0,720,720)
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:promotion-test')
})
