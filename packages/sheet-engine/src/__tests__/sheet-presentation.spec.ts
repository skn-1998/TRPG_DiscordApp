import { fitPdfValue, pdfOverlayStyle, pdfCanvasOptions } from '../sheet-layout/presentation'

const appearance = { fontSizeAtScale1: 14, minFontSizeAtScale1: 10, align: 'right' as const, multiline: false, overflow: 'shrink' }
it('Webと画像のPDFは同一のページ座標・フォント倍率・注釈非表示を使う', () => {
  const style = pdfOverlayStyle({ x: 100000, y: 300000, width: 200000, height: 50000 }, appearance, 2)
  expect(style).toMatchObject({ left: '10%', top: '30%', width: '20%', height: '5%', fontSize: '28px', textAlign: 'right' })
  expect(pdfCanvasOptions('canvas', 'viewport', [1,0,0,1,0,-400])).toMatchObject({ annotationMode: 0, transform: [1,0,0,1,0,-400] })
})
it('実測して縮小し、最小サイズでも読めないときは両方の画面に同じ診断を返す', () => {
  const node = { style: { fontSize: '' }, clientWidth: 18, clientHeight: 20, get scrollWidth() { return 2 * parseFloat(this.style.fontSize) }, scrollHeight: 20 }
  expect(fitPdfValue(node, appearance, 1)).toEqual({ shrunk: true, overflow: true })
  expect(node.style.fontSize).toBe('10px')
  node.clientWidth = 24
  expect(fitPdfValue(node, appearance, 1)).toEqual({ shrunk: true, overflow: false })
  expect(parseFloat(node.style.fontSize)).toBeCloseTo(12, 1)
})
