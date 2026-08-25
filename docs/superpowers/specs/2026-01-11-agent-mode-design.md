# Agent Mode 设计文档 v2

**日期：** 2026-01-12  
**状态：** 已归档；当前实现以 `core/` 和 `docs/current-project-status.md` 为准
**参考：** [AgentLoops.md](./AgentLoops.md) — Agent Runtime 核心架构

---

## 1. 概述

在现有 Chat / Image 模式基础上新增 **Agent Mode**。Agent 能调用工具、查询记忆，通过 Think → Act → Observe 循环自主完成复杂任务。

架构遵循 AgentLoops.md 设计原则：
- AgentLoop 极简，仅控制推理循环
- LLM、Tool、Memory、Context 完全解耦
- 事件驱动：Runtime 产出事件，UI 监听渲染
- 状态集中于 AgentState

---

## 2. 架构全景

```
                         User
                          │
                          ▼
┌─────────────────────────────────────────────────────┐
│                   AgentLoop.run()                    │
│                                                     │
│   while round < maxRounds:                          │
│     ┌─────────────────────────────────────────────┐ │
│     │ ContextManager.build(state)                  │ │
│     │   System + Memory + Tools + History + User   │ │
│     └──────────────┬──────────────────────────────┘ │
│                    │                                 │
│     ┌──────────────▼──────────────────────────────┐ │
│     │ LLMClient.chat(messages, tools, stream)      │ │
│     │   → thinking event                           │ │
│     │   → tool_call event(s)                       │ │
│     │   → content event                            │ │
│     └──────────────┬──────────────────────────────┘ │
│                    │                                 │
│         ┌──────────▼──────────┐                      │
│         │ tool_calls?  text?  │                      │
│         └─────┬───────────┬───┘                      │
│               │           │                          │
│     ┌─────────▼───────────┐                          │
│     │ ToolExecutor.execute │   ← timeout/retry/err   │
│     │   → tool_result event│                          │
│     └─────────┬───────────┘                          │
│               │                                      │
│     append assistant(tool_calls) + tool(result)      │
│     to state.messages → continue loop                │
│               │                                      │
│     ┌─────────▼───────────┐                          │
│     │ Final text reply    │                          │
│     │ → MemoryStore       │                          │
│     │ → done event        │                          │
│     └─────────────────────┘                          │
└─────────────────────────────────────────────────────┘
```

---

## 3. 模块职责

| 模块 | 职责 | 对外接口 |
|---|---|---|
| **AgentState** | 集中管理运行状态 | `{ messages, round, usage, finished, stopReason }` |
| **AgentLoop** | 控制 Think → Act → Observe 循环 | `run(prompt, history, callbacks)` |
| **LLMClient** | 调用 OpenAI 兼容 API，解析 stream + tool_calls | `chat(messages, tools)` → events |
| **ToolRegistry** | 注册/查找工具，生成 OpenAI schema | `register()`, `getSchemas()`, `find()` |
| **ToolExecutor** | 执行工具：校验、超时、重试、错误规范化 | `execute(toolCalls)` |
| **ContextManager** | 组装 Prompt，token 计数 + 裁剪 | `build(state, system, tools, memory)` |
| **MemoryStore** | 本地持久化、作用域过滤与关键词检索 | `recall(query)`, `remember(text)` |

---

## 4. AgentState

```javascript
class AgentState {
  messages = []        // 完整消息历史
  round = 0            // 当前轮数
  usage = {            // token 用量统计
    prompt_tokens: 0,
    completion_tokens: 0,
    total_tokens: 0
  }
  finished = false
  stopReason = null    // null | 'done' | 'max_rounds' | 'error'
}
```

所有模块共享同一个 state 实例，不设全局变量。

---

## 5. LLMClient

```
LLMClient.chat(messages, tools) → events

events:
  thinking(chunk)      — DeltaReasoning 实时流
  tool_call(toolCall)  — 单个完成的 tool_call
  content(chunk)       — DeltaContent 实时流
  usage(usage)         — token 用量
  done()               — 流结束
```

职责：
- 包装 fetch + SSE 解析
- 分离 `reasoning_content` / `tool_calls` / `content` 三种 delta
- tool_calls 是增量式的（多 chunk 拼成一个完整调用），需在 Client 层拼好再 emit
- 与 AgentLoop 解耦：换 API 或加 fallback 不碰 Loop

---

## 6. Tool System

### 6.1 Tool 接口

```typescript
interface Tool {
  name: string
  description: string
  parameters: JSONSchema
  execute(args: object): Promise<string>
}
```

### 6.2 ToolRegistry

```javascript
class ToolRegistry {
  register(tool)      // 注册工具
  getSchemas()        // 返回 OpenAI function calling 格式
  find(name)          // 按名称查找
}
```

### 6.3 ToolExecutor

```javascript
class ToolExecutor {
  async execute(toolCalls) {
    // 对每个 toolCall:
    //   1. 查 ToolRegistry
    //   2. 参数校验
    //   3. 设置 30s timeout
    //   4. 执行 tool.execute(args)
    //   5. 错误 → "Tool Error: ..."
    //   6. 超时 → "Tool Timeout"
    //   7. 规范化返回字符串
    // 返回: [{ tool_call_id, name, result }]
  }
}
```

AgentLoop 永远不直接执行工具。

### 6.4 内置工具

| 工具 | 做什么 | 实现 |
|---|---|---|
| `calculator` | 计算数学表达式 | `Function('"use strict"; return (' + expr + ')')()` |
| `web_fetcher` | 抓取网页文本 | `fetch(url)` → strip HTML → 前 5000 字 |
| `current_time` | 获取当前时间 | `new Date().toISOString()` |

### 6.5 自定义工具（Phase 2）

存 IndexedDB，用户在 UI 里配置 HTTP 端点 + 参数模板。ToolExecutor 在找不到内置工具时 fallback 到自定义工具。

---

## 7. ContextManager

```
build(state, systemPrompt, tools, memory):
  → 返回裁剪后的 messages 数组

结构:
  [system]           ← 永不裁剪
  [memory items]     ← 永不裁剪（最多 3 条）
  [tool schemas]     ← 通过 tools 参数传入，不在 messages 里
  [history]          ← 超窗口时从最早丢弃
  [current user]     ← 永不裁剪
```

裁剪规则：
- `chars/2` 粗略估算 token
- System + Memory + User + Tools 总 token 预留后，剩下的给 History
- History 从最早的消息开始丢弃
- 单个 tool result 若超过 2000 字符，截断 + `…[已截断]`

---

## 8. MemoryStore

当前版本由 Node.js Core 将任务结论、用户偏好和项目事实写入本地 JSON。检索先按项目作用域过滤，再使用关键词、中文词组、时间和固定状态排序，不调用额外模型。

```javascript
{ id, rootId, kind, text, goalId, taskId, pinned, createdAt, updatedAt }
```

---

## 9. 事件流（Streaming Events）

Runtime 不直接更新 UI。只产出事件：

```
thinking(chunk)
    ↓
tool_call({ id, name, arguments })   ← 可多个并行
    ↓
tool_result({ id, name, result })
    ↓
thinking(chunk)   ← 下一轮思考（如有）
    ↓
assistant_delta(chunk)   ← 最终回复流
    ↓
done()
```

UI 只需监听这些回调渲染 AgentBubble。

---

## 10. Message 生命周期

严格遵循 OpenAI Function Calling 格式：

```
user
  ↓
assistant(tool_calls=[...])   ← 必须保留，不可删除
  ↓
tool(tool_call_id=..., content=result)
  ↓
assistant(tool_calls=[...])   ← 第二轮工具
  ↓
tool(...)
  ↓
assistant(content=final)      ← 最终回复
```

**重要：** assistant(tool_calls) 消息必须在 history 中保留。多轮对话时必须包含完整的 tool call + tool result 对。

---

## 11. 文件结构

```
src/
├── agent/
│   ├── AgentLoop.js          # 主循环（事件驱动）
│   ├── AgentState.js         # 状态对象
│   ├── LLMClient.js          # API 调用 + SSE 解析
│   ├── ToolRegistry.js       # 工具注册
│   ├── ToolExecutor.js       # 工具执行（校验/超时/重试）
│   ├── ContextManager.js     # 上下文组装 + 裁剪
│   ├── MemoryStore.js        # 向量记忆
│   └── tools/
│       ├── index.js          # 汇总导出
│       ├── Calculator.js
│       ├── WebFetcher.js
│       └── CurrentTime.js
├── components/
│   ├── AgentBubble.vue       # Agent 消息气泡
│   └── ... existing
└── composables/
    └── useSettings.js
```

---

## 12. 错误处理

| 场景 | 处理 |
|---|---|
| Tool 执行超时 (30s) | 返回 `"Tool Timeout"` 作为 tool result，继续下一轮 |
| Tool 执行报错 | 返回 `"Tool Error: {message}"`，LLM 自行决策 |
| 达到 maxRounds (10) | `stopReason = 'max_rounds'`，返回已有内容 |
| Tool call JSON 解析失败 | 跳过，继续下一轮 |
| LLM API 报错 | 抛给 UI 显示错误 |

---

## 13. 实现计划

### Phase 1 — Runtime 核心
- [ ] `AgentState.js`
- [ ] `LLMClient.js`
- [ ] `ToolRegistry.js` + 3 个内置工具
- [ ] `ToolExecutor.js`
- [ ] `ContextManager.js`
- [ ] `MemoryStore.js`
- [ ] `AgentLoop.js`

### Phase 2 — UI
- [ ] `AgentBubble.vue`
- [ ] `ChatInput.vue` 加 Agent 模式切换
- [ ] `ChatArea.vue` Agent 模式分流

### Phase 3 — 设置面板
- [ ] `SettingsDialog.vue` 长期记忆开关
- [ ] `ToolsManager.vue` 内置工具启用/禁用 + 自定义工具 CRUD

### Phase 4 — 自定义工具
- [ ] 自定义 HTTP 工具执行器
- [ ] 工具 CRUD UI
