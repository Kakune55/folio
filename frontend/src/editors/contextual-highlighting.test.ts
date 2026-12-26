import { ensureSyntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { commonmarkLanguage, markdown } from '@codemirror/lang-markdown'
import { expect, it, vi } from 'vitest'
import { createCodeLanguages } from './codemirror/code-languages'
import { contextualMarks } from './contextual-highlighting'

for (const [language, source, expected] of [
  ['ts', '@logged class Job { run(x: number) { const limit = 2; return x + limit } }', ['@:annotation', 'logged:annotation', 'run:function', 'x:parameter', 'limit:constant']],
  ['js', 'const greet = name => name; let x = 1; // const ignored = 2', ['greet:function', 'name:parameter']],
  ['py', '@cache(arg)\ndef greet(name, fallback=other):\n    return name', ['@:annotation', 'cache:annotation', 'name:parameter', 'fallback:parameter']],
  ['go', 'package main\nfunc add(x int) int { const n = 1; return x + n }', ['x:parameter', 'n:constant']],
  ['rs', 'const LIMIT: i32 = 2; fn demo(x: i32) -> i32 { x }', ['LIMIT:constant', 'x:parameter']],
  ['css', '.test { color: red; width: 1px; }', ['color:css-property', 'width:css-property']],
] as const) {
  it(`${language} 独立源码和 Markdown 围栏使用相同的上下文配色`, async () => {
    const resolver = createCodeLanguages(vi.fn())
    const support = await resolver(language)!.load()
    for (const fenced of [false, true]) {
      const doc = fenced ? `前文\n\n~~~${language}\n${source}\n~~~` : source
      const state = EditorState.create({ doc, extensions: fenced ? markdown({ base: commonmarkLanguage, codeLanguages: resolver }) : support })
      ensureSyntaxTree(state, doc.length, 500)
      const marks: string[] = []
      contextualMarks(state, [{ from: 0, to: doc.length }]).between(0, doc.length, (from, to, mark) => {
        marks.push(`${doc.slice(from, to)}:${mark.spec.class.slice('folio-token-'.length)}`)
      })
      expect(marks).toEqual(expected)
    }
  })
}
