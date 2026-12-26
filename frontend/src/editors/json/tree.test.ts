import { expect, it } from 'vitest'
import { findNodes, jsonPath, parseTree } from './tree'

function parse(input: string) {
  const tree = parseTree(input)
  if ('error' in tree) throw new Error(tree.error)
  return tree
}

it('保留重复键、属性顺序、转义、BOM、大整数与数字原文', () => {
  const source = '\uFEFF{\r\n "10":1e+20, "2":-0, "a":9007199254740993, "\\u0061": "a\\nb", "__proto__":null}'
  const { nodes, duplicates } = parse(source)
  expect(nodes.map(n => n.key)).toEqual(['$', '10', '2', 'a', 'a', '__proto__'])
  expect(nodes.map(n => n.value)).toEqual([undefined, '1e+20', '-0', '9007199254740993', 'a\nb', 'null'])
  expect(duplicates).toBe(1)
  expect(nodes.filter(n => n.duplicate).map(n => source.slice(n.labelFrom, n.to))).toEqual(['"a":9007199254740993', '"\\u0061": "a\\nb"'])
})

it('键名、值、完整匹配按节点计数，仅保留命中及祖先', () => {
  const { nodes } = parse('{"users":[{"name":"Ada","username":"NAME"},{"Name":"name"}],"other":{"enabled":false}}')
  const keys = findNodes(nodes, 'NAME', 'key', true)
  expect(keys.hits.map(jsonPath)).toEqual(['$.users[0].name', '$.users[1].Name'])
  expect(keys.rows.map(jsonPath)).toEqual(['$', '$.users', '$.users[0]', '$.users[0].name', '$.users[1]', '$.users[1].Name'])
  expect(findNodes(nodes, 'name', 'value', false).hits.map(jsonPath)).toEqual(['$.users[0].username', '$.users[1].Name'])
  expect(findNodes(nodes, 'name', 'both', false).hits).toHaveLength(3)
  expect(findNodes(nodes, 'false', 'value', true).hits.map(jsonPath)).toEqual(['$.other.enabled'])
  expect(findNodes(nodes, '0', 'key', true).hits).toHaveLength(0)
})

it('路径区分数组下标、含点的键和空键，支持根标量', () => {
  const { nodes } = parse('[{"a.b":{"":{"0":[]}}}]')
  expect(jsonPath(nodes.at(-1)!)).toBe('$[0]["a.b"][""]["0"]')
  expect(parse('false').nodes[0].value).toBe('false')
  expect(parse('{}').nodes[0].count).toBe(0)
})

it('错误定位及超限提示不返回部分树', () => {
  expect(parseTree('{\n"x":1,\n}')).toMatchObject({ offset: 9, error: expect.stringContaining('第 3 行') })
  expect(parseTree('['.repeat(129) + '0' + ']'.repeat(129))).toHaveProperty('error')
  expect(parseTree(' '.repeat(1_000_001))).toHaveProperty('error')
  expect(parseTree('[1,/* 注释 */2]')).toHaveProperty('error')
})
