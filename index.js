/**
 * @local/dsh-session-tools — 会话与工作区。
 *
 * 两个会话/工作区小功能打包成一个插件，但**在初始化层隔离**：
 *
 *   lastused — 活跃工作区置顶，只依赖 `workspaceRegistry`；
 *   delete   — 会话菜单里的「删除会话」，依赖 AgentLoop 与会话存储。
 *
 * 为什么只有一行 Loader 行：客户端的浏览器模块按 Loader 行名解析所属包，
 * 子路径行（`pkg/lastused`）解析出的包名与主行冲突，浏览器模块就不会发布。
 * 因此入口只有包名本身，隔离改在这里做——删除那半初始化失败时只记录警告，
 * 置顶照常工作。
 */

import { installLastused } from './lastused.js'
import { installDeletion } from './delete.js'

/** 置顶是必备能力；其余服务由删除那一半软取。 */
export const inject = ['workspaceRegistry']

export function apply(ctx) {
  installLastused(ctx)
  try {
    installDeletion(ctx)
  } catch (error) {
    console.warn(`[dsh-session-tools] session deletion is unavailable: ${error?.message ?? error}`)
  }
}
