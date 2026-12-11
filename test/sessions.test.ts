import assert from 'node:assert/strict'
import type { Context } from '@deepseek-ai/cordis'
import { mkdtemp, mkdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { directory } from '../src/host/files.ts'
import { getRoots } from '../src/host/roots.ts'
import { listOpenCode, readOpenCode } from '../src/host/session-opencode.ts'
import { Sessions, shellArg } from '../src/host/sessions.ts'
import { piMessages, renderMarkdown } from '../src/host/transcript.ts'
import { memoryStore } from './support.ts'

test('Pi history reads the active branch and markdown fences tool output', () => {
  const tree = [
    { id: '1', type: 'message', message: { role: 'user', content: 'first' } },
    { id: '2', parentId: '1', type: 'message', message: { role: 'assistant', content: 'discarded branch' } },
    { id: '3', parentId: '1', type: 'message', message: { role: 'assistant', content: 'active branch' } },
  ]
  assert.deepEqual(piMessages(tree).map(x => x.text), ['first', 'active branch'])
  assert.match(renderMarkdown('Example', [{ role: 'tool', text: '~~~\nhi' }]), /~~~~\n~~~\nhi\n~~~~/)
  assert.equal(shellArg("C:\\Project A's", 'win32'), "'C:\\Project A''s'")
})

test('OpenCode V1 and V2 are read from native SQLite', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agent-market-opencode-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const path = join(root, 'opencode.db')
  const db = new DatabaseSync(path)
  db.exec(`
    CREATE TABLE session (id TEXT, title TEXT, directory TEXT, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
    CREATE TABLE part (id TEXT, message_id TEXT, time_created INTEGER, data TEXT);
    CREATE TABLE session_v2 (id TEXT, title TEXT, directory TEXT, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, data TEXT);
    CREATE TABLE session_part (message_id TEXT, ordinal INTEGER, type TEXT, data TEXT);
    INSERT INTO session VALUES ('ses_old', 'Old', '/example', 10, 20);
    INSERT INTO message VALUES ('msg_one', 'ses_old', 15, '{"role":"user"}');
    INSERT INTO part VALUES ('part_one', 'msg_one', 15, '{"type":"text","text":"old question"}');
    INSERT INTO session_v2 VALUES ('ses_new', 'New', '/example', 15, 30);
    INSERT INTO session_message VALUES ('msg_two', 'ses_new', 'assistant', 1, '{"role":"assistant"}');
    INSERT INTO session_part VALUES ('msg_two', 0, 'text', '{"text":"new answer"}');
  `)
  db.close()
  const found = await listOpenCode(root)
  assert.equal(found.length, 2)
  assert.equal((await readOpenCode('ses_old', found.find(x => x.id === 'ses_old')!.source))[0]?.text, 'old question')
  assert.equal((await readOpenCode('ses_new', found.find(x => x.id === 'ses_new')!.source))[0]?.text, 'new answer')
  assert.deepEqual(await listOpenCode(join(root, 'absent')), [])
})

test('optional full-text indexing reads external logs without writes and cleans up when disabled', async t => {
  const base = await mkdtemp(join(tmpdir(), 'agent-market-history-'))
  t.after(() => rm(base, { force: true, recursive: true }))
  const root = await directory(base)
  const roots = getRoots({}, root)
  const project = join(root, 'Example')
  await mkdir(project)
  const path = join(roots.codex, 'sessions', 'case.jsonl')
  await mkdir(dirname(path), { recursive: true })
  const lines = [
    { type: 'session_meta', payload: { id: 'local-test', cwd: project } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'A question' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '配置冲突检查' }] } },
  ].map(line => JSON.stringify(line)).join('\n')
  await writeFile(path, lines)
  const index = join(root, 'index.sqlite')
  const service = new Sessions({ get: () => undefined } as unknown as Context, roots, memoryStore(), index)
  t.after(() => service.close())
  const input = { agent: 'codex' as const, project, archive: 'all' as const, query: '冲突', offset: 0, refresh: false }
  assert.equal((await service.list(input)).items.length, 0)
  await service.setIndex(true)
  const found = (await service.list(input)).items
  assert.equal(found.length, 1)
  assert.match((await service.read(found[0]!.key)).markdown, /配置冲突检查/)
  assert.equal(await readFile(path, 'utf8'), lines)
  await service.setIndex(false)
  await assert.rejects(stat(index), { code: 'ENOENT' })
})

test('project grouping finds projects beyond the current session page', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'agent-market-groups-'))
  t.after(() => rm(tmp, { force: true, recursive: true }))
  const root = await directory(tmp)
  const roots = getRoots({}, root)
  const first = join(root, 'First')
  const second = join(root, 'Second')
  const folder = join(roots.codex, 'sessions')
  await mkdir(folder, { recursive: true })
  await Promise.all(Array.from({ length: 62 }, async (_, i) => {
    const path = join(folder, 'case-' + i + '.jsonl')
    const stamp = new Date(Date.UTC(2025, 0, 1, 0, i))
    await writeFile(path, JSON.stringify({
      timestamp: stamp.toISOString(),
      type: 'session_meta', payload: { id: 'session-' + i, cwd: i === 0 ? second : first },
    }) + '\n')
    await utimes(path, stamp, stamp)
  }))
  const service = new Sessions({ get: () => undefined } as unknown as Context, roots, memoryStore(), join(root, 'index.sqlite'))
  t.after(() => service.close())
  const filter = { agent: 'codex', project: null, archive: 'all', query: '', offset: 0, refresh: false, byProject: true } as const
  const page = await service.list(filter)
  assert.equal(page.items.length, 60)
  assert.equal(page.next, 60)
  assert.deepEqual(page.projects.map(item => item.count).sort((a, b) => a - b), [1, 61])
  const selected = await service.list({ ...filter, directory: second })
  assert.equal(selected.selectedProject, second)
  assert.deepEqual(selected.items.map(item => item.cwd), [second])
  assert.equal(selected.next, null)
})
