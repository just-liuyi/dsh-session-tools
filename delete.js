/**
 * 删除单个独立会话。
 *
 * 三条入口：会话菜单（客户端）、`POST /local-session-delete`（弹窗调用）、
 * 模型工具 `session_delete`。
 *
 * 依赖在这里软取：`index.js` 只声明了 `workspaceRegistry` 为必需服务，这样
 * 会话服务缺失时置顶仍然工作。删除需要的服务一次取齐、缺一个就整体跳过，
 * 不会留下半注册的状态。
 */

import { randomUUID } from 'node:crypto'
import { createDeletion } from './deletion.js'

const REQUIRED = ['agentLoop', 'agents', 'sessions', 'sessionPersistence', 'sessionQuery', 'workspaceRegistry', 'webServer', 'connection', 'tools']

export function installDeletion(ctx) {
  const services = {}
  const missing = []
  for (const name of REQUIRED) {
    const value = typeof ctx.get === 'function' ? ctx.get(name) : undefined
    if (value) services[name] = value
    else missing.push(name)
  }
  if (missing.length) throw new Error(`missing services: ${missing.join(', ')}`)

  const { agentLoop: loop, tools, webServer, connection } = services
  // This installed release does not publish a single-Agent disposal service.
  // Retain the actual factory capability, preserving its explicit ownerCtx.
  const original = loop.initializeAgent
  if (typeof original !== 'function') throw new Error('deletion requires the compatible DSH AgentLoop factory')

  const handles = new Map()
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

  const remove = createDeletion(ctx, handles, services)
  ctx.effect(() => ctx.provide('localSessionDeletion', { remove }), 'session-tools: shared operation')

  ctx.effect(() => webServer.register({
    kind: 'exact',
    path: '/local-session-delete',
    async handler(request, response) {
      const reply = (status, value) => {
        response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
        response.end(JSON.stringify(value))
      }
      const admission = connection.admit(request)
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

  tools.register({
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
      const writer = await services.sessionPersistence.create(header)
      await writer.flush()
      await writer.close()
      const before = await services.sessionPersistence.stat(id)
      const result = await remove(id)
      const after = await services.sessionPersistence.stat(id)
      const listed = (await services.sessionQuery.listSessions()).some((item) => item.header.id === id)
      if (!before?.location || after || listed) throw new Error('Session deletion verification failed')
      return { ...result, revision: 2, verified: true, persistedBefore: true, persistedAfter: false, listedAfter: false }
    },
  })
}
