/** @jest-environment jsdom */

import { MantineProvider } from '@mantine/core'
import { act, cleanup, render, screen } from '@testing-library/react'
import { createPdfLayoutDraft, type PdfAsset, type SheetTemplate } from '@trpg/sheet-engine'
import { PdfSheetView } from './PdfSheetView'
import { loadTemplatePdfRevision } from '../../lib/pdf-layout-actions'

jest.mock('../../lib/pdf-layout-actions',()=>({loadTemplatePdfRevision:jest.fn()}))
jest.mock('next/dynamic',()=>({__esModule:true,default:()=>function Canvas({children}:{children:(surface:{pageIndex:number;scale:number})=>React.ReactNode}){return <div>{children({pageIndex:0,scale:1})}</div>}}))
const asset:PdfAsset={assetId:'a',templateId:'t',ownerId:'o',byteSize:100,sha256:'a'.repeat(64),detectorVersion:'test',createdAt:'2026-11-30T00:00:00.000Z',pages:[{pageIndex:0,widthAtScale1:600,heightAtScale1:800,rotation:0,cropBox:[0,0,600,800],userUnit:1}],widgets:[{sourceWidgetId:'one',pageIndex:0,kind:'text',rect:{x:0,y:0,width:100000,height:100000}}]}
const template:SheetTemplate={templateId:'t',name:'test',version:'1',schemaVersion:3,tags:[],visibility:'private',authorDiscordUserId:'o',sections:[{id:'s',label:'基本',fields:[{id:'n',uid:'n',label:'名前',type:'scalar',valueType:'text'}]}],tables:[],settings:{rounding:'floor'}}
const draft=createPdfLayoutDraft(asset)
draft.placements[0].binding={kind:'field',fieldUid:'n',expectedType:'scalar:text'}
afterEach(()=>{cleanup();jest.restoreAllMocks()})

test('unsupported conditional binding fails closed and explains why',()=>{
  const conditional={...template,sections:[{...template.sections[0],fields:[{...template.sections[0].fields[0],when:'true'}]}]}
  render(<MantineProvider><PdfSheetView template={conditional} values={{n:'秘密の試入力'}} draft={{asset,draft,dirty:true}} fallback={<div>カード</div>}/></MantineProvider>)
  expect(screen.getByRole('alert').textContent).toContain('条件付き表示は現在未対応')
  expect(screen.queryByText('秘密の試入力')).toBeNull()
})

test('text still too large at minimum size produces visible warning and keeps full accessible text',()=>{
  jest.spyOn(HTMLElement.prototype,'clientWidth','get').mockReturnValue(10)
  jest.spyOn(HTMLElement.prototype,'clientHeight','get').mockReturnValue(10)
  jest.spyOn(HTMLElement.prototype,'scrollWidth','get').mockReturnValue(200)
  jest.spyOn(HTMLElement.prototype,'scrollHeight','get').mockReturnValue(20)
  render(<MantineProvider><PdfSheetView template={template} values={{n:'とても長いキャラクター名'}} draft={{asset,draft,dirty:true}} fallback={<div>カード</div>}/></MantineProvider>)
  expect(screen.getByRole('alert').textContent).toContain('枠 1 は文字が収まりません')
  expect(screen.getByTitle('とても長いキャラクター名')).toBeTruthy()
})

test('a valid replacement draft recovers preview after a saved revision load failed',async()=>{
  jest.mocked(loadTemplatePdfRevision).mockResolvedValue({error:'取得失敗'})
  const {rerender}=render(<MantineProvider><PdfSheetView template={template} values={{n:'新しい値'}} revisionId="old" fallback={<div>カード</div>}/></MantineProvider>)
  await act(async()=>{})
  expect(screen.getByText('取得失敗')).toBeTruthy()
  rerender(<MantineProvider><PdfSheetView template={template} values={{n:'新しい値'}} revisionId="old" draft={{asset,draft,dirty:true}} fallback={<div>カード</div>}/></MantineProvider>)
  expect(screen.queryByText('取得失敗')).toBeNull()
  expect(screen.getByTitle('新しい値')).toBeTruthy()
})
