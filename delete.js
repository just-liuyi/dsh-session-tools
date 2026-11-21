/**
 * @local/dsh-session-tools/delete — 删除单个独立会话。
 *
 * 三条入口：会话菜单（客户端）、`POST /local-session-delete`（客户端弹窗调用）、
 * 以及模型工具 `session_delete`。
 *
 * 本行刻意保留与合并前完全相同的依赖集合：这些服务是删除流程的前提
 * （停止活动、释放运行实例、清理 JSONL 日志、同步查询索引、解绑工作区），
 * 缺少任何一个都不应继续。置顶功能在另一行，不受这里影响。
 */

import { randomUUID } from 'node:crypto'
import { createDeletion } from './deletion.js'

export const inject = ['agentLoop', 'agents', 'sessions', 'sessionPersistence', 'sessionQuery', 'workspaceRegistry', 'webServer', 'connection', 'tools']

export async function apply(ctx) {
  const handles = new Map()
  const loop = ctx.agentLoop
  // This installed release does not publish a single-Agent disposal service.
  // Retain the actual factory capability, preserving its explicit ownerCtx.
  const original = loop.initializeAgent
  if (typeof original !== 'function') throw new Error('Session deletion requires the compatible DSH AgentLoop factory')
  ctx.effect(() => {
    const wrapped = async function (...args) {
      const handle = await original.apply(this, args)
      handles.set(handle.agent.id, handle)
      return handle
    }
    loop.initializeAgent = wrapped
    return () => {
      if (loop.initializeAgent === wrapped) loop.initializeAgent = original
      handles.clear()
    }
  }, 'session-tools: retain factory disposal capabilities')
  ctx.on('agent/disposed', ({ agent }) => {
    if (handles.get(agent.id)?.agent === agent) handles.delete(agent.id)
  })
  const remove = createDeletion(ctx, handles)
  ctx.effect(() => ctx.provide('localSessionDeletion', { remove }), 'session-tools: shared operation')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/local-session-delete',
    async handler(request, response) {
      const reply = (status, value) => {
        response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
        response.end(JSON.stringify(value))
      }
      const admission = ctx.connection.admit(request)
      if ('rejection' in admission) return reply(admission.rejection, { message: 'Authentication required' })
      if (admission.peer.principal.kind !== 'owner') return reply(403, { message: 'Only the application owner can delete sessions' })
      if (request.method !== 'POST') return reply(405, { message: 'POST required' })
      if (!String(request.headers['content-type'] || '').toLowerCase().startsWith('application/json')) return reply(415, { message: 'JSON required' })
      try {
        let body = ''
        let bytes = 0
        for await (const chunk of request) {
          bytes += chunk.length
          if (bytes > 4096) return reply(413, { message: 'Request too large' })
          body += chunk.toString('utf8')
        }
        const value = JSON.parse(body)
        if (!value || typeof value.sessionId !== 'string' || Object.keys(value).some((key) => key !== 'sessionId')) return reply(400, { message: 'Invalid session deletion request' })
        reply(200, await remove(value.sessionId))
      } catch (error) {
        reply(409, { deleted: false, message: error instanceof Error ? error.message : String(error) })
      }
    },
  }), 'session-tools: authenticated endpoint')

  ctx.tools.register({
    name: 'session_delete',
    description: 'Delete one independent DSH session and its local conversation log while keeping workspace files. Only use for a session the user explicitly requested to delete. action verify creates and deletes a disposable session to verify storage behavior; it does not delete existing sessions.',
    parameters: { type: 'object', properties: { action: { type: 'string', enum: ['delete', 'verify'] }, sessionId: { type: 'string' } }, required: ['action'], additionalProperties: false },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args, exec) {
      if (args.action === 'delete') {
        if (args.sessionId === exec.agent?.id) throw new Error('An agent cannot delete the session executing this tool; use the session menu')
        return remove(args.sessionId)
      }
      if (args.action !== 'verify') throw new Error('Unknown action')
      const id = `session-delete-verification-${randomUUID()}`
      const header = { ...exec.agent.session.header, id, createdAt: Date.now(), isSeeded: false }
      delete header.parentSession
      delete header.origin
      delete header.delegationDepth
      const writer = await ctx.sessionPersistence.create(header)
      await writer.flush()
      await writer.close()
      const before = await ctx.sessionPersistence.stat(id)
      const result = await remove(id)
      const after = await ctx.sessionPersistence.stat(id)
      const listed = (await ctx.sessionQuery.listSessions()).some((item) => item.header.id === id)
      if (!before?.location || after || listed) throw new Error('Session deletion verification failed')
      return { ...result, revision: 2, verified: true, persistedBefore: true, persistedAfter: false, listedAfter: false }
    },
  })
}
