import assert from 'node:assert/strict'
import { test } from 'node:test'
import { htmlCharset } from '../../apps/worker/src/gateway/html-charset.ts'

await test('reads the character set of a page from real meta elements in its head', () => {
  for (const [head, charset] of [
    ['<meta charset=iso-8859-1>', 'iso-8859-1'],
    ['<head></head><meta charset=" windows-1252 ">', 'windows-1252'],
    ['<meta http-equiv="Content-Type" content="text/html; charset=shift_jis">', 'shift_jis'],
    ['<meta http-equiv=content-type content="broken"><meta charset=utf-8>', 'utf-8'],
    ['<!-- <meta charset=koi8-r> --><title>x</title>', undefined],
    ['<script>"<meta charset=koi8-r>"</script>', undefined],
    ['<meta name="charset=koi8-r">', undefined],
    ['<template><meta charset=koi8-r></template>', undefined],
    ['<body><meta charset=koi8-r>', undefined],
    ['<svg><meta charset=koi8-r>', undefined],
  ] as const)
    assert.equal(htmlCharset(head), charset, head)
})

await test('a page start that multiplies elements names no character set', () => {
  const formatting = Array.from({ length: 300 }, (_, i) => `<b a${i}>`).join('')
  assert.equal(htmlCharset('<meta charset=koi8-r><p>' + formatting + '<p>x'.repeat(400)), undefined)
})
