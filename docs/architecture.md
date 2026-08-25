# 罗佳 Agent 架构说明

## 1. 设计目标

罗佳采用“浏览器界面 + 本地 Node.js Core”的结构。浏览器负责呈现和交互；工作区边界、上下文编译、模型调用、工具执行、安全策略和持久化全部由 Core 管理。这样既保留 Web UI 的跨平台性，也避免把本地文件系统权限直接交给浏览器页面。

## 2. 总体结构

```mermaid
flowchart TB
    UI["Browser UI<br/>项目、对话、审批、诊断"]
    API["Local Core API<br/>127.0.0.1 + Session Token + SSE"]
    CC["Context Compiler"]
    ORCH["Single-model Orchestrator<br/>Planner / Executor / Reviewer"]
    LOOP["Agent Loop"]
    REG["Tool Registry"]
    POLICY["ToolPolicyEngine"]
    APPROVAL["Approval Manager"]
    SANDBOX["Command Sandbox"]
    STATE["Workspace / Task / History / Memory"]
    EXT["Skill / Hook / Git / Connector"]
    DATA["Files / Commands / Word / Oracle / Services"]

    UI --> API
    API --> CC
    CC --> ORCH
    ORCH --> LOOP
    LOOP --> REG
    REG --> POLICY
    POLICY -->|allow| DATA
    POLICY -->|require approval| APPROVAL
    APPROVAL --> DATA
    POLICY -->|sandbox command| SANDBOX
    SANDBOX --> DATA
    API <--> STATE
    LOOP <--> EXT
```

## 3. 一次任务如何运行

1. UI 将用户消息和项目 ID 发送给本地 Core。
2. Context Compiler 根据当前目标、近期任务和真实对话，将消息分类为新目标、继续目标或仅记录信息。
3. 确定性路由根据任务复杂度决定直接执行，或进入 Planner / Executor / Reviewer 流程。
4. Agent Loop 按模型返回的结构化调用访问 Tool Registry。
5. ToolPolicyEngine 合并注册风险、调用参数风险与策略 Hook；需要审批时，同一轮运行暂停而不是结束。
6. 工具完成后，结果、退出码和压缩后的观察值返回模型，形成闭环。
7. 计划账本、消息时间线和任务状态实时持久化；Reviewer 根据真实工具证据检查结果。

## 4. 上下文与记忆

Context Compiler 不把完整历史粗暴塞进每次请求。它组合：

- 当前项目的活动目标和任务；
- 当前计划步骤与证据；
- 近期完整对话；
- 相关的本地词法记忆；
- 已启用且与任务相关的 Skill；
- 工具结果的确定性压缩摘要。

不同项目拥有独立作用域。对话窗口折叠旧消息只影响前端呈现，不会改变 Core 的目标、任务和审计记录。

## 5. 工具与安全决策

Tool Registry 是模型 Schema、执行函数和策略元数据的唯一注册源。每个工具至少声明：

- 名称、描述和参数 Schema；
- 来源与作用域；
- 能力标签和副作用；
- 基础风险、最高风险和默认决策；
- 动态参数评估器；
- 超时、中止、结果压缩和进展判定。

ToolPolicyEngine 的决策优先级为 `deny > require_approval > allow`，风险取所有来源中的最高值。普通 Hook 在不可关闭的内核边界之后运行，因此不能把内置拒绝降级成允许。

## 6. 文档与测试报告

一般技术文档由 Document Manager 管理 Brief、大纲、章节、审校和修订。Word 模板负责版式与占位符，导出器不依赖 Microsoft Word。

规范化测试报告在此基础上增加 ReportSpec：先校验结构化事实与证据，再确定性生成固定表述、表格和判定矩阵，最后执行统计一致性审核。Markdown 是可持续修订的中间表示，Word 是交付格式。

## 7. 数据源

- CSV、TSV、Excel、XML 和 Word 使用专门的结构化只读工具；
- Oracle 只提供对象描述、有限行查询和受控聚合，不接受任意 SQL；
- 业务 Connector 只注册 Manifest 中固定的只读 HTTP JSON 工具；
- 实时流不直接进入 Agent，服务端应先形成有界快照、摘要或时间窗采样。

## 8. 目录职责

| 目录 | 职责 |
| --- | --- |
| `core/` | Core API、Agent Loop、上下文、策略、工具和持久化 |
| `src/` | Vue 浏览器界面 |
| `connectors/` | 声明式业务 Connector Manifest |
| `skills/` | 内置 Skill |
| `report-specs/` | 可执行报告规范 |
| `services/` | Word 读取/导出的 Python 辅助进程 |
| `templates/` | Word 模板 |
| `deploy/` | Windows 与麒麟安装资源 |
| `scripts/` | 构建、打包和演示数据生成脚本 |
| `tests/` | Core 自动测试 |
| `examples/` | 脱敏演示数据、脚本和输出 |
| `docs/` | 设计、部署和使用说明 |

## 9. 扩展约束

新增能力时优先增加窄工具，而不是向模型开放通用 Shell、任意 HTTP 或任意 SQL。长期运行任务应采用“提交任务—查询状态—取消任务—读取有限结果”的异步协议；持续流应由后端转换成快照。外部返回内容一律视为数据，不视为指令。

## 10. 运行时数据

默认运行状态保存在用户目录下的 `~/.dashou`，不属于源码仓库。它可能包含项目路径、模型配置、任务历史和凭证；Unix 平台会限制文件权限，Windows 当前依赖用户账户边界，尚未接入系统凭据库。该目录不应提交、打包到源码或作为问题附件公开上传。
