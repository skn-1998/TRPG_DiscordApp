import { evaluateTemplate, type EvaluationResult, type SheetField, type SheetTemplate } from '@trpg/sheet-engine'

/** computed の評価結果が無いことを field 単位で示す表示値。TFR は computed を読み取り専用で描くだけなので、値として渡す。 */
const COMPUTED_ERROR_TEXT = 'Error'

interface BuildFormValuesInput {
  /** evaluateTemplate の結果。評価が例外で終わったときは null を渡す。 */
  evaluated: EvaluationResult | null
  /** 'Error' 表示の対象にする field。呼び出し側がその画面で描く field だけを渡す。 */
  fields: readonly SheetField[]
  /** 画面が raw のまま所有している値。ここに載っているキーが最終値になる。 */
  values: Readonly<Record<string, unknown>>
}

/**
 * TemplateFormRenderer へ渡す表示値を、engine の評価値と画面が所有する raw 値から組み立てる。
 *
 * 3 段で重ねる。順序の不変条件は「3 が最後」だけで、1 と 2 は入れ替えても結果が変わらない
 * （2 のガードは 1 が同じ uid へ書く条件の否定なので、ある uid へ書くのは 1 か 2 の一方だけになる）:
 * 1. 評価値を全 uid に敷く（computed / roll のように画面が raw 値を持たない field は、ここだけが供給源）
 * 2. 評価値の無い computed を 'Error' にする（evaluateTemplate は式 1 本の失敗で全体が落ちるため、
 *    evaluated が null のとき fields 中の computed はすべてここを通る）
 * 3. 画面が所有する raw 値で上書きする
 *
 * 3 を最後に置くことが要。1 を後に回すと、利用者が入力したばかりの値や保存済みの raw 値が
 * engine の解釈（未入力 number の 0 化・parts の合算）へ置き換わって消える。
 *
 * values に載っていないキーの最終値は評価値になる。「値を持たない」ことを表示へ残したい field は、
 * 呼び出し側が values 側でその uid を明示的に undefined として渡す。
 */
export function buildFormValues({ evaluated, fields, values }: BuildFormValuesInput): Record<string, unknown> {
  const formValues: Record<string, unknown> = {}
  for (const [fieldUid, runtime] of Object.entries(evaluated?.values ?? {})) {
    formValues[fieldUid] = runtime.value
  }
  for (const field of fields) {
    if (field.type === 'computed' && evaluated?.values[field.uid] === undefined) {
      formValues[field.uid] = COMPUTED_ERROR_TEXT
    }
  }
  for (const [fieldUid, value] of Object.entries(values)) {
    formValues[fieldUid] = value
  }
  return formValues
}

/**
 * シートを描画する TFR に渡す値を、画面が持つ raw 値（編集画面では未保存の入力も含む）と
 * テンプレート評価から組み立てる。template は TFR に渡すのと同じひな形全体（toSheetTemplate の結果）
 * を渡す。まとまりだけのひな形では、まとまりを跨ぐ式の評価が壊れる（front AI.md「テンプレートの見せ方」）。
 *
 * evaluateTemplate は式 1 本の失敗で例外を投げる。シートを描く画面はテンプレートを直せる場所ではないので、
 * 画面ごと落とさず null にし、computed だけを 'Error' 表示へ退化させる（プレビューと同じ扱い）。
 */
export function buildSheetDisplayValues({
  template,
  values
}: {
  template: SheetTemplate
  values: Readonly<Record<string, unknown>>
}): Record<string, unknown> {
  let evaluated: EvaluationResult | null
  try {
    evaluated = evaluateTemplate(template, { values })
  } catch {
    evaluated = null
  }
  const fields = template.sections.flatMap((section) => section.fields)

  // 「値を持たない」は values のキー不在で表される。buildFormValues の 1 段目は評価値を全 uid に
  // 敷くので、不在キーを undefined として明示的に載せない限り、engine の評価値がその不在を埋めてしまう。
  // 埋まると、未入力の number 欄が 0（engine の未入力 number の評価値）と表示され、保存していない値を
  // 画面が主張する。
  //
  // 補填の対象を「呼び手の画面が raw 値を所有しない型か」で決めるのが要。画面が所有しないのは
  // computed と roll の 2 つだけで、それ以外（scalar / track / relation / tag / list）は
  // values のキーの在不在がそのまま「値の有無」を表す。
  //
  // Invariant: 評価値をここに残してよいのは computed と roll だけ。TFR は受け取った values を
  // engine へ差し戻して注釈と制約を評価するため（TFR の evaluateAnnotationRuntime と
  // evaluateConstraint）、それ以外の型に評価値を残すと engine 側の「own かつ非 nullish な raw entry が
  // 無ければ indeterminate」という契約（constraint-evaluator の isRawNumberDependencyMissing）が崩れる。
  // 具体的には未設定 track に評価値 0 が載り、その track を参照する上限 / block cap / pool total が
  // 未確定（—）から 0 の断定へ転ぶ。表示だけの理由で対象を絞ると、この壊れ方を素通しする。
  const editorOwned: Record<string, unknown> = { ...values }
  for (const field of fields) {
    if (field.type === 'computed' || field.type === 'roll') continue
    if (!(field.uid in editorOwned)) editorOwned[field.uid] = undefined
  }
  return buildFormValues({ evaluated, fields, values: editorOwned })
}
