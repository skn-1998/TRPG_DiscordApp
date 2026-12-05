jest.mock('server-only', () => ({}))

jest.mock('../../../lib/api-client.server', () => ({
  apiClient: {
    get: jest.fn(),
    post: jest.fn(),
    put: jest.fn(),
    patch: jest.fn()
  }
}))

import { apiClient } from '../../../lib/api-client.server'
import type { CharacterSheetTemplateEntity } from '../types/v3'
import {
  createSheetTemplate,
  forkSheetTemplate,
  getSheetTemplate,
  getSheetTemplateRevision,
  updateSheetTemplate,
  updateSheetTemplateLayouts
} from './sheetTemplateApi.server'

const mockedApiGet = jest.mocked(apiClient.get)
const mockedApiPost = jest.mocked(apiClient.post)
const mockedApiPut = jest.mocked(apiClient.put)
const mockedApiPatch = jest.mocked(apiClient.patch)

const template: CharacterSheetTemplateEntity = {
  templateId: 'template-1',
  name: 'テストテンプレート',
  version: '1.0.0',
  schemaVersion: 3,
  tags: [],
  visibility: 'private',
  authorDiscordUserId: 'user-1',
  layouts: [],
  defaultLayoutId: null,
  sections: [],
  tables: [],
  settings: { rounding: 'round' },
  status: 'draft',
  draftRevision: 1
}

afterEach(() => {
  mockedApiGet.mockReset()
  mockedApiPost.mockReset()
  mockedApiPut.mockReset()
  mockedApiPatch.mockReset()
})

describe('createSheetTemplate', () => {
  it('保存応答の layoutReport を entity から分けて返さない', async () => {
    mockedApiPost.mockResolvedValue({ data: { ...template, layoutReport: { warnings: [] } } } as never)

    // Test intent: 保存応答の layoutReport が entity に混ざり editor の署名を狂わせる退行を検出する。
    const result = await createSheetTemplate({ name: 'テストテンプレート' })

    expect(result).toEqual(template)
    expect(result).not.toHaveProperty('layoutReport')
    expect(mockedApiPost).toHaveBeenCalledWith('/sheet-templates', { name: 'テストテンプレート' })
  })
})

describe('updateSheetTemplate', () => {
  it('保存応答の layoutReport を entity から分けて返さない', async () => {
    mockedApiPut.mockResolvedValue({ data: { ...template, layoutReport: { warnings: [] } } } as never)

    // Test intent: 保存応答の layoutReport が entity に混ざり editor の署名を狂わせる退行を検出する。
    const result = await updateSheetTemplate('template-1', { draftRevision: 1 })

    expect(result).toEqual(template)
    expect(result).not.toHaveProperty('layoutReport')
    expect(mockedApiPut).toHaveBeenCalledWith('/sheet-templates/template-1', { draftRevision: 1 })
  })
})

describe('updateSheetTemplateLayouts', () => {
  it('見せ方だけの保存は layouts のパスへ PATCH を 1 回送り、要求の 3 キーをそのまま渡す', async () => {
    mockedApiPatch.mockResolvedValue({ data: template } as never)

    // Test intent: layout-contract-2026-09-27.md の契約 C-28 の、見せ方だけの保存が server の受けるパスと 3 キーの body をそのまま送ることを固定する。
    await updateSheetTemplateLayouts('template-1', {
      draftRevision: 1,
      layouts: [{ id: 'a', name: 'A', base: { pattern: '01' } }],
      defaultLayoutId: 'a'
    })

    expect(mockedApiPatch.mock.calls).toStrictEqual([['/sheet-templates/template-1/layouts', { draftRevision: 1, layouts: [{ id: 'a', name: 'A', base: { pattern: '01' } }], defaultLayoutId: 'a' }]])
    expect(mockedApiPut).not.toHaveBeenCalled()
  })

  it('見せ方だけの保存の応答から layoutReport を分けて返さない', async () => {
    mockedApiPatch.mockResolvedValue({
      data: {
        ...template,
        layoutReport: {
          warnings: [{ code: 'sheet-layout-ref-removed', path: 'layouts[0].sections.basic' }]
        }
      }
    } as never)

    // Test intent: 保存応答の layoutReport が entity に混ざり editor の署名を狂わせる退行を、警告が空でない応答で検出する。
    const result = await updateSheetTemplateLayouts('template-1', {
      draftRevision: 1,
      layouts: [],
      defaultLayoutId: null
    })

    expect(result).toEqual(template)
    expect(result).not.toHaveProperty('layoutReport')
  })

  it('見せ方だけの保存は既定の null を落とさずに PATCH の body へ渡す', async () => {
    mockedApiPatch.mockResolvedValue({ data: template } as never)

    // Test intent: layout-contract-2026-09-27.md の契約 C-04 の、見せ方が 0 件で既定が null の要求を、api の関数が null を省いたり undefined に変えたりせずに送ることを固定する（server は 3 キーのどれかが欠けると 400 にする。要求をそのまま渡す 1 本目の it は既定に値がある形しか見ない）。
    await updateSheetTemplateLayouts('template-1', {
      draftRevision: 1,
      layouts: [],
      defaultLayoutId: null
    })

    expect(mockedApiPatch.mock.calls).toStrictEqual([['/sheet-templates/template-1/layouts', { draftRevision: 1, layouts: [], defaultLayoutId: null }]])
  })
})

describe('getSheetTemplate', () => {
  it('封筒を unwrap せず response.data の entity を直接返す', async () => {
    mockedApiGet.mockResolvedValue({ data: template } as never)

    await expect(getSheetTemplate('template-1')).resolves.toBe(template)
    expect(mockedApiGet).toHaveBeenCalledWith('/sheet-templates/template-1')
  })
})

describe('getSheetTemplateRevision', () => {
  it('pin 用の revision パスを引き、封筒を unwrap せず entity を直接返す', async () => {
    mockedApiGet.mockResolvedValue({ data: template } as never)

    await expect(getSheetTemplateRevision('template-1', '1.2.0')).resolves.toBe(template)
    expect(mockedApiGet).toHaveBeenCalledWith('/sheet-templates/template-1/revisions/1.2.0')
  })

  // パス区切りの `/` だけを個別置換する実装（例: replaceAll('/', '%2F')）は `?` `#` `%` 空白を
  // 素通しさせ、クエリ/フラグメント混入や不正 escape を招く。予約文字を並べた入力で退行を赤にする。
  it('version はユーザー自由記述なので予約文字を漏れなく encode する', async () => {
    mockedApiGet.mockResolvedValue({ data: template } as never)

    await getSheetTemplateRevision('template-1', 'feature/1?x#y% z')

    expect(mockedApiGet).toHaveBeenCalledWith(
      '/sheet-templates/template-1/revisions/feature%2F1%3Fx%23y%25%20z'
    )
  })
})

describe('forkSheetTemplate', () => {
  it('PDF配置版の修復警告だけを数え、報告自体は編集用entityへ混ぜない', async () => {
    mockedApiPost.mockResolvedValue({ data: { ...template, layoutReport: { warnings: [
      { path: 'layouts[0].base.pdfRevisionId' },
      { path: 'layouts[1].sections.basic' },
      { path: 'layouts[2].base.pdfRevisionId' },
      { code: 'unrelated-without-path' }
    ] } } } as never)

    const result = await forkSheetTemplate('template-1')

    expect(result).toEqual({ ...template, pdfRepairCount: 2 })
    expect(result).not.toHaveProperty('layoutReport')
    expect(mockedApiPost).toHaveBeenCalledWith('/sheet-templates/template-1/fork', undefined)
  })

  it('body なしで fork パスへ POST し、封筒を unwrap せず layoutReport を分けた entity を返す', async () => {
    mockedApiPost.mockResolvedValue({ data: { ...template, layoutReport: { warnings: [] } } } as never)

    // Test intent: 保存応答の layoutReport が entity に混ざり editor の署名を狂わせる退行を検出する。
    const result = await forkSheetTemplate('template-1')

    expect(result).toEqual(template)
    expect(result).not.toHaveProperty('layoutReport')
    expect(mockedApiPost).toHaveBeenCalledWith('/sheet-templates/template-1/fork', undefined)
  })
})
