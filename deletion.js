import { readdir, lstat, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';

export function encodeSegment(raw) {
  if (!raw || typeof raw !== 'string') throw new Error('Invalid session id');
  if (raw === '.') return '~002E';
  if (raw === '..') return '~002E~002E';
  return raw.split('').map(c => c !== '~' && /^[A-Za-z0-9._-]$/.test(c) ? c : '~' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')).join('');
}

// Delete only committed session generation files. Keep the lock inode and any
// unrelated artifacts; never recursively delete a directory supplied by a caller.
export async function removeLogFiles(snapshot, persistence) {
  if (snapshot.location?.kind !== 'jsonl') throw new Error('This session storage backend does not support deletion');
  const filename = path.resolve(snapshot.location.path);
  const dir = path.dirname(filename);
  const root = persistence.config?.root;
  if (typeof root !== 'string' || path.basename(dir) !== encodeSegment(snapshot.header.id)) throw new Error('Session storage path could not be verified');
  const relative = path.relative(path.resolve(root), dir);
  if (relative.startsWith('..') || path.isAbsolute(relative) || relative.split(path.sep).length !== 2) throw new Error('Session storage path is outside its configured root');
  if ((await lstat(dir)).isSymbolicLink() || path.resolve(await realpath(dir)).toLowerCase() !== dir.toLowerCase()) throw new Error('Session storage directory is redirected');
  const entries = await readdir(dir, { withFileTypes: true });
  const logs = entries.filter(entry => /^(?:session|log)(?:\.v[1-9]\d*)?\.jsonl(?:\.zstd)?$/.test(entry.name));
  if (!logs.some(entry => path.join(dir, entry.name) === filename)) throw new Error('Unrecognized session log filename');
  if (logs.some(entry => !entry.isFile() || entry.isSymbolicLink())) throw new Error('Session log is not a regular file');
  // Remove historical generations before the authoritative current one, so a
  // completed delete can never make an older generation reappear on restart.
  logs.sort((a, b) => (a.name === path.basename(filename)) - (b.name === path.basename(filename)));
  for (const entry of logs) await unlink(path.join(dir, entry.name));
}

/**
 * @param ctx - 插件根 Context；只用于 `emit`，不读取任何服务属性
 *   （属性访问会触发 Cordis 的 inject 检查，而本插件的必需服务只有
 *   `workspaceRegistry`，其余服务是软取的）。
 * @param handles - AgentLoop 工厂捕获的会话释放句柄。
 * @param services - `ctx.get()` 软取到的服务对象。
 */
export function createDeletion(ctx, handles, services) {
  const { agents, sessions, sessionPersistence, workspaceRegistry, sessionQuery } = services;
  const pending = new Map();
  return function remove(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 1024) return Promise.reject(new Error('Invalid session id'));
    if (pending.has(sessionId)) return pending.get(sessionId);
    const operation = (async () => {
      const live = agents.get(sessionId);
      let snapshot = await sessionPersistence.stat(sessionId);
      if (!snapshot && !live) return { deleted: true, sessionId, alreadyAbsent: true };
      if ((snapshot?.header || live?.session.header)?.origin === 'subagent') throw new Error('Only independent sessions can be deleted');
      const handle = handles.get(sessionId);
      if (live && handle?.agent !== live) throw new Error('此会话在安装删除功能前已加载。请重启 DeepSeek Harness 一次后重试。 / Restart DeepSeek Harness once to delete this previously loaded session.');
      if (snapshot && snapshot.location && snapshot.location.kind !== 'jsonl') throw new Error('Unsupported session storage backend');
      // Refuse before changing state when an old-format descendant may need a
      // parent log for migration. Current-format forks contain their own prefix.
      const all = await sessionPersistence.list();
      const descendants = new Set([sessionId]);
      let changed;
      do { changed = false; for (const item of all) if (descendants.has(item.header.parentSession) && !descendants.has(item.header.id)) { descendants.add(item.header.id); changed = true; } } while (changed);
      if (all.some(item => item.header.id !== sessionId && descendants.has(item.header.id) && item.formatStatus === 'migration-required')) throw new Error('请先打开此会话的旧格式分支完成升级，再删除原会话。 / Open older-format forks to migrate them before deleting their source.');
      await workspaceRegistry.archiveSession(sessionId, { stopActivity: true });
      if (handle) { await handle.dispose(); handles.delete(sessionId); }
      if (agents.get(sessionId) || sessions.get(sessionId)) throw new Error('Session is still active; deletion was not performed');
      snapshot = await sessionPersistence.stat(sessionId);
      if (snapshot) {
        // The backend enforces cross-process single-writer exclusion. Holding
        // this lease while unlinking prevents another writer from racing deletion.
        let writer;
        try {
          writer = await sessionPersistence.open(sessionId, 'write');
        } catch (error) {
          // A corrupt log cannot be opened, resumed or written by anyone, so the
          // write lease is unnecessary; still refuse if it is live in this process.
          const corrupt = error?.name === 'SessionPersistenceCorruptionError' || /stored log is corrupt/.test(String(error?.message));
          if (!corrupt || agents.get(sessionId) || sessions.get(sessionId)) throw error;
        }
        try {
          snapshot = await sessionPersistence.stat(sessionId);
          if (!snapshot) throw new Error('Session disappeared while acquiring deletion ownership');
          await removeLogFiles(snapshot, sessionPersistence);
        } finally { await writer?.close(); }
      }
      for (const workspace of workspaceRegistry.list()) if (workspace.sessionIds.includes(sessionId)) await workspace.detachSession(sessionId);
      // Reconcile the durable full-text index before publishing removal.
      await sessionQuery.listSessions();
      ctx.emit('api-session/removed', sessionId);
      await workspaceRegistry.unarchiveSession(sessionId);
      return { deleted: true, sessionId };
    })();
    pending.set(sessionId, operation);
    void operation.finally(() => pending.delete(sessionId)).catch(() => {});
    return operation;
  };
}
