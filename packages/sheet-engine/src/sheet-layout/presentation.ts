// Both the owner's Web view and the network-isolated image renderer use these presentation primitives.
export const cardFrameStyle = { minWidth: '0', padding: '20px', borderRadius: '8px', borderWidth: '1px', borderStyle: 'solid' } as const
export const cardGridStyle = { alignItems: 'start', gap: '16px' } as const

interface TextAppearance {
  fontSizeAtScale1: number
  minFontSizeAtScale1: number
  align: 'left' | 'center' | 'right'
  multiline: boolean
  overflow: string
}
interface OverlayRect { x: number; y: number; width: number; height: number }
interface MeasuredText {
  style: { fontSize: string }
  clientWidth: number; clientHeight: number; scrollWidth: number; scrollHeight: number
}

export function pdfOverlayStyle(rect: OverlayRect, appearance: TextAppearance, scale: number) {
  return { position: 'absolute', left: rect.x / 10000 + '%', top: rect.y / 10000 + '%',
    width: rect.width / 10000 + '%', height: rect.height / 10000 + '%', textAlign: appearance.align,
    fontSize: appearance.fontSizeAtScale1 * scale + 'px', lineHeight: '1.15', overflow: 'hidden',
    whiteSpace: appearance.multiline ? 'pre-wrap' : 'nowrap', pointerEvents: 'none' } as const
}

export function fitPdfValue(node: MeasuredText, appearance: TextAppearance, scale: number, minimumPixels = 0) {
  const min = Math.max(minimumPixels, appearance.minFontSizeAtScale1 * scale)
  const preferred = Math.max(min, appearance.fontSizeAtScale1 * scale)
  const overflows = () => node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight
  node.style.fontSize = preferred + 'px'
  const shrunk = appearance.overflow === 'shrink' && overflows() && min < preferred
  if (shrunk) {
    let low = min, high = preferred
    for (let i = 0; i < 12 && high - low > 0.1; i++) {
      const middle = (low + high) / 2
      node.style.fontSize = middle + 'px'
      if (overflows()) high = middle
      else low = middle
    }
    node.style.fontSize = low + 'px'
  }
  return { shrunk, overflow: overflows() }
}

export function pdfCanvasOptions<C, V>(canvas: C, viewport: V, transform: number[]) {
  // PDF.js AnnotationMode.DISABLE. Both surfaces flatten the source without interactive widget values.
  return { canvas, viewport, transform, annotationMode: 0 as const }
}
