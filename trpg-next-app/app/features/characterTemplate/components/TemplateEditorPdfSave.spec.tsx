/** @jest-environment jsdom */

import { MantineProvider } from '@mantine/core'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createPdfLayoutDraft, type PdfAsset } from '@trpg/sheet-engine'
import { prepareTemplatePdfRevision } from '../../../lib/pdf-layout-actions'
import { saveTemplateDraft } from '../actions'
import type { CharacterSheetTemplateEntity } from '../types/v3'
import type { PdfEditorDraft } from '../../characterSheet/pdf-layout-client'
import { TemplateEditorV3 } from './TemplateEditorV3'

jest.mock('../../../lib/pdf-layout-actions', () => ({loadTemplatePdfRevision:jest.fn(),prepareTemplatePdfRevision:jest.fn()}))
jest.mock('../actions',()=>({saveTemplateDraft:jest.fn(),saveTemplateLayouts:jest.fn()}))
jest.mock('../../characterSheet/TemplateFormRenderer.module.css',()=>({__esModule:true,default:{}}))
jest.mock('./TemplateLayoutsEditor',()=>({TemplateLayoutsEditor:({onPdfChange,pdfDrafts,onChange}:{onPdfChange:(id:string,entry:PdfEditorDraft)=>void;pdfDrafts:Record<string,PdfEditorDraft>;onChange:(next:Pick<CharacterSheetTemplateEntity,'layouts'|'defaultLayoutId'>)=>void})=><><button onClick={()=>{
  const previous=pdfDrafts.pdf ?? mockEntry
  onPdfChange('pdf',{...previous,dirty:true,draft:{...previous.draft,nextPlacementNumber:previous.draft.nextPlacementNumber+1}})
}}>PDFを編集する</button><button onClick={()=>onChange({layouts:[{id:'pdf',name:'カード',base:{pattern:'02'}}],defaultLayoutId:'pdf'})}>同じIDのカードに変更</button></>}))

const mockAsset:PdfAsset={assetId:'a',templateId:'t',ownerId:'o',byteSize:100,sha256:'a'.repeat(64),detectorVersion:'test',createdAt:'2026-11-30T00:00:00.000Z',pages:[{pageIndex:0,widthAtScale1:600,heightAtScale1:800,rotation:0,cropBox:[0,0,600,800],userUnit:1}],widgets:[]}
const mockEntry:PdfEditorDraft={asset:mockAsset,draft:createPdfLayoutDraft(mockAsset),dirty:false}
const template:CharacterSheetTemplateEntity={templateId:'t',name:'test',version:'1',schemaVersion:3,tags:[],visibility:'private',authorDiscordUserId:'o',sections:[{id:'main',label:'基本',fields:[{id:'name',uid:'name',label:'名前',type:'scalar',valueType:'text'}]}],tables:[],settings:{rounding:'floor'},status:'draft',draftRevision:1,layouts:[{id:'pdf',name:'PDF',base:{pattern:'pdf',pdfRevisionId:'old'}}],defaultLayoutId:'pdf'}
Object.defineProperty(globalThis.crypto,'randomUUID',{configurable:true,value:()=> '00000000-0000-4000-8000-000000000001'})

beforeEach(()=>{jest.useFakeTimers();jest.mocked(saveTemplateDraft).mockImplementation(async(_id,_intent,payload)=>({template:{...payload,draftRevision:payload.draftRevision+1}}))})
afterEach(()=>{cleanup();jest.useRealTimers();jest.resetAllMocks()})
function mount(){render(<MantineProvider><TemplateEditorV3 initialTemplate={template}/></MantineProvider>);fireEvent.click(screen.getByRole('tab',{name:'シートレイアウト編集'}))}

test('prepares a PDF candidate before the single CAS save and sends only its reference',async()=>{
  jest.mocked(prepareTemplatePdfRevision).mockResolvedValue({error:null,pdfRevisionId:'new'})
  mount();fireEvent.click(screen.getByRole('button',{name:'PDFを編集する'}))
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'保存'}))})
  expect(prepareTemplatePdfRevision).toHaveBeenCalledTimes(1)
  expect(saveTemplateDraft).toHaveBeenCalledTimes(1)
  expect(jest.mocked(saveTemplateDraft).mock.calls[0][2].layouts[0].base.pdfRevisionId).toBe('new')
  expect(jest.mocked(saveTemplateDraft).mock.calls[0][2]).not.toHaveProperty('pdfDrafts')
  await act(async()=>{jest.advanceTimersByTime(5000)})
  expect(prepareTemplatePdfRevision).toHaveBeenCalledTimes(1)
})

test('edits during candidate preparation survive and use the acknowledged base on next save',async()=>{
  let complete!:(result:{error:null;pdfRevisionId:string})=>void
  jest.mocked(prepareTemplatePdfRevision).mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve})).mockResolvedValue({error:null,pdfRevisionId:'second'})
  mount();fireEvent.click(screen.getByRole('button',{name:'PDFを編集する'}))
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'保存'}))})
  fireEvent.click(screen.getByRole('button',{name:'PDFを編集する'}))
  await act(async()=>{complete({error:null,pdfRevisionId:'first'})})
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'保存'}))})
  expect(jest.mocked(prepareTemplatePdfRevision).mock.calls.map((call)=>call[2])).toMatchObject([{nextPlacementNumber:2,basePdfRevisionId:null},{nextPlacementNumber:3,basePdfRevisionId:'first'}])
  expect(jest.mocked(saveTemplateDraft).mock.calls.map((call)=>call[2].draftRevision)).toEqual([1,2])
})

test('failed candidate preparation leaves the saved reference and never calls template save',async()=>{
  jest.mocked(prepareTemplatePdfRevision).mockResolvedValue({error:'容量の上限です',conflict:true})
  mount();fireEvent.click(screen.getByRole('button',{name:'PDFを編集する'}))
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'保存'}))})
  expect(saveTemplateDraft).not.toHaveBeenCalled()
  expect(screen.getByText('容量の上限です')).toBeTruthy()
})

test('reusing a deleted PDF layout ID for cards discards its dirty draft without repeated autosaves',async()=>{
  mount();fireEvent.click(screen.getByRole('button',{name:'PDFを編集する'}))
  fireEvent.click(screen.getByRole('button',{name:'同じIDのカードに変更'}))
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'保存'}))})
  await act(async()=>{jest.advanceTimersByTime(10000)})
  expect(prepareTemplatePdfRevision).not.toHaveBeenCalled()
  expect(saveTemplateDraft).toHaveBeenCalledTimes(1)
})
