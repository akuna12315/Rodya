# Prompt Coding Agent：总体设计与实施路线

**状态：** Draft v1

**日期：** 2026-07-14
**范围：** 将现有 Prompt 应用演进为一个安全、可验证、可扩展的本地 Coding Agent；核心以跨平台 Node.js 服务运行，界面以本地浏览器访问。

---

## 1. 产品目标

用户选择一个本地工作区后，Agent 能够理解用户目标，规划并执行任务，读取和修改代码，运行命令与测试，根据实际反馈继续修复，并清晰展示计划、工具调用、文件变更和授权请求。

第一阶段产品边界：

- 单用户、单工作区、单 Agent；任务串行执行。
- Node.js Core 负责所有 Agent、文件、命令、权限和状态能力；Vue UI 通过本机浏览器访问本地服务。
- 支持用户显式配置多个资源根目录；每个根目录分别声明用途与读、写、执行、Git 权限。
- 支持 OpenAI-compatible 模型接口。
- 默认只读；写文件、执行命令和外部访问必须经过独立授权策略。
- 任务完成必须以可观察的验证结果为依据，而不是仅以模型文本回复为依据。
- Skill、记忆和 MCP 采用可插拔架构，但不要求在首个可用版本全部实现。

非目标（首个可用版本不做）：

- 多 Agent 协作与自动委派。
- 自动提交、推送、发布或部署。
- 绕过工作区隔离执行任意系统操作。
- 依赖完全自动化的长期记忆来代替项目内真实代码与配置。
- 通用闲聊、生图，以及按普通对话保存的自由系统提示词配置。

### 1.1 产品界面收敛

现有前端中的普通聊天、生图和每会话系统提示词属于原型期通用 AI 功能，不是 Coding Agent 的核心路径。首期 Local Web UI 应收敛为工作区、目标/计划、Agent 对话、工具轨迹、Diff、验证结果与授权请求。

这些遗留功能可在 UI 重构时移除；在正式替换前保留现有代码作为参考，不将其接入新的 Core API。系统级安全规则、Coding Agent 行为约束和激活 Skill 指令由 Core 管理，不由用户对单次对话自由覆盖。

### 1.2 部署形态：Node Core + Local Web UI

产品不再将 Electron 作为核心运行时或首期交付依赖。启动本地 Node.js Core 后，系统默认浏览器打开 Vue UI；UI 通过受认证的 loopback API 与 Core 通信。

```text
系统浏览器
    │  http://127.0.0.1:<port> + one-time session token
    ▼
Vue Local Web UI
    │  loopback HTTP / WebSocket
    ▼
Node.js Core
    ├─ Agent、Planner、Context、Memory、Skill、MCP
    ├─ Workspace Runtime、文件、终端、Git、权限
    └─ 本地状态与审计记录
```

理由：

- Agent 的核心能力与平台壳解耦，Windows、Ubuntu、麒麟等系统共享同一 Node.js 实现。
- 浏览器提供成熟、可访问的图形界面，降低普通用户和中老年用户的使用门槛。
- 在 Electron 二进制或 CPU 架构适配不确定的环境中，仍可交付同一套完整 UI 与核心功能。
- 未来若需要原生桌面体验，可以添加 Electron 或其他桌面壳 Adapter，而无需改动 Core。

Local Web UI 的安全要求：

- 服务默认只绑定 `127.0.0.1` / `::1`，不对局域网暴露。
- 每次启动生成随机会话 token；UI 首次打开时携带 token，后续 API/WebSocket 请求均校验会话。
- 校验 `Origin`，使用严格 CORS 与 CSP，避免任意网页调用本地 Agent API。
- 所有文件、命令与权限校验仍在 Node Core 中完成，不能信任浏览器端传入的权限声明。

---

## 2. 架构原则

1. **模型负责理解与推理，程序负责状态、权限和执行。** 模型不能自行授予权限或修改任务状态。
2. **原始记录与上下文分离。** 完整对话和工具轨迹用于审计；LLM 上下文由编译器按任务组装。
3. **任务优先于聊天历史。** 当前目标、约束、验收条件、计划和实际执行结果应始终优先进入上下文。
4. **工具调用是事务。** `assistant(tool_calls)` 与其全部 `tool` 结果不可被上下文裁剪拆开。
5. **最小权限与可追溯。** 每一项有副作用的动作都应有来源、参数、授权记录、结果和受影响文件。
6. **能力统一抽象。** 内置工具、Skill 和 MCP 都通过统一能力目录被发现、选择和审计。

---

## 3. 总体架构

```mermaid
flowchart TB
  UI["浏览器 UI：对话、计划、Diff、终端、授权"] --> API["Loopback API / WebSocket"]
  API --> OR["Node.js Core / Agent Orchestrator"]

  OR --> TS["Goal & Task Manager"]
  OR --> CC["Context Compiler"]
  OR --> CR["Capability Registry"]
  OR --> EV["Evaluator / Feedback"]
  OR --> MEM["Memory System"]

  TS --> CC
  MEM --> CC
  CR --> LOOP["Agent Loop / LLM Client"]
  CC --> LOOP
  LOOP --> EX["Tool Executor"]
  EX --> WS["Workspace Runtime"]
  EX --> MCP["MCP Adapter"]
  CR --> SK["Skill Registry"]
  WS --> EV
  EV --> TS
```

### 3.1 三类核心状态

```js
{
  taskState: {
    goal: { summary, constraints, acceptanceCriteria },
    plan: [{ id, title, status, dependencies, evidence }],
    activeTaskId: null
  },
  workspaceState: {
    rootPath: null,
    projectProfile: {},
    changedFiles: [],
    commandRuns: [],
    gitSnapshot: {}
  },
  conversationState: {
    history: [],
    toolTrace: [],
    summaries: { conversation: '', completedWork: '', workspace: '' }
  }
}
```

### 3.2 模块职责

| 模块 | 职责 | 不应承担 |
|---|---|---|
| Goal & Task Manager | 提取目标、约束、验收标准；维护任务树和状态 | 文件执行、token 裁剪 |
| Context Compiler | 根据当前任务和预算构建 LLM messages | 自行决定用户意图或权限 |
| Agent Loop | Think → Act → Observe 循环和事件发射 | 直接访问文件系统 |
| Capability Registry | 注册、发现、筛选工具/Skill/MCP 能力 | 执行具体副作用 |
| Tool Executor | 校验参数、超时、中止、结果规范化 | 业务规划 |
| Workspace Runtime | Node.js 中受限的文件、命令、Git 操作 | 由模型或浏览器端决定安全边界 |
| Evaluator | 汇总测试、构建、工具结果，形成任务证据 | 替代用户验收 |
| Memory System | 存储和检索可复用事实与偏好 | 存储未经验证的模型猜测 |

---

## 4. 上下文与模型策略

### 4.1 Context Compiler 不需要每轮调用另一个大模型

Context Compiler 是确定性代码：按固定优先级、能力白名单和 token 预算组装 prompt。需要模型的，是状态提炼工作：首次创建任务、计划变化、任务完成/受阻、或需要压缩较旧历史时。

建议的调用策略：

- **主模型：** 代码理解、规划、工具调用、最终回复。
- **可选小模型：** 意图分类、摘要、结构化状态更新。第一版可复用主模型。
- **纯代码：** 权限判断、schema 校验、token 预算、消息组装、工作区限制。

### 4.2 每轮上下文顺序

1. 系统规则、权限边界与当前工作区。
2. 目标、约束、验收标准、当前计划与活动任务。
3. 已完成工作、关键决策、失败和阻塞的结构化摘要。
4. 当前任务激活的 Skill 指令、工具 schema、必要 MCP resource。
5. 与当前任务直接相关的近期历史及完整工具事务。
6. 用户最新消息。

当超预算时，优先压缩旧对话和旧工具输出，保留其事实摘要；绝不拆分工具事务。

### 4.3 256k 上下文预算

首期以 **256k tokens** 作为单次模型调用的最大上下文预算，并为输出和工具调用预留明确空间。较大的窗口降低了频繁截断的概率，但不改变“上下文必须面向当前任务编译”的原则：无关历史、重复工具输出和过期信息仍会降低模型注意力、增加延迟与成本。

推荐默认分配（可按模型能力调整）：

| 区域 | 建议上限 | 说明 |
|---|---:|---|
| 系统安全规则、工作区与当前任务 | 16k | 始终保留 |
| Skill/MCP 指令与 schema | 24k | 仅加载当前任务相关能力 |
| 任务相关历史与工具事务 | 120k | 优先保留完整事务 |
| 工作区画像与记忆检索 | 16k | 仅保留高置信、相关事实 |
| 模型输出与下一轮工具调用预留 | 80k | 不作为输入上下文消耗 |

接近输入预算时，先将旧历史和工具输出总结为结构化任务事实；仍不够时再按任务相关度检索，而不是按时间顺序机械截断。

---

## 5. 本地记忆

Beta 版本使用纯 Node.js 的确定性记忆，不依赖额外模型或 Python 服务。会话摘要、项目配置扫描、作用域过滤和关键词检索足以支撑当前 Coding Agent。

记忆分层：

| 类型 | 例子 | 检索方式 | 首期必要性 |
|---|---|---|---|
| 会话状态 | 当前目标、计划、已完成工作 | 直接注入 | 必须 |
| 工作区画像 | 技术栈、构建命令、目录约定 | 文件扫描 + 缓存 | 必须 |
| 用户偏好 | 中文回复、测试偏好、授权习惯 | 键值存储 | 建议 |
| 长期项目记忆 | 历史决定、项目经验、常见错误 | 作用域 + 关键词 + 时间排序 | 建议 |

每条记忆保存 `kind`、`rootId`、`goalId`、`taskId`、`updatedAt`、`pinned` 与正文。只检索与当前工作区和任务范围匹配的高质量记忆，并允许后续增加查看、删除、固定或更正入口。

---

## 6. Skill、MCP 与工具

### 6.1 统一能力模型

```js
{
  id: 'filesystem.read',
  kind: 'tool', // tool | skill | resource | prompt
  source: 'builtin', // builtin | skill | mcp
  name: 'read_file',
  description: '...',
  risk: 'read', // read | write | execute | external
  schema: {},
  enabledForTask: true,
  execute: async (args) => {}
}
```

### 6.2 区别与接入方式

| 类型 | 本质 | 接入方式 |
|---|---|---|
| Tool | 单个原子动作 | schema + executor |
| Skill | 任务方法、约束、依赖能力与输出规范 | Skill Registry 按任务激活并向上下文注入精简指令 |
| MCP | 外部 tools/resources/prompts 协议 | MCP Adapter 转换为统一能力模型 |

所有能力可被发现，但只有与当前任务相关、且权限满足的能力才进入该轮模型上下文。

---

## 7. 执行安全与反馈闭环

### 7.1 授权策略

#### 多根资源边界

资源边界只能由用户创建、删除或扩展；模型只能在已授权边界内请求操作。默认创建一个项目根目录，也可以显式添加数据、文档或共享代码等附加根目录。

添加新目录时，产品应让用户明确选择目录关系：

1. **新建独立项目：** 新目录成为单独的项目，目标、任务、历史、Memory、Skill 作用域和运行状态均与其他项目隔离。
2. **附加到当前项目：** 新目录成为当前项目的额外资源根，只允许该项目的上下文和工具访问。
3. **作为所有项目共享资源：** 新目录成为应用级资源根，允许所有项目读取，默认不允许写入。

不允许仅根据路径相邻、目录内容或模型判断自动合并项目。目录的归属和共享范围必须由用户决定，并持久化为类似 `scope: project | global`、`projectId` 的显式关系。当前实现已经支持独立项目和应用级共享资源；“附加到当前项目”属于下一步工作。

```js
[
  {
    id: 'project',
    path: 'D:\\workspace\\my-app',
    label: '项目代码',
    permissions: ['read', 'write', 'execute', 'git']
  },
  {
    id: 'test-data',
    path: 'D:\\data\\fixtures',
    label: '测试数据',
    permissions: ['read']
  }
]
```

所有工具调用都必须带 `rootId` 和相对于该根目录的 `path`。Node.js Core 先解析与规范化路径，再校验其仍位于对应根目录内；模型不得猜测或自行扩大根目录。命令默认以项目根目录作为 `cwd`，只能访问用户明确附加给该命令的其他资源根目录。

| 风险 | 示例 | 默认策略 |
|---|---|---|
| read | 列目录、读文件、搜索、Git status | 允许（限定 workspace） |
| write | 在当前项目中创建或修改文本文件 | 允许并记录审计（限定 project root） |
| execute | npm test、构建、启动服务 | 请求确认 |
| external | 网络访问、MCP 外部动作 | 请求确认 |
| destructive | 删除目录、批量删除、commit、push、发布 | 明确确认 |

授权必须在 Node.js Core 或等价受信任边界执行，不能只由浏览器端或模型提示词保证。

### 7.2 命令沙箱

当前 Linux、银河麒麟 V10 和 Ubuntu 运行时提供第三种命令执行模式“沙箱模式”。它与审批模式、自动模式共用同一套 Tool Registry 和 ToolPolicyEngine：低风险命令可以自动进入沙箱，高风险命令必须先由用户批准，`critical` 风险仍直接拒绝。沙箱不是绕过审批的快捷方式，而是在策略允许执行之后增加操作系统级隔离。

Linux 命令沙箱使用 Bubblewrap（`bwrap`）创建独立命名空间，执行时遵循以下边界：

- 当前项目根目录以可读写方式挂载，项目内的修改可以持久化；
- 必要的系统目录和运行时目录只读挂载；
- 使用独立的临时 `HOME` 和 `tmpfs /tmp`，不映射宿主用户主目录；
- 默认隔离网络命名空间，命令不能直接访问外部网络；
- 项目外的临时写入只存在于沙箱命名空间，不持久化到宿主机；
- Bubblewrap 不可用或初始化失败时采用 fail-closed，不静默退化为宿主 Shell。

沙箱当前只覆盖通过命令工具启动的 Linux Shell 进程。文件工具仍由工作区路径策略控制；Git 专用工具、Hook 和 DOCX 导出分别使用自身的受控执行路径。Windows 当前会明确显示沙箱不可用，后续可评估受限令牌、Job Object 或专用容器后端。

### 7.3 完成定义

任务不是“模型回答了”就完成。每个任务应有证据：

- 变更过的文件与 Diff；
- 工具执行结果、退出码、stdout/stderr 摘要；
- lint、测试、构建或运行验证结果；
- 未满足的验收标准或用户阻塞项。

Evaluator 将这些证据回写到任务状态，Planner 再决定完成、重试、换方案或询问用户。

---

## 8. 分阶段路线

### Phase 0：基础设施对齐（进行中）

**目标：** 完成 Node.js Core 与本地浏览器 UI 之间安全、可测试的 loopback 服务桥接。

- 由 Node.js Core 提供受限 API、路径校验、命令流式输出与取消。
- 浏览器 UI 仅使用版本化 loopback API / WebSocket 调用 Core。
- 明确多根资源目录的生命周期、用途和权限。

**验收：** 应用能够选择项目根目录并按需附加只读资源目录，在不越界的前提下读取目录和文件；所有错误能返回结构化结果。

> 注意：现有 Electron 包装代码不再是首期架构的一部分，保留为未来可选 Desktop Adapter 的参考，不在本路线中继续扩展。

### Phase 1：只读 Coding Agent（首个可用里程碑）

**目标：** Agent 可以理解项目并回答“代码在哪里、如何工作、该改哪里”。

- `workspaceState` 与工作区选择 UI。
- 工具：`list_files`、`read_file`、`search_text`、`get_project_profile`。
- 工具结果进入 `toolTrace`，界面可展开查看。
- 基础目标/任务状态：目标、当前任务、约束与验收标准。
- Context Compiler v1：计划优先、任务相关历史、完整工具事务。

**验收：** 对一个真实项目，Agent 能先读取相关代码再给出带文件依据的实现建议，且不会读出 workspace。

### Phase 2：安全修改与可审阅 Diff

**目标：** Agent 能提出并实施最小代码修改，用户始终可审阅。

- 工具：`apply_patch`、`create_file`、`git_status`、`git_diff`。
- 写入前生成修改预览；经用户授权后执行。
- 记录变更清单和每个任务对应证据。
- UI：Diff 预览、允许/拒绝、任务状态与文件影响。

**验收：** 用户可要求修复一个局部 bug，看到精确 Diff，批准后得到可追溯的文件修改。

### Phase 3：终端、验证与反馈闭环

**目标：** Agent 能运行验证、读取失败信息并迭代。

- 工具：`run_command`、`abort_command`、`git_diff` 增强。
- 命令实时 stdout/stderr、退出码、超时与中止。
- Evaluator：将构建/测试结果关联到当前任务。
- Planner 状态机：`pending`、`in_progress`、`needs_approval`、`blocked`、`completed`、`failed`。

**验收：** Agent 修改代码后能在授权下运行项目既有测试；失败时能基于输出修复或明确报告阻塞。

### Phase 4：规划、摘要与项目记忆

**目标：** 多轮任务不丢目标，长对话不因截断退化。

- 结构化 Planner 输出与 JSON 校验。
- 任务状态更新、历史摘要、工具轨迹压缩。
- 工作区画像（技术栈、命令、约定）缓存与刷新。
- 用户偏好与项目内确定性记忆。
- 本地关键词检索：长期项目事实、用户偏好和历史任务结论。

**验收：** 在长会话中，Agent 能维持目标、说明已完成/待完成项，且不会重新执行已验证步骤。

### Phase 5：Skill 与 MCP 扩展

**目标：** 以不改核心 Loop 的方式扩展专业工作流与外部能力。

- Skill manifest、Skill Registry、任务匹配与按需上下文注入。
- MCP Server 配置、连接管理、能力发现与统一适配。
- MCP 工具/资源/prompt 的权限映射、超时、健康检查和审计。
- 首批 Skill：代码审查、前端调试、测试失败修复、Git 工作流。

**验收：** 新增一个 Skill 或 MCP server 时，不需要修改 AgentLoop；仅相关能力在合适任务中出现。

### Phase 6：可靠性与产品化

**目标：** 可长期使用、可诊断、可恢复。

- 运行日志、可导出 trace、错误分类。
- Agent 运行中断与恢复。
- 任务与工作区状态持久化、迁移与数据清理。
- 性能指标：上下文大小、模型调用耗时、工具成功率、验证成功率。
- 安全审计、权限策略配置与回归测试。

---

## 9. 推荐实施顺序与近期决策

推荐严格按以下顺序实施：**Phase 0 → Phase 1 → Phase 2 → Phase 3 → Phase 4 → Phase 5**。先构建安全的工具闭环，再增强智能与扩展性。

近期需要确定的产品决策：

1. 写文件与终端命令采用“每次确认”还是“任务内记住授权”。
2. Phase 1 的工作区选择入口和工作区信息展示位置。
3. 计划是默认始终展示，还是只在 Agent 模式下展示。
4. 初始模型提供商与是否预留本地模型接口。
5. 长期记忆的查看、更正、固定和删除入口放在哪个界面。

---

## 10. 当前代码映射

路线中的核心职责目前映射到以下实现：

| 当前模块 | 职责 |
|---|---|
| `core/read-only-agent.cjs` | Agent Loop、流式模型调用和工具闭环 |
| `core/context-compiler.cjs` | 目标、任务和消息意图编译 |
| `core/multi-role-orchestrator.cjs` | 单模型 Planner / Executor / Reviewer 编排 |
| `core/tool-registry.cjs` | 工具 Schema、执行和策略元数据的统一注册源 |
| `core/tool-policy-engine.cjs` | 静态、动态与 Hook 风险的确定性合并 |
| `core/memory-store.cjs` | 项目隔离的本地词法长期记忆 |
| `core/task-manager.cjs` | 目标、任务、计划和对话时间线持久化 |
| `src/App.vue` | 项目工作台、消息流、审批和设置界面 |

早期浏览器内 Agent、普通聊天、生图和 Electron 试验代码已在首个公开 Beta 基线中移除，避免形成两套不可辨识的运行内核。
