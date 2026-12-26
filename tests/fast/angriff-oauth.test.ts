// Anyone may register a program. Neither its address nor its name may deceive the person who is
// asked, and no answer, not even a refusal, may open something else on the computer.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { programOf } from '@crawlfoundry/contracts/agent/connections'
import { isAllowedRedirectUri, OAuthClientRegistrationRequest } from '@crawlfoundry/contracts/oauth'

await test('a program cannot return to a handler of the system or the browser', () => {
  for (const scheme of [
    ...['ms-settings', 'ms-anything', 'search', 'search-ms', 'shell', 'intent', 'view-source'],
    ...['filesystem', 'chrome', 'edge', 'ssh', 'smb', 'ldap'],
  ])
    assert.equal(isAllowedRedirectUri(scheme + '://callback'), false, scheme)
  for (const redirect of [
    'cursor://anysphere.cursor-retrieval/oauth/callback',
    'vscode://vscode.github-authentication/did-authenticate',
    'com.example.app:/oauth',
    'https://claude.ai/api/mcp/auth_callback',
    'http://127.0.0.1:4711/callback',
  ])
    assert.equal(isAllowedRedirectUri(redirect), true, redirect)
})

await test('an own scheme does not borrow the name of a website', () => {
  const { host, place } = programOf('Claude', 'x-other://claude.ai/api/mcp/auth_callback')
  assert.deepEqual({ host, place }, { host: 'x-other:', place: 'computer' })
})

await test('a name cannot turn the text around it', () => {
  const named = (client_name: string) =>
    OAuthClientRegistrationRequest.safeParse({
      ...{ client_name, redirect_uris: ['https://program.example/callback'] },
    }).success
  assert.equal(named('Claude \u202Eelpmaxe.live'), false)
  assert.equal(named('Claude\u2066'), false)
  // Nothing hides in a name, and nothing piles up over the warning above it.
  for (const name of [
    ...['Claude\u200B', 'Cla\u00ADude', '\u2060', '\u3164', 'Claude\u{E0041}', 'Claude\uE000'],
    ...['Claude\u2028geprüft', 'Claude\uD800', 'Claude' + '\u0336\u0305'.repeat(20)],
  ])
    assert.equal(named(name), false, JSON.stringify(name))
  for (const name of ['Mein Helfer 👩‍💻', 'Agent ❤️', 'Café Cre\u0300me', 'सहायक', 'مساعد', 'שָׁלוֹם'])
    assert.equal(named(name), true, name)
})
