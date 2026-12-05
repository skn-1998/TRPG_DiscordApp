/** @jest-environment jsdom */

import { MantineProvider } from '@mantine/core'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createPdfLayoutDraft, validatePublishTemplate, type PdfAsset } from '@trpg/sheet-engine'
import { useState } from 'react'
import { PdfLayoutEditor, PdfUploadButton } from './PdfLayoutEditor'
import type { PdfEditorDraft } from '../../characterSheet/pdf-layout-client'
import type { CharacterSheetTemplateEntity } from '../types/v3'

jest.mock('../../../lib/pdf-layout-actions', () => ({ loadTemplatePdfRevision: jest.fn() }))
jest.mock('next/dynamic', () => ({ __esModule: true, default: () => function Canvas({ children }: {children:(value:{pageIndex:number})=>React.ReactNode}) { return <div>{children({ pageIndex: 0 })}</div> } }))

const asset: PdfAsset = { assetId:'a',templateId:'t',ownerId:'o',byteSize:100,sha256:'a'.repeat(64),detectorVersion:'test',createdAt:'2026-11-30T00:00:00.000Z', pages:[{pageIndex:0,widthAtScale1:600,heightAtScale1:800,rotation:0,cropBox:[0,0,600,800],userUnit:1}],widgets:[{sourceWidgetId:'one',pageIndex:0,kind:'text',rect:{x:100000,y:100000,width:300000,height:50000}}] }
const template: CharacterSheetTemplateEntity = {templateId:'t',name:'test',version:'1',schemaVersion:3,tags:[],visibility:'private',authorDiscordUserId:'o',sections:[{id:'main',label:'基本',fields:[{id:'name',uid:'name',label:'名前',type:'scalar',valueType:'text'}]}],tables:[],settings:{rounding:'floor'},status:'draft',draftRevision:1,layouts:[],defaultLayoutId:null}

afterEach(cleanup)

function Harness({ changed = jest.fn(), valueTemplate = template }: {changed?:(entry:PdfEditorDraft)=>void; valueTemplate?:CharacterSheetTemplateEntity}) {
  const [entry,setEntry] = useState<PdfEditorDraft>({asset,draft:createPdfLayoutDraft(asset),dirty:false})
  return <MantineProvider><PdfLayoutEditor template={valueTemplate} layoutId="pdf" entry={entry} readOnly={false} onChange={(next) => {setEntry(next);changed(next)}} /></MantineProvider>
}

test('numeric rectangle edits stay inside page and deleting detected placement preserves retired number', async () => {
  const changed = jest.fn()
  render(<Harness changed={changed} />)
  fireEvent.click(screen.getByRole('button',{name:'PDFの枠 1'}))
  fireEvent.change(screen.getByLabelText('左位置 (%)'),{target:{value:'99'}})
  await act(async () => {})
  expect(changed.mock.calls.at(-1)?.[0].draft.placements[0].rect.x).toBe(700000)
  fireEvent.click(screen.getByRole('button',{name:'この枠を削除'}))
  expect(changed.mock.calls.at(-1)?.[0].draft).toMatchObject({placements:[],nextPlacementNumber:2,ignoredWidgetIds:['one']})
  fireEvent.click(screen.getByRole('button',{name:'入力欄を再検出'}))
  expect(changed.mock.calls.at(-1)?.[0].draft.placements).toHaveLength(0)
})

test('mapping captures field UID and current type rather than source PDF name', async () => {
  const changed=jest.fn()
  render(<Harness changed={changed} />)
  fireEvent.click(screen.getByRole('button',{name:'PDFの枠 1'}))
  fireEvent.click(screen.getByRole('combobox',{name:'表示する項目'}))
  fireEvent.click(await screen.findByRole('option',{name:'基本 / 名前'}))
  expect(changed.mock.calls.at(-1)?.[0].draft.placements[0].binding).toEqual({kind:'field',fieldUid:'name',expectedType:'scalar:text'})
})

test('publish-valid declared numeric parts can be selected without the freeform parts flag', async () => {
  const numeric:CharacterSheetTemplateEntity={...template,sections:[{id:'main',label:'基本',fields:[{id:'hp',uid:'hp',label:'HP',type:'scalar',valueType:'number',partsKeys:[{id:'bonus',label:'修正'}]}]}]}
  expect(validatePublishTemplate(numeric).issues).toEqual([])
  const changed=jest.fn()
  render(<Harness valueTemplate={numeric} changed={changed}/>)
  fireEvent.click(screen.getByRole('button',{name:'PDFの枠 1'}))
  fireEvent.click(screen.getByRole('combobox',{name:'表示する項目'}))
  fireEvent.click(await screen.findByRole('option',{name:'基本 / HP'}))
  fireEvent.click(screen.getByRole('combobox',{name:'数値の内訳'}))
  fireEvent.click(await screen.findByRole('option',{name:'修正'}))
  expect(changed.mock.calls.at(-1)?.[0].draft.placements[0].binding).toEqual({kind:'field',fieldUid:'hp',expectedType:'scalar:number',part:'bonus'})
})

test('upload completion uses the newest callback and preserves edits made during upload',async()=>{
  Object.defineProperty(globalThis.crypto,'randomUUID',{configurable:true,value:()=> '00000000-0000-4000-8000-000000000001'})
  const originalFetch=globalThis.fetch
  let finish!:(value:Response)=>void
  globalThis.fetch=jest.fn(()=>new Promise<Response>(resolve=>{finish=resolve}))
  const stale=jest.fn(),latest=jest.fn()
  try {
    const {container,rerender}=render(<MantineProvider><PdfUploadButton templateId="t" onUploaded={stale} disabled={false}/></MantineProvider>)
    fireEvent.change(container.querySelector('input[type="file"]')!,{target:{files:[new File(['%PDF'], 'sheet.pdf', {type:'application/pdf'})]}})
    rerender(<MantineProvider><PdfUploadButton templateId="t" onUploaded={latest} disabled={false}/></MantineProvider>)
    await act(async()=>{finish({ok:true,json:async()=>({error:null,asset})} as Response)})
    expect(stale).not.toHaveBeenCalled()
    expect(latest).toHaveBeenCalledTimes(1)
  } finally {globalThis.fetch=originalFetch}
})
