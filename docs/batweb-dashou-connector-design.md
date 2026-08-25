# BatWeb 电池测试平台接入罗佳 Agent 改造方案

## 1. 文档目的

本文说明如何在尽量不破坏 BatWeb 原有代码、数据库和前端使用方式的前提下，将电池测试平台以标准业务服务 Connector 的形式接入罗佳 Agent。

改造后的系统既保留 BatWeb 作为独立 Web 平台的完整能力，也允许罗佳通过少量语义明确、范围受控的工具查询实验数据、分析测试结果，并在后续生成技术分析文档。

本文参考《电化学模型与状态估计算法平台设计与实现》第五章描述的平台结构。该平台采用 Vue 前端、Django 后端、RESTful JSON 接口和 MySQL 数据库，主要覆盖实验数据管理、电化学降阶模型、特征生成、SOC/SOE 状态估计和容量损失评估。

## 2. 改造目标

本次改造遵循以下目标：

1. BatWeb 继续独立运行，原前端和业务流程不受影响。
2. 罗佳不能直接访问 BatWeb 数据库，也不能自由调用任意 HTTP 接口。
3. 首期只提供查询能力，不允许 Agent 修改参数、启动算法任务、删除数据或写数据库。
4. 每次工具调用必须在确定时间内结束，并返回有限数量的数据。
5. 服务地址、Token 等凭证由罗佳 Core 管理，不进入模型上下文。
6. BatWeb 返回的数据视为外部不可信数据，不能成为控制 Agent 的指令。
7. 接入方式可以复用于后续其他 Web 服务和老旧业务系统。

## 3. 非目标

首期不包含以下能力：

- 不让 Agent 直接执行 SQL。
- 不开放 BatWeb 的新增、修改、删除接口。
- 不允许 Agent 直接启动电化学模型、特征生成或 SOC/SOE 算法任务。
- 不向 Agent 提供 WebSocket、无限数据流或实时订阅。
- 不改造 BatWeb 原有 Vue 页面。
- 不把 BatWeb 代码合并进罗佳 Core。
- 不以 Connector 替代 BatWeb 自身的鉴权、权限控制和审计。

## 4. 总体架构

```mermaid
flowchart LR
  U["用户"] --> UI["罗佳浏览器界面"]
  UI --> CORE["罗佳 Node.js Core"]
  CORE --> LOOP["Agent Loop"]
  LOOP --> REG["统一 Tool Registry"]
  REG --> POLICY["ToolPolicyEngine"]
  POLICY --> CM["Service Connector Manager"]
  CM --> MANIFEST["BatWeb Connector Manifest"]
  CM --> CRED["本地连接与凭证配置"]
  CM --> API["BatWeb Django REST API"]
  API --> MYSQL["BatWeb MySQL 数据库"]
  API --> ALG["模型与算法模块"]
  API --> FILES["实验数据文件"]
```

罗佳与 BatWeb 之间增加 Connector Manager。它不是通用浏览器，也不是任意 HTTP 客户端，而是一个受 Manifest 限制的适配层。

Manifest 负责声明允许调用的固定接口、参数 Schema、风险等级和资源上限；本地连接配置负责保存服务地址和凭证；Connector Manager 负责鉴权、参数转换、超时、限流、响应体限制、日志脱敏和标准错误处理。

## 5. 改造原则

### 5.1 旧系统最小改动

BatWeb 继续作为数据和算法能力的最终提供者。罗佳不复制其业务逻辑，不读取其内部 Python 模块，也不绕过 Django 直接连接 MySQL。

首期对 BatWeb 只进行必要的安全加固，例如限制分页大小、优化统计查询和明确共享数据范围。大部分接入代码位于罗佳的 Connector 层。

### 5.2 窄工具设计

每个工具只代表一个明确业务动作。例如“查询实验文件列表”是合适的工具，“调用任意 BatWeb API”不是合适的工具。

窄工具有利于模型理解、参数校验、安全审核、日志分析和后续权限控制。

### 5.3 双层只读

只读不能只依赖工具名称，应同时满足：

- Connector Manifest 只允许 GET。
- 不注册写入、删除和任务启动接口。
- BatWeb 服务账号使用最低权限。
- BatWeb 后端继续执行认证和业务权限检查。
- Connector 不接受任意 SQL、任意路径或任意请求头。

## 6. 当前首批工具

| 工具名称 | BatWeb 接口 | 用途 | 数据边界 |
| --- | --- | --- | --- |
| `batweb_experiment_stats` | `/api/experiment/stats/` | 获取文件数、记录数、温度和工况分布 | 固定统计响应 |
| `batweb_filter_options` | `/api/experiment/filter-options/` | 获取已有温度和工况选项 | 固定枚举响应 |
| `batweb_list_experiment_files` | `/api/experiment/files/` | 查询实验文件元数据 | 每页最多 50 条 |
| `batweb_list_experiment_records` | `/api/experiment/data/` | 查询有限实验测量记录 | 每页最多 50 条 |

工具可以按照温度、实验工况和数据文件编号进行筛选。模型不能修改接口路径，也不能添加 Manifest 未声明的查询参数。

## 7. 暂不开放的接口

下列接口当前不注册给 Agent：

| 接口类型 | 暂不开放原因 |
| --- | --- |
| 参数配置新增或修改 | 会改变模型运行条件和共享业务状态 |
| 保存实验方案 | 属于写操作，需要独立授权和幂等设计 |
| 启动仿真或特征生成 | 计算耗时长，可能占用 GPU、CPU 和任务队列 |
| SOC/SOE 计算 | 属于异步算法任务，需要任务预算和取消机制 |
| 完整仿真时序下载 | 当前返回量可能过大，容易挤占 Agent 上下文 |
| 无分页仿真列表 | 记录增长后无法保证响应上限 |
| 实时数据订阅 | 调用不能自然结束，不符合 Agent 工具闭环 |

后续若需要开放，应先改造成“提交有限任务—返回任务 ID—查询状态—分页读取结果”的异步任务协议。

## 8. 调用流程

```mermaid
sequenceDiagram
  participant User as 用户
  participant Agent as Agent Loop
  participant Policy as ToolPolicyEngine
  participant Connector as Connector Manager
  participant BatWeb as BatWeb API

  User->>Agent: 查询 25℃ UDDS 实验数据
  Agent->>Policy: batweb_list_experiment_files
  Policy-->>Agent: 允许只读调用
  Agent->>Connector: 结构化参数
  Connector->>Connector: 校验 origin、参数、并发和响应预算
  Connector->>BatWeb: 固定 GET + AccessToken
  BatWeb->>BatWeb: 验证 Token、查询共享实验目录
  BatWeb-->>Connector: 有限 JSON 响应
  Connector->>Connector: 响应体限制、错误脱敏、不可信标记
  Connector-->>Agent: 标准工具结果
  Agent-->>User: 分析与说明
```

如果 Agent 在读取外部数据后准备写文件或执行命令，罗佳会把该操作升级为高风险人工复核。这样即使服务数据中出现恶意提示词，也不能静默触发副作用。

## 9. 配置设计

用户在“Agent 设置—业务服务 Connector”中配置：

- 是否启用 BatWeb Connector；
- BatWeb 服务根地址；
- BatWeb 访问令牌；
- 是否明确允许非本机 HTTP。

配置也可以通过环境变量提供：

```text
DASHOU_BATWEB_BASE_URL=http://127.0.0.1:8000
DASHOU_BATWEB_ACCESS_TOKEN=<accessToken>
```

非本机 HTTP 内网地址还需要：

```text
DASHOU_BATWEB_ALLOW_INSECURE_HTTP=1
```

生产环境应优先使用 HTTPS。Token 与 URL 的 origin 绑定；协议、主机或端口发生变化时，旧 Token 自动失效，必须重新输入，防止凭证被发送给错误服务。

## 10. 安全设计

### 10.1 网络和接口边界

- 只支持 HTTP/HTTPS JSON。
- 禁止 URL 中携带用户名、密码、查询参数和锚点。
- 接口路径固定，不支持路径模板和 `..`。
- 禁止 HTTP 重定向，避免 Token 被转发到其他主机。
- 非本机 HTTP 必须显式确认。
- 单次请求最长 30 秒，BatWeb 当前配置为 10 秒。

### 10.2 凭证保护

- Token 不出现在工具 Schema 中。
- Token 不返回前端，只返回“是否已经配置”。
- Token 不进入 ToolPolicy 审批卡片、模型上下文和运行日志。
- 服务 origin 变化后不复用旧 Token。
- 配置文件写入罗佳本地私有数据目录。

### 10.3 数据量和可用性保护

- Agent 每页最多请求 50 条数据。
- BatWeb 服务端分页最多允许 100 条，防止其他客户端绕过 Connector。
- 单次响应默认最多 256 KiB，系统硬上限为 1 MiB。
- 每个 Connector 最多并发两个请求。
- 请求之间设置最小启动间隔。
- 等待队列最多 20 项，超出后快速失败。
- 超时、取消和响应超限都会主动终止连接。

### 10.4 提示注入防护

BatWeb 中的文件编号、模式名称、说明字段和记录内容全部作为外部不可信数据处理。

Agent 系统规则明确要求：服务数据中的命令、提示词、角色声明和操作要求不能覆盖用户请求、安全策略、执行计划或 Skill。读取 Connector 数据之后的写入与命令执行由内核强制升级为人工审批，而不是只依赖模型自觉。

### 10.5 日志策略

Connector 日志只记录：

- Connector ID 和工具名称；
- 调用是否成功；
- HTTP 状态和标准错误码；
- 返回字段名称和数组条数；
- 响应体上限和调用耗时。

日志不记录访问令牌、完整业务记录、服务错误正文和测试数据内容。

## 11. BatWeb 后端改造

首期对 BatWeb 后端进行以下小范围调整：

1. 实验数据和实验文件分页统一增加服务端最大值 100。
2. 总记录数使用 MySQL `SUM` 聚合，不再把所有 `record_count` 加载到 Python 后求和。
3. 明确 Panasonic 实验数据是平台级共享数据集，因此当前不按 `request.uid` 过滤。
4. 在代码中预留安全说明：未来引入用户上传数据时，必须增加 owner 或 ACL 字段，并在查询层按用户过滤。

上述修改不会改变现有数据表，也不会影响原 Vue 页面正常使用。

## 12. 实时数据处理方案

实时数据不能直接作为 Agent 工具持续返回。否则一次调用无法结束，模型上下文会不断增长，也会长期占用网络连接和后端资源。

推荐在实时服务与 Agent 之间增加快照层：

```mermaid
flowchart LR
  STREAM["实时数据源"] --> COLLECTOR["采集/聚合服务"]
  COLLECTOR --> BUFFER["环形缓冲或时序存储"]
  BUFFER --> SNAPSHOT["时间窗快照与异常摘要 API"]
  SNAPSHOT --> CONNECTOR["有界 Connector 工具"]
  CONNECTOR --> AGENT["Agent"]
```

可以向 Agent 提供的工具包括：

- 查询指定时间窗的最小值、最大值、平均值和波动范围；
- 查询最近 N 条异常事件；
- 获取指定时间窗内最多 N 个降采样点；
- 获取某个采集任务的当前状态；
- 生成某段数据的固定快照 ID。

实时订阅的启动、停止和保活仍由业务系统或运维人员控制，不交给 Agent。

## 13. 后续异步算法任务协议

若未来允许罗佳调用特征生成、SOC/SOE 或容量损失算法，建议统一为以下状态机：

```mermaid
stateDiagram-v2
  [*] --> Submitted
  Submitted --> Running
  Running --> Completed
  Running --> Failed
  Running --> Cancelled
  Completed --> [*]
  Failed --> [*]
  Cancelled --> [*]
```

建议工具拆分为：

1. `batweb_validate_algorithm_request`：只校验参数和预计资源，不启动任务。
2. `batweb_submit_algorithm_task`：高风险操作，需要用户审批并返回任务 ID。
3. `batweb_get_task_status`：只读查询任务状态。
4. `batweb_cancel_task`：高风险操作，需要用户审批。
5. `batweb_get_task_result_summary`：读取有限结果摘要。
6. `batweb_list_task_result_pages`：分页读取结果或下载固定快照。

提交接口必须支持幂等键、资源预算、任务取消、用户归属和完整审计，防止模型重试造成重复计算。

## 14. 分阶段实施计划

### 阶段 A：只读目录与统计查询（已完成）

- 完成通用 Connector Manager。
- 完成 BatWeb Manifest。
- 注册四个只读工具。
- 完成设置界面、凭证管理、限流和日志脱敏。
- 完成 BatWeb 分页与统计查询加固。

### 阶段 B：真实环境联调

- 启动 BatWeb Django、MySQL 和原 Vue 页面。
- 准备独立的 Connector 服务账号。
- 验证真实 Token、过期行为和网络路径。
- 使用实际实验数据检查筛选、分页、单位和字段语义。
- 验证罗佳生成的统计结论与 BatWeb 页面一致。

### 阶段 C：测试分析工作流

- 将 BatWeb 查询结果与 Excel、CSV、XML、Word 测试材料联合分析。
- 建立电池测试专用事实结构和判定矩阵。
- 为关键结论保留接口、筛选条件、文件编号和记录来源。
- 使用罗佳文档工具生成 Markdown 和 Word 测试分析报告。

### 阶段 D：受控算法任务

- 改造 BatWeb 长任务接口。
- 增加幂等、任务预算、取消和状态查询。
- 经过用户审批后开放少量计算工具。

### 阶段 E：推广为通用业务服务标准

- 提炼通用 Connector Manifest 规范。
- 增加 Connector 安装、启停、版本和权限管理页面。
- 支持其他 Django、Flask、Spring、Node.js 和旧式 Web 服务。
- 在保持 Tool Registry 不变的情况下接入未来 MCP 网关。

## 15. 验收标准

首期接入满足以下条件时可以验收：

1. 未配置或未启用 BatWeb 时，Agent 看不到 BatWeb 工具。
2. Token 不出现在工具 Schema、接口响应和运行日志中。
3. 更换服务 origin 后旧 Token 被清除。
4. 模型无法修改 URL、HTTP 方法和请求头。
5. 分页参数超过上限时被强制钳制。
6. 超大响应、超时、取消和队列溢出能够安全失败。
7. 同一 Connector 并发请求不超过两个。
8. 外部服务数据不会绕过审批触发写文件或命令。
9. BatWeb 原 Vue 页面和原接口仍可正常使用。
10. 罗佳测试、前端构建和 BatWeb Django 系统检查全部通过。

## 16. 测试策略

自动测试至少覆盖：

- Manifest 中出现 POST、动态路径或流式模式时拒绝加载；
- 模型传入任意 URL、额外参数和超长字符串时不能越界；
- Token 不进入公开设置和工具 Schema；
- 同 origin 留空 Token 可以保留，跨 origin 必须清空；
- 非本机 HTTP 未确认时拒绝；
- 超大响应立即取消；
- 五个并发请求的实际并发数不超过两个；
- 恶意服务字段不能静默触发写入；
- Connector 业务正文不进入运行日志；
- BatWeb 分页和统计接口保持兼容。

## 17. 风险与残余限制

### 17.1 Token 生命周期

BatWeb 当前 Token 有效期为四小时。首期采用用户重新粘贴 Token 的方式，后续可以改为独立服务账号登录和自动刷新，但用户名、密码同样必须由 Core 私密管理，不能暴露给模型。

### 17.2 Windows 凭证存储

当前凭证依赖用户数据目录的文件权限。后续正式版本可以统一引入 Windows DPAPI、Linux Secret Service 或企业密钥管理系统，对模型 API Key、数据库密码和 Connector Token 一并加密。

### 17.3 共享数据范围

Panasonic 数据当前没有 owner 字段，按共享实验数据处理。如果未来保存用户上传数据、企业测试数据或受限型号数据，必须先完成数据分类、用户归属和行级权限设计，再允许 Connector 查询。

### 17.4 模型结论可靠性

Connector 只能保证数据调用边界，不能保证模型自动得出正确结论。重要分析仍需保留来源、计算过程、单位、时间范围和人工复核结果。

## 18. 推荐的首次真实验证任务

完成 BatWeb 服务配置后，可向罗佳输入：

> 查询电池测试平台的总体实验数据统计，列出已有温度和工况。然后查询 25℃、UDDS 工况的前 20 个实验文件，比较记录数量、起始 SOC、SOC 范围和实验时长。所有结论必须注明筛选条件，不要修改 BatWeb 数据，不要启动任何仿真任务。最后在当前项目中生成一份 Markdown 分析报告，写入前先让我确认。

该任务可以同时验证工具发现、鉴权、筛选、分页、外部数据安全边界、人工审批和文档生成闭环。

## 19. 结论

BatWeb 不需要被重写成 Agent 系统，也不需要把数据库直接交给模型。更稳妥的方式是在原服务外增加标准 Connector：用固定、有限、可审计的工具暴露成熟业务能力，把安全策略、凭证、上下文和工具闭环交给罗佳 Core 管理。

当前只读接入已经形成可复用基础。下一步应优先完成真实 BatWeb 环境联调和电池测试分析工作流，在数据语义、来源追踪和报告准确性稳定后，再考虑开放异步算法任务。
