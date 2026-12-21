import { describe, expect, it } from 'vitest'
import { detectDraftExtension } from '../src/renderer/src/utils/draft-format'

describe('临时稿类型识别', () => {
    it.each([
        ['\uFEFF  {"data": [1, 2]}', 'json'],
        ['[1, "二"]', 'json'],
        ['<!DOCTYPE html>\n<html></html>', 'html'],
        ['<config><port>80</port></config>', 'xml'],
        ['<template><div /></template>\n<script setup>const name = 1</script>', 'vue'],
        ['-- 查询\nSELECT name FROM users', 'sql'],
        ['# 初始化\ndef greet(name):\n    return name', 'py'],
        ['#!/usr/bin/env bash\necho 1', 'sh'],
        ['public class Main {}', 'java'],
        ['const answer: number = 42', 'ts'],
        ['const answer = 42', 'js'],
        ['name: corex\nenabled: true', 'yaml'],
        ['[section]\nport = 80', 'ini'],
        ['.main { color: red; }', 'css'],
        ['# 标题\n```js\nconst answer = 42\n```', 'md']
    ])('识别 %j 为 %s', (content, ext) => {
        expect(detectDraftExtension(content)).toBe(ext)
    })

    it.each(['', '   ', '一段普通文本', '{"data":', '[1,', '注意: 后面还有内容'])(
        '不猜测内容 %j 的类型',
        (content) => {
            expect(detectDraftExtension(content)).toBeUndefined()
        }
    )
})
