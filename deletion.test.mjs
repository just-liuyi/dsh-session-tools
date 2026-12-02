import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, access, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDeletion, removeLogFiles, encodeSegment } from './deletion.js';

test('deletes only the chosen session generations and retains neighboring files', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-session-delete-'));
  try {
    const dir = path.join(root, '--project--', 'target');
    const neighbor = path.join(root, '--project--', 'neighbor');
    await mkdir(dir, { recursive: true }); await mkdir(neighbor);
    for (const name of ['session.jsonl.zstd', 'session.v4.jsonl.zstd', 'writer.lock', 'keep.txt']) await writeFile(path.join(dir, name), name);
    await writeFile(path.join(neighbor, 'session.v4.jsonl.zstd'), 'neighbor');
    await removeLogFiles({ header: { id: 'target' }, location: { kind: 'jsonl', path: path.join(dir, 'session.v4.jsonl.zstd') } }, { config: { root } });
    for (const name of ['session.jsonl.zstd', 'session.v4.jsonl.zstd']) await assert.rejects(access(path.join(dir, name)));
    assert.equal(await readFile(path.join(dir, 'keep.txt'), 'utf8'), 'keep.txt');
    assert.equal(await readFile(path.join(neighbor, 'session.v4.jsonl.zstd'), 'utf8'), 'neighbor');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('rejects an unverified storage path before unlinking', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-session-delete-'));
  try {
    const file = path.join(root, 'keep.txt'); await writeFile(file, 'keep');
    await assert.rejects(removeLogFiles({ header: { id: 'wrong' }, location: { kind: 'jsonl', path: file } }, { config: { root } }));
    assert.equal(await readFile(file, 'utf8'), 'keep');
    assert.equal(encodeSegment('../target'), '..~002Ftarget');
  } finally { await rm(root, { recursive: true, force: true }); }
});

// The real plugin injects only `workspaceRegistry`; deletion receives soft-resolved services
// plus a ctx used solely for `emit`. These fakes mirror that shape.
const fakeCtx = { emit() {} };

test('an existing agent without its owned disposer is refused before archival', async () => {
  let archived = false;
  const live = { id: 'existing', session: { header: { id: 'existing' } } };
  const services = { agents: { get: () => live }, sessions: { get: () => undefined }, sessionPersistence: { stat: async () => ({ header: live.session.header }) }, sessionQuery: {}, workspaceRegistry: { archiveSession: async () => { archived = true; } } };
  await assert.rejects(createDeletion(fakeCtx, new Map(), services)('existing'), /Restart DeepSeek Harness/);
  assert.equal(archived, false);
});

test('missing sessions delete idempotently; subagent sessions are refused', async () => {
  const services = { agents: { get: () => undefined }, sessions: { get: () => undefined }, sessionPersistence: { stat: async id => id === 'child' ? { header: { id, origin: 'subagent' } } : undefined }, sessionQuery: {}, workspaceRegistry: {} };
  const remove = createDeletion(fakeCtx, new Map(), services);
  assert.equal((await remove('gone')).alreadyAbsent, true);
  await assert.rejects(remove('child'), /independent sessions/);
  await assert.rejects(remove(''), /Invalid session id/);
});

test('deletion never reads services off the injection-checked context', async () => {
  // A context whose service properties all throw, like Cordis does for non-injected names.
  const guarded = new Proxy({ emit() {} }, { get(target, key) { if (key in target) return target[key]; throw new Error(`cannot get property "${String(key)}" without inject`); } });
  const services = { agents: { get: () => undefined }, sessions: { get: () => undefined }, sessionPersistence: { stat: async () => undefined }, sessionQuery: {}, workspaceRegistry: {} };
  await assert.doesNotReject(createDeletion(guarded, new Map(), services)('absent-session'));
});
