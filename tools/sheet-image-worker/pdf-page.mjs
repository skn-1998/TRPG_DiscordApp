// この関数はworkerのChromiumで実行する。受信済みの原本と表示文字列だけを使う。
export async function paginatePdf({ header, doc }) {
  const pdfjs = await import('/pdfjs/build/pdf.mjs')
  const { pdfOverlayStyle, fitPdfValue, pdfCanvasOptions } = await import('/presentation.js')
  pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs/build/pdf.worker.mjs'
  const task = pdfjs.getDocument({
    url: '/source.pdf', cMapUrl: '/pdfjs/cmaps/', cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/', wasmUrl: '/pdfjs/wasm/',
    isEvalSupported: false, enableXfa: false, useSystemFonts: false
  })
  const pdf = await task.promise
  const articles = []
  const diagnostics = new Set()
  const glyphs = header.characterName + header.caption + doc.overlays.map(item => item.text).join('') + '123456 /'
  await document.fonts.load('18px "Noto Sans JP Variable"', Array.from(new Set(glyphs)).join(''))
  try {
    if (pdf.numPages > 6) throw new Error('image-budget-exceeded')
    if (doc.overlays.some(item => item.pageIndex >= pdf.numPages)) throw new Error('pdf-page-unavailable')
    for (let source = 1; source <= pdf.numPages; source++) {
      const page = await pdf.getPage(source)
      const natural = page.getViewport({ scale: 1, rotation: page.rotate })
      const overlays = doc.overlays.filter(item => item.pageIndex === source - 1)
      // 原ページの全幅・縦横比を維持する。縦長の用紙は同じ倍率の連続した領域に分ける。
      const scale = 1136 / natural.width
      const viewport = page.getViewport({ scale, rotation: page.rotate })
      const height = Math.ceil(viewport.height)
      const boxes = overlays.map(item => ({
        item, top: item.rect.y / 1e6 * viewport.height, height: item.rect.height / 1e6 * viewport.height
      }))
      const pageBreakBoxes = [...boxes].sort((a, b) => b.top - a.top)
      for (let start = 0; start < height;) {
        if (articles.length === 6) throw new Error('image-budget-exceeded')
        const article = document.createElement('article')
        const top = document.createElement('header')
        const title = document.createElement('h1')
        title.textContent = header.characterName + '｜シート'
        const caption = document.createElement('div')
        caption.className = 'caption'
        caption.textContent = header.caption + '6 / 6'
        top.append(title, caption)
        article.append(top)
        document.body.append(article)
        const room = 1600 - article.offsetHeight - 24
        let end = Math.min(height, start + room)
        for (const box of pageBreakBoxes) {
          if (box.top < end && box.top + box.height > end) end = Math.floor(box.top)
        }
        if (end <= start) throw new Error('image-budget-exceeded')
        const surface = document.createElement('div')
        Object.assign(surface.style, { position: 'relative', width: '1136px', height: (end-start) + 'px' })
        const canvas = document.createElement('canvas')
        canvas.width = 1136
        canvas.height = end - start
        canvas.dataset.sourcePage = String(source)
        surface.append(canvas)
        article.append(surface)
        await page.render(pdfCanvasOptions(canvas, viewport, [1,0,0,1,0,-start])).promise
        for (const box of boxes.filter(box => box.top >= start && box.top < end)) {
          const { item } = box
          const node = document.createElement('div')
          node.className = 'pdf-value'
          node.textContent = item.text
          Object.assign(node.style, pdfOverlayStyle(item.rect, item.appearance, scale), {
            top: (box.top - start) + 'px', height: box.height + 'px'
          })
          surface.append(node)
          const result = fitPdfValue(node, item.appearance, scale, 14)
          if (result.shrunk) diagnostics.add('pdf-overlay-shrunk')
          if (result.overflow) diagnostics.add('pdf-overlay-overflow')
        }
        if (article.offsetHeight > 1600 || article.scrollWidth > 1200) throw new Error('image-budget-exceeded')
        articles.push(article)
        start = end
      }
      page.cleanup()
    }
    articles.forEach((article, index) => {
      article.querySelector('.caption').textContent = header.caption + (index + 1) + ' / ' + articles.length
    })
    await document.fonts.ready
    document.body.dataset.renderComplete = header.snapshotId
    return Array.from(diagnostics)
  } finally {
    await task.destroy()
  }
}
