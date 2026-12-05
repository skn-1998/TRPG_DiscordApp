import { PartialType } from '@nestjs/mapped-types'
import { IsInt, IsOptional, Min } from 'class-validator'
import { CreateCharacterSheetTemplateDto } from './create-character-sheet-template.dto'

// Why: 受け付ける鍵と validator の正本は作成の DTO 1 つにし、更新は全鍵を省略可能にしたうえで版の比較に使う draftRevision だけを足す（whitelist は宣言の無い鍵を黙って捨てるので、二重の宣言は片方の書き漏れで鍵を落とす＝C-11）。
export class UpdateCharacterSheetTemplateDto extends PartialType(CreateCharacterSheetTemplateDto) {
  @IsOptional()
  @IsInt()
  @Min(0)
  readonly draftRevision?: number
}
