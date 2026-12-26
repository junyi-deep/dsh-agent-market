import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { checkHookMap, definitionFile } from '../src/client/native-editor.ts'
import { matchingMessages, readExport } from '../src/client/session-reader.ts'
import type { Message } from '../src/shared/contracts.ts'

test('native definition previews accept a typed extension without appending it twice', () => {
  assert.equal(definitionFile('commands', ' team/review.md ', '.md'), 'commands/team/review.md')
  assert.equal(definitionFile('commands', '检查', '.md'), 'commands/检查.md')
  assert.equal(definitionFile('agents', 'reviewer.toml', '.toml'), 'agents/reviewer.toml')
  assert.equal(definitionFile('prompts', 'review.v2', '.md'), 'prompts/review.v2.md')
})

test('hook previews reject malformed JSON and surrounding settings without interpreting handler text', () => {
  assert.equal(checkHookMap('{"hooks": {"Stop": []}}'), 'events')
  assert.equal(checkHookMap('[{}]'), 'object')
  assert.equal(checkHookMap('null'), 'object')
  assert.equal(checkHookMap('{private text'), 'syntax')
  assert.equal(checkHookMap('{"Stop": [{"hooks": [{"type":"command","command":"not executable"}]}]}'), undefined)
  assert.equal(checkHookMap('{}'), undefined)
})

test('session reader combines message type with text or file label and preserves original order', () => {
  const messages: Message[] = [
    { role: 'user', text: 'Read the README' },
    { role: 'tool', text: 'README' },
    { role: 'change', label: 'README.md', text: 'added text' },
    { role: 'assistant', text: '已更新 README。' },
  ]
  assert.equal(matchingMessages(messages, 'all', '  '), messages)
  assert.deepEqual(matchingMessages(messages, 'dialogue', ' readme '), [messages[0], messages[3]])
  assert.deepEqual(matchingMessages(messages, 'changes', 'readme.md'), [messages[2]])
  assert.deepEqual(matchingMessages(messages, 'dialogue', '已更新'), [messages[3]])
  assert.deepEqual(matchingMessages(messages, 'all', 'missing'), [])
})

test('Markdown export follows host offsets, rejoins split characters and rejects incomplete data', async () => {
  const signal = new AbortController().signal
  const requested: number[] = []
  const body = await readExport(async offset => {
    requested.push(offset)
    return offset === 0 ? { body: 'Hi \ud83d', next: 4 } : { body: '\udc4b', next: null }
  }, signal)
  assert.deepEqual(requested, [0, 4])
  assert.equal(body, 'Hi 👋')
  await assert.rejects(readExport(async () => ({ body: '', next: 0 }), signal), /offset/)
  await assert.rejects(readExport(async () => ({ next: null }), signal), /Incomplete/)
})

test('leaving a reader abandons even the final Markdown chunk', async () => {
  const controller = new AbortController()
  await assert.rejects(readExport(async () => {
    controller.abort()
    return { body: 'previous session', next: null }
  }, controller.signal), { name: 'AbortError' })
})
