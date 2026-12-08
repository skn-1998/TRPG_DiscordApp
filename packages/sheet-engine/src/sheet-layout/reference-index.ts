import { collectTemplateFields, isSectionLevelEntry } from '../template-index';
import type { SheetTemplate } from '../types';

/**
 * レイアウトが参照できるひな形上の対象を、保存時検査と描画時の残骸処理へ同じ意味で渡す。
 *
 * Why: rows の範囲を別々に走査すると、同じ id のまとまりで保存時と描画時の判定がずれるため。
 * Invariant: rowTargetUidsBySection は section id 単位の和集合で、欄の列を含まない。
 * Boundary: uid が toString などのひな形も publish を通るため、Set／Map の自前の鍵で照合し、Object.prototype の関数を実在扱いしない。
 */
export function indexLayoutReferences(template: SheetTemplate) {
  const fields = collectTemplateFields(template);
  const sectionIds = new Set(template.sections.map((section) => section.id));
  const itemUids = new Set(fields.keys());
  const listUids = new Set<string>();
  const fixedItemUids = new Set<string>();
  const rowTargetUidsBySection = new Map(
    template.sections.map((section) => [section.id, new Set<string>()]),
  );

  for (const [uid, entry] of fields) {
    if (entry.field.type === 'list') listUids.add(uid);
    if (isSectionLevelEntry(entry)) {
      rowTargetUidsBySection.get(entry.sectionId)?.add(uid);
      if (entry.field.type !== 'list') fixedItemUids.add(uid);
    }
  }

  return { fields, sectionIds, itemUids, listUids, fixedItemUids, rowTargetUidsBySection };
}
