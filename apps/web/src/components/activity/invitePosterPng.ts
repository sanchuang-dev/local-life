import type { ActivityThemeTokens } from './activityVisual'

export type InvitePosterInput = {
  title: string
  subtitle: string
  progress: string
  artworkCandidates: string[]
  tokens: ActivityThemeTokens
  shareUrl: string
}

function loadImage(src: string, cors: boolean): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    const timer = window.setTimeout(() => finish(false), 2500)
    function finish(ok: boolean) {
      window.clearTimeout(timer)
      image.onload = null
      image.onerror = null
      if (ok && image.naturalWidth > 0 && image.naturalHeight > 0) resolve(image)
      else reject(new Error('Poster image unavailable'))
    }
    image.onload = () => finish(true)
    image.onerror = () => finish(false)
    if (cors) image.crossOrigin = 'anonymous'
    image.src = src
  })
}

/** Use only CORS-safe artwork. A failed remote image must not taint the PNG. */
async function loadArtwork(candidates: string[]): Promise<HTMLImageElement | null> {
  for (const candidate of candidates) {
    try {
      return await loadImage(candidate, true)
    } catch {
      // Try the next configured or bundled image.
    }
  }
  return null
}

function wrapText(ctx: CanvasRenderingContext2D, value: string, maxWidth: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const char of Array.from(value)) {
    if (char === '\n' || (line && ctx.measureText(line + char).width > maxWidth)) {
      lines.push(line)
      line = char === '\n' ? '' : char
    } else {
      line += char
    }
  }
  if (line) lines.push(line)
  return lines
}

function paintPoster(input: InvitePosterInput, qr: HTMLImageElement, artwork: HTMLImageElement | null): string {
  const canvas = document.createElement('canvas')
  canvas.width = 640
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Poster canvas unavailable')
  const { tokens } = input
  const titleFont = 'bold 34px sans-serif'
  const subtitleFont = '26px sans-serif'
  const progressFont = 'bold 26px sans-serif'
  const captionFont = 'bold 27px sans-serif'
  const smallFont = '23px sans-serif'
  ctx.font = titleFont
  const title = wrapText(ctx, input.title, 560)
  ctx.font = subtitleFont
  const subtitle = wrapText(ctx, input.subtitle, 560)
  ctx.font = progressFont
  const progress = wrapText(ctx, input.progress, 560)
  const artHeight = artwork ? Math.min(520, Math.ceil(576 * artwork.naturalHeight / artwork.naturalWidth)) : 0
  canvas.height = 48 + artHeight + (artwork ? 28 : 0) + title.length * 44 + subtitle.length * 36
    + progress.length * 36 + 28 + 344 + 48 + 38 + 32
  ctx.fillStyle = tokens.surfaceMuted
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  let y = 24
  if (artwork) {
    const scale = Math.min(576 / artwork.naturalWidth, artHeight / artwork.naturalHeight)
    const width = artwork.naturalWidth * scale
    const height = artwork.naturalHeight * scale
    ctx.drawImage(artwork, (640 - width) / 2, y + (artHeight - height) / 2, width, height)
    y += artHeight + 28
  }
  ctx.textAlign = 'center'
  ctx.textBaseline = 'top'
  const drawLines = (lines: string[], font: string, color: string, step: number) => {
    ctx.font = font
    ctx.fillStyle = color
    for (const line of lines) {
      ctx.fillText(line, 320, y)
      y += step
    }
  }
  drawLines(title, titleFont, tokens.primaryStrong, 44)
  drawLines(subtitle, subtitleFont, tokens.textMuted, 36)
  drawLines(progress, progressFont, tokens.text, 36)
  y += 16
  // A separate white quiet zone; no text, logo or overlay covers the invite QR.
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(144, y, 352, 352)
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(qr, 156, y + 12, 328, 328)
  y += 368
  drawLines(['扫码加入三人团'], captionFont, tokens.primaryStrong, 38)
  drawLines(['好友打开后需主动确认加入'], smallFont, tokens.textMuted, 32)
  const png = canvas.toDataURL('image/png')
  if (!png.startsWith('data:image/png;base64,')) throw new Error('Poster PNG unavailable')
  return png
}

/** Rasterize the exact QR already rendered from the server-backed invite URL. */
export async function renderInvitePosterPng(input: InvitePosterInput, qrSvg: SVGSVGElement): Promise<string> {
  const svg = new XMLSerializer().serializeToString(qrSvg)
  const [qr, artwork] = await Promise.all([
    loadImage('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg), false),
    loadArtwork(input.artworkCandidates),
  ])
  try {
    return paintPoster(input, qr, artwork)
  } catch (error) {
    // A fresh canvas without artwork remains exportable if an image is tainted.
    if (!artwork) throw error
    return paintPoster(input, qr, null)
  }
}
