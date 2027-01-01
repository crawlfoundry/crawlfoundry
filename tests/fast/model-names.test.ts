import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shortNames } from '../../apps/web/src/model-names.ts'

const short = (name: string) => shortNames([name])[0]

await test('a model goes by its family and size', () => {
  for (const [name, expected] of [
    ['ChatGPT', 'ChatGPT'],
    ['Mein Modell im Büro', 'Mein Modell im Büro'],
    ['openai/gpt-6-luna', 'gpt-6-luna'],
    ['gpt-6-luna-2026-10-01', 'gpt-6-luna'],
    ['qwen3-next-80b-a3b-instruct-q4_k_m', 'qwen3-next-80b-a3b'],
    ['Qwen3-8B-Instruct.Q4_K_M.gguf', 'Qwen3-8B'],
    ['llama3.1:8b-instruct-fp16', 'llama3.1:8b'],
    ['google/gemma-3-27b-it:free', 'gemma-3-27b'],
    ['llama3:latest', 'llama3'],
    ['meta-llama/llama-4-maverick-17b-128e-instruct-preview', 'llama-4-maverick-17b…'],
  ] as const)
    assert.equal(short(name), expected)
})

await test('no name is empty or much longer than a column', () => {
  for (const name of [
    'instruct',
    '/',
    'a/',
    'q4_k_m',
    'x'.repeat(200),
    'Ein sehr langer eigener Name dafür',
  ])
    assert.match(short(name)!, /^\S.{0,21}$/u, name)
})

await test('names that would read the same keep what tells them apart', () => {
  const same = (names: string[], expected: string[]) => {
    assert.deepEqual(shortNames(names), expected)
    assert.equal(new Set(shortNames(names)).size, names.length)
  }
  same(
    ['llama-3-8b-instruct-q4_k_m', 'llama-3-8b-instruct-q8_0'],
    ['llama-3-8b q4_k_m', 'llama-3-8b q8_0'],
  )
  same(
    ['llama-3-8b', 'llama-3-8b-instruct', 'qwen3-8b'],
    ['llama-3-8b', 'llama-3-8b instruct', 'qwen3-8b'],
  )
  same(['meta-llama/llama-3-8b', 'unsloth/llama-3-8b'], ['llama-3-8b meta-llama', 'llama-3-8b unsloth'])
  same(
    ['llama-4-maverick-17b-128e-instruct', 'llama-4-maverick-17b-16e-instruct'],
    ['llama-4-maverick… 128e', 'llama-4-maverick… 16e'],
  )
  // The very same model twice has nothing to tell apart.
  assert.deepEqual(shortNames(['openai/gpt-6', 'openai/gpt-6']), ['gpt-6', 'gpt-6'])
})
