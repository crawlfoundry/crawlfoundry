import assert from 'node:assert/strict'
import { test } from 'node:test'
import { device } from '../../packages/core/src/device.ts'

const chrome = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0'
await test('a session names the browser and system, never a guess', () => {
  const cases: [string | null, string | null, string | null][] = [
    [`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${chrome} Safari/537.36`, 'chrome', 'windows'],
    [`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${chrome} Safari/537.36 Edg/140.0`, 'edge', 'windows'],
    [`Mozilla/5.0 (X11; Linux x86_64) ${chrome} Safari/537.36 OPR/120.0`, 'opera', 'linux'],
    [
      `Mozilla/5.0 (Linux; Android 16; SM-S931B) ${chrome} SamsungBrowser/28.0 Mobile Safari/537.36`,
      'samsung',
      'android',
    ],
    ['Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) ' + chrome + ' Safari/537.36', 'chrome', 'chromeos'],
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:145.0) Gecko/20100101 Firefox/145.0',
      'firefox',
      'macos',
    ],
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15',
      'safari',
      'macos',
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0 Mobile/15E148 Safari/604.1',
      'chrome',
      'ios',
    ],
    ['curl/8.11.0', null, null],
    ['', null, null],
    [null, null, null],
  ]
  for (const [agent, browser, system] of cases) assert.deepEqual(device(agent), { browser, system })
})
