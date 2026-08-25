# Agent Runtime 设计（基于 OpenAI Agent Loop）

**日期：** 2026-07-12  
**状态：** v1 设计（推荐方案）

---

# 1. 设计目标

Agent Runtime 采用 OpenAI 官方 Agent SDK 的运行思想，保持 Runtime 简洁、稳定、可扩展。

设计原则：

- AgentLoop 只负责控制流程，不负责具体业务逻辑
- Tool、Memory、LLM 完全解耦
- 所有工具统一接口
- 支持 Streaming
- 支持 OpenAI Compatible API
- 后续可无缝扩展 MCP、Planning、多 Agent

整个 Runtime 尽量保持简单，避免 LangGraph 那种复杂状态机。

---

# 2. 整体架构

```
                  User
                    │
                    ▼
              AgentLoop.run()
                    │
        ┌───────────┼────────────┐
        │           │            │
        ▼           ▼            ▼
 ContextManager   LLMClient   MemoryStore
        │           │
        │           ▼
        │     OpenAI Compatible API
        │
        ▼
  Assistant Response
        │
        ▼
 ToolExecutor
        │
        ▼
 ToolRegistry
        │
        ▼
 Calculator
 WebFetcher
 CurrentTime
 ...
```

整个 Runtime 分为六个模块：

| 模块 | 职责 |
|------|------|
| AgentLoop | 控制整个 Agent 生命周期 |
| ContextManager | 组装 Prompt、裁剪上下文 |
| LLMClient | 调用 OpenAI Compatible API |
| ToolExecutor | 执行工具、处理异常 |
| ToolRegistry | 注册、查找工具 |
| MemoryStore | 长期记忆 |

---

# 3. Agent Loop

采用 OpenAI Agent SDK 的经典循环：

```
User
 │
 ▼
LLM
 │
 ▼
是否调用 Tool？
 │
 ├── 是
 │      │
 │      ▼
 │   Execute Tool
 │      │
 │      ▼
 │ Tool Result
 │      │
 │      └───────────────┐
 │                      │
 └──────────────────────┘

没有 Tool

↓

Final Answer
```

整个生命周期就是：

```
Think

↓

Act

↓

Observe

↓

Think

↓

Act

↓

Observe

↓

...

↓

Finish
```

---

# 4. AgentLoop 流程

```python
state = AgentState(...)

while state.round < maxRounds:

    messages = ContextManager.build(state)

    response = LLMClient.chat(messages)

    if response.tool_calls:

        ToolExecutor.execute(...)

        continue

    return response.text

return PartialAnswer
```

整个 Loop 尽量保持简单，不承担其他职责。

---

# 5. AgentState

整个 Runtime 围绕 AgentState 工作，而不是直接操作 history。

```python
AgentState

messages

round

usage

finished

stopReason
```

例如：

```python
class AgentState:

    messages = []

    round = 0

    usage = {}

    finished = False

    stopReason = None
```

后续所有模块都共享 AgentState。

---

# 6. Message 生命周期

每轮消息顺序严格遵循 OpenAI Function Calling。

```
user

↓

assistant(tool_calls)

↓

tool

↓

assistant(tool_calls)

↓

tool

↓

assistant(final)
```

**注意：**

Assistant(tool_calls) 必须保留。

不能直接删除。

否则模型不知道上一轮自己调用了什么工具。

---

# 7. Tool Call

支持：

- 单工具调用
- 多工具调用（Parallel Tool Calls）

例如：

```
assistant

↓

calculator

weather

filesystem

↓

assistant
```

所有 Tool 在同一轮执行完成，再继续下一轮推理。

---

# 8. ToolExecutor

ToolExecutor 是 Runtime 与 ToolRegistry 的中间层。

```
AgentLoop

↓

ToolExecutor

↓

ToolRegistry

↓

Tool
```

职责：

- 参数校验
- Timeout
- Retry
- Abort
- Error Catch
- Result Normalize

AgentLoop 永远不直接执行 Tool。

---

# 9. ToolRegistry

所有 Tool 统一接口：

```typescript
interface Tool {

    name

    description

    parameters

    execute(args)
}
```

Registry 负责：

- register()
- unregister()
- execute()

支持：

- 内置工具
- 自定义工具
- 后续 MCP Tool

---

# 10. ContextManager

负责构建 Prompt。

最终 messages：

```
System

↓

Memory

↓

Tool Schema

↓

History

↓

Current User
```

裁剪策略：

- System 永不裁剪
- Tool Schema 永不裁剪
- Memory 永不裁剪
- 当前用户消息永不裁剪
- History 超出窗口时裁剪
- Tool Result 超长时截断

---

# 11. LLMClient

职责：

- Streaming
- Tool Call Parsing
- Usage
- OpenAI Compatible API

AgentLoop 不直接使用 fetch。

所有模型调用统一通过：

```
LLMClient.chat()
```

后续更换模型无需修改 AgentLoop。

---

# 12. Streaming Event

Runtime 不直接更新 UI。

Runtime 只产生事件。

```
thinking

↓

tool_call

↓

tool_result

↓

assistant_delta

↓

done
```

UI 监听事件即可。

例如：

```
onThinking()

onToolCall()

onToolResult()

onAssistantDelta()

onDone()
```

这样 Runtime 与 UI 完全解耦。

---

# 13. 错误处理

## Tool Timeout

返回：

```
Tool Timeout
```

作为 Tool Message。

继续下一轮。

---

## Tool Exception

返回：

```
Tool Error

message: ...
```

LLM 自行决定如何处理。

---

## Max Round

达到最大推理轮数：

```
StopReason = MAX_ROUNDS
```

返回当前已有结果。

---

## Tool Parse Error

跳过该 Tool。

继续下一轮。

---

# 14. 第一阶段（MVP）

实现：

- AgentLoop
- ContextManager
- LLMClient
- ToolRegistry
- ToolExecutor
- Streaming
- 单工具调用
- 多工具调用
- Timeout
- Retry
- Abort
- Usage 统计

目标：

实现一个稳定、可扩展的 Agent Runtime。

---

# 15. 第二阶段（规划）

随着 Runtime 成熟，可以逐步增加更高级能力，而无需修改 AgentLoop 主循环。

## 15.1 Planning

增加 Planner。

```
Task

↓

Plan

↓

Execute

↓

Answer
```

支持复杂任务拆解。

---

## 15.2 Reflection

增加 Reflection。

```
Answer

↓

Self Check

↓

Need Retry?

↓

继续推理
```

实现自我纠错。

---

## 15.3 Long-term Memory

Memory 不仅 Recall。

还支持：

```
Conversation

↓

Summarize

↓

Local keyword retrieval

↓

Remember
```

实现自动长期记忆。

---

## 15.4 Human Approval

增加人工确认节点。

例如：

```
Delete File

↓

Need Approval

↓

User Confirm

↓

Execute
```

---

## 15.5 Interrupt / Resume

支持：

```
Pause

↓

Save State

↓

Resume
```

Agent 可以跨页面继续执行。

---

## 15.6 MCP（Model Context Protocol）

ToolRegistry 增加 MCP Adapter。

```
MCP Server

↓

Adapter

↓

ToolRegistry

↓

AgentLoop
```

无需修改 AgentLoop。

---

## 15.7 Multi-Agent

未来支持：

```
Planner

↓

Research Agent

↓

Coding Agent

↓

Reviewer

↓

Answer
```

多个 Agent 协同完成复杂任务。

---

# 16. 设计原则

整个 Runtime 保持以下原则：

1. **AgentLoop 极简**：仅负责控制推理循环，不承担业务逻辑。
2. **职责单一**：LLM、Tool、Memory、Context 相互解耦。
3. **事件驱动**：Runtime 输出事件，UI 负责渲染。
4. **状态集中**：所有运行状态统一维护在 `AgentState` 中。
5. **协议优先**：遵循 OpenAI Function Calling 消息格式，保证兼容性。
6. **渐进扩展**：后续可平滑接入 Planning、Reflection、MCP、Multi-Agent 等能力，而无需重构核心 AgentLoop。
