# 罗佳（Rodya）当前功能与项目进度

> 更新日期：2026-07-22
>
> 当前形态：Node.js Core + Local Web UI
> 当前定位：面向本地代码工作区、强调安全边界与上下文管理的 Coding Agent

## 1. 项目概况

罗佳是一个本地优先的 Coding Agent。用户为它添加项目目录和附加资源目录，Node.js Core 负责工作区边界、Agent Loop、上下文编译、目标与任务、工具、Skill、Memory、审批和运行日志，浏览器只负责界面展示与用户交互。

当前已经从早期的通用聊天原型切换到 Coding Agent 主路径。Electron 不再是运行依赖，核心能力集中在 Node.js 中，以便后续适配 Windows、Ubuntu 和麒麟系统。

```text
Local Web UI（Vue）
        │ HTTP + SSE，随机本地会话 token
        ▼
Node.js Core
        ├── Workspace Runtime
        ├── Context Compiler
        ├── Goal & Task Manager
        ├── Agent Loop
        ├── Tool / Approval Runtime
        ├── Skill Manager
        ├── Memory Store
        ├── Document Manager
        └── Runtime Logger
                │
                └── OpenAI-compatible LLM API
```

## 2. 当前已实现功能

### 2.1 多项目与工作区边界

- 支持添加多个 `project` 项目目录。
- 支持添加 `data`、`docs`、`shared` 等附加资源目录。
- 当前添加目录时，选择“项目”会创建一个完全独立的项目，不会与已有项目合并；它拥有自己的目标、任务、对话历史、项目画像和 Memory 作用域。
- 当前选择“数据 / 文档 / 共享”会创建应用级附加资源，所有项目均可读取，但不能写入。
- 每个项目独立保存目标、任务、对话历史、项目画像、持久备注和 Memory 作用域。
- 所有文件路径由 Node.js Core 使用真实路径校验，阻止绝对路径、路径穿越和软链接越界。
- 读取工具可以访问用户明确授权的多个根目录。
- 直接写文件和命令提案只能作用于当前选中的项目，不能跨项目执行；附加资源保持只读。
- 移除根目录只撤销应用内授权，不删除用户文件。

计划将“添加目录”扩展为三种明确方式：

1. **新建独立项目：** 创建新的项目上下文，与现有项目完全隔离。
2. **附加到当前项目：** 将目录作为当前项目的额外资源根，只进入该项目的上下文。
3. **作为所有项目共享资源：** 将目录注册为应用级只读资源，供所有项目使用。

目录关系由用户在添加时明确选择，模型不能自行合并项目、扩大资源范围或把项目专属目录改为全局共享。

### 2.2 Coding Agent 对话界面

- 左侧项目栏展示多个项目，每个项目拥有独立上下文。
- 主区域按真实时间线展示用户消息、Agent Markdown 回答和工具调用卡片，重新打开后顺序保持一致。
- 使用 SSE 流式显示模型输出。
- Markdown 通过 `marked` 渲染，并由 `DOMPurify` 清理 HTML。
- 用户消息和 Agent 回答以保留换行的形式持久化；重新打开项目后 Markdown 仍可正确渲染，并会对旧版本压成单行的标题、表格、分隔线和代码围栏做保守恢复。
- Markdown 渲染按浏览器帧节流，只有用户停留在消息底部附近时才自动跟随流式输出；表格、图片、代码块和长链接都有溢出保护。
- DSML 工具协议会在模型适配层转换为标准工具调用，协议内容不会进入界面、历史或 Memory；格式残缺时拒绝执行、写入诊断日志并要求模型在剩余轮次内重试。
- 前端历史窗口默认只保留最近约 32,000 字符，并从完整用户轮次边界开始展示；重新打开时更早正文不下发，当前会话超过预算后也会从 DOM 移除旧段，只显示折叠消息数量。Context Compiler 的内部目标、摘要和相关历史选择不受此前端窗口影响。
- 工具开始、工具完成、结果、耗时和错误会进入同一消息流。
- 连续的同类非交互式 Tool 会合并为紧凑摘要并可逐项展开；命令审批和用户询问不参与折叠，模型文本保持主要视觉层级。
- 命令审批、运行状态、stdout/stderr 和退出码绑定在对应的命令工具消息上，按执行顺序穿插在 Agent 回复之间；不会在会话底部维护独立的命令结果堆栈。
- Agent 运行期间发送按钮切换为停止按钮，可中止当前运行。
- 支持查看遗留文件提案、待审批命令、项目目标和运行诊断，并可一次同意当前项目全部待确认项。
- 输入框使用 Enter 发送，Ctrl+Enter 或 Shift+Enter 换行；中文输入法处于组合输入状态时不会误发送。
- 关键需求、架构、技术选型和长文大纲可以通过结构化询问卡片交给用户确认；问题和回答会持久化，刷新后仍可继续。

### 2.3 Context Compiler

每条用户消息都会先由 Context Compiler 分类：

- `new_goal`：用户更换了期望结果，归档旧目标并创建新目标。
- `continue_goal`：用户继续、补充、验证或调试当前目标。
- `note_only`：记录持久偏好或事实，不创建工作任务，也不替换当前目标。

当用户回答 `request_user_input` 产生的待确认问题时，该回复不再经过普通目标分类，而是通过 `interactionId` 直接恢复原 `taskId`，避免“Vue”“采用第二个大纲”等短回答被误判为新目标。

Context Compiler 会为主 Agent 选择：

- 当前目标、约束和验收条件；
- 当前任务和少量活动任务；
- 模型判断相关的已完成任务；
- 当前项目画像；
- 少量近期对话；
- 当前项目持久偏好与事实；
- 相关长期记忆；
- 当前项目可用的 Skill。

Context Compiler 当前复用主模型，并不是独立的规划模型。模型不支持 `response_format` 时会自动降级为普通 JSON 提示。

Compiler 会参考当前目标、近期任务和过滤后的真实用户/Agent 对话。分类失败时本次运行明确返回 `CONTEXT_COMPILER_FAILED`，不会再默认延续旧目标；Context 构建与 Memory recall 支持跟随当前 Agent Run 取消。

### 2.4 256k 上下文预算

后端主 Agent Loop 已接入实际的上下文预算管理：

- 默认最大上下文为 `256000` token。
- 默认预留 `16000` token 给模型输出。
- 每次模型调用前重新估算并编译消息，而不是只在会话开始时裁剪一次。
- 大型工具结果会被截断并转换为带摘要信息的预览。
- 大型工具参数会被压缩，避免完整文件内容长期占用上下文。
- 超出预算时优先保留 system、当前用户消息和近期工具交互，省略较早的工具交互组。
- 每次上下文编译的估算 token、预算和省略组数都会写入运行日志。

可通过环境变量调整：

```text
DASHOU_MAX_CONTEXT_TOKENS
DASHOU_RESERVED_OUTPUT_TOKENS
```

### 2.5 目标、任务与审批闭环

- 每个项目维护当前目标、目标归档、任务计划、任务状态和执行证据。
- 新目标会归档旧目标、旧任务和已完成工作摘要。
- 任务支持 `pending`、`in_progress`、`waiting_user`、`needs_approval`、`blocked`、`failed`、`cancelled`、`completed`。
- 失败和取消任务不会继续作为活动任务进入后续上下文。
- 前端默认只渲染最近的历史窗口；用户到达消息顶部后继续向上滚动，会按原始顺序逐批展开更早的本地消息，并保持 Markdown、工具和系统消息格式。该展开只改变界面展示窗口，不改变 Context Compiler 或模型上下文。
- 直接文件写入会记录对应的 `runId`、`taskId` 和 `rootId`，并立即成为任务证据。
- 命令提案会记录对应的运行、任务和项目；用户批准、拒绝或命令结束后，Core 会自动对账任务状态。
- 升级前没有 `taskId` 的旧提案会在启动时按项目和创建时间回填关联，减少遗留 `needs_approval` 任务。

### 2.6 当前工具

| 工具 | 能力 | 安全边界 |
|---|---|---|
| `list_files` | 按排序规则列出目录 | 只读、授权根目录内 |
| `read_file` | 分页读取 UTF-8 文本文件 | 只读、大小限制、拒绝二进制，使用 `nextOffset` 读取长文件后续内容 |
| `search_text` | 在目录内搜索文本 | 只读、深度和结果数限制 |
| `write_file` | 创建或覆盖 UTF-8 文本文件 | 仅当前项目直接写入、大小限制、拒绝二进制 |
| `propose_command` | 请求命令审批并等待终态结果 | 当前项目、用户批准后执行，结果回注同一 Agent Run |
| `get_command_results` | 读取命令状态、输出和退出码 | 仅当前项目，输出截断 |
| `use_skill` | 按需加载启用的 Skill | 仅全局或当前项目可用 Skill |
| `create_document` | 创建 Markdown 文档 Brief、大纲和章节骨架 | 仅当前项目、`.md` 路径、章节数限制 |
| `write_document_section` | 逐节撰写或重写并同步文件 | 仅所属项目和有效章节、单节大小限制 |
| `update_document_outline` | 重排、增删或重命名大纲 | 保留有效 sectionId 对应的已有内容，仅草稿可用 |
| `reopen_document` | 将定稿文档重新打开为新修订 | 修订号递增，清除旧定稿检查状态 |
| `get_document` | 读取文档进度或指定章节 | 仅当前项目、长内容预览截断 |
| `read_docx` | 分段读取 Word 正文、表格、页眉和页脚 | 只读、授权根目录内、压缩包与展开体积限制、路径脱敏 |
| `finalize_document` | 完整性与审校通过后定稿 | 必须完成全部章节及三项审校 |
| `set_analysis_matrix` | 提交或分批合并测试判定矩阵 | 仅当前项目文档、200 行上限、标识与判定枚举校验 |
| `list_document_templates` | 列出项目可用 Word 模板与默认模板 | 仅当前项目可见模板 |
| `export_document_word` | 以模板导出已定稿文档 | 仅当前项目路径、不依赖 Word 客户端 |
| `request_user_input` | 询问关键问题并暂停任务 | 仅当前项目；回答后恢复原任务，不重新分类 |

Agent 默认每 20 个工具轮进入一次软检查点，但不会因此停止；保险总上限默认 200 轮。单轮最多执行 16 个工具调用，单个工具默认超时为 60 秒。

### 2.7 文档与报告写作 MVP

- Context Compiler 支持 `document` 任务类型，覆盖技术文档、报告、手册、方案等结构化长文。
- Agent 使用“Brief、大纲与 writingProfile → 逐节写作 → 读取进度 → 三项审校 → 定稿”的状态机，而不是在一次模型回复中生成整篇长文。默认 writingProfile 为正式中文技术报告，从内容生成阶段抑制聊天口吻、README 式短句和列表堆砌。
- 文档按项目隔离并持久化到 `~/.dashou/documents.json`；Markdown 文件持续写入当前项目，前端“文档”面板显示章节和字符进度。
- 文档面板支持查看 Brief、修订号、目标进度、章节状态和单节 Markdown 预览，并能生成继续撰写、修改章节、调整大纲或定稿的结构化任务提示。
- 大纲可以在用户确认后重新排序、增删和重命名；保留原 `sectionId` 时不会丢失已有章节正文。已定稿文档通过 `reopen_document` 进入下一修订版后才能继续修改。
- `medium` 默认目标约 8,000 字符并控制在 10 页以内；`long` 默认约 30,000 字符，允许按任务调整到 2,000–200,000 字符。
- 定稿要求所有章节完成、正文至少达到目标长度的 60%，并明确完成事实、一致性和风格检查。
- Word 信源可通过 `read_docx` 读取正文、表格、页眉和页脚；长文按 `nextOffset` 连续读取。工具不返回宿主绝对路径，并限制文件大小、ZIP 部件数和展开体积。
- 测试分析文档可维护持久化判定矩阵。首批 `replace`、后续批次 `upsert`；`analysisMatrixSummary` 展示行数、分类计数和 SHA-256 摘要，`analysisReview` 展示固定统计句审核结果。存在矩阵时，总数、分类计数或编号清单不一致会阻止定稿；通过后的审核详情和矩阵摘要写入定稿记录。
- 文档仍以 Markdown 作为可持续修订的源格式；已定稿文档可以使用内置或自定义 `.docx` 模板导出 Word。
- Word 模板支持全局/项目作用域和项目级默认选择，注册时校验 `{{content}}` 内容槽位，并复制到本地应用数据目录管理。
- 导出器继承模板的页面、样式、页眉页脚和页码，转换标题、段落、列表、引用、代码块、表格与项目内图片，不依赖 Microsoft Word。内置模板采用 A4、正文两端对齐、两字符首行缩进和 1.5 倍行距，并为技术报告按大纲生成层级编号。

### 2.8 用户询问与任务续跑

- `request_user_input` 支持需求澄清、选择、评审检查点和授权确认四类交互。
- 问题可以包含最多五个结构化选项，也可以允许用户自由输入；若关闭自由输入则必须提供选项。
- 工具调用后 Agent Loop 正常暂停，不会继续生成假完成回复，任务状态保存为 `waiting_user`。
- 用户回答会绑定原项目、原目标和原任务，作为明确的交互结果进入上下文；Context Compiler 不会再次把短回答分类成新任务。
- 新目标会取消旧目标尚未回答的问题。能从工作区查明的信息和可安全撤销的小决定仍要求 Agent 自行处理，避免过度询问。

### 2.9 文件修改与命令执行

- Agent 可以直接创建或覆盖当前项目内的文本文件，不再逐文件请求批准。
- `data`、`docs`、`shared` 等附加资源仍是只读目录，且所有写入继续经过真实路径和软链接越界校验。
- 升级前遗留的文件修改提案仍可查看、批准或拒绝；直接写入同一路径时会将旧提案标记为已取代。
- Agent 不能直接运行命令，只能创建命令提案。
- “全部同意”只作用于当前项目，可一次应用遗留文件提案并启动所有待审批命令；操作前仍有一次总确认。
- 审核模式支持“全部由用户审核”“自动模式”和“沙箱模式”。沙箱模式在 Linux 上通过 Bubblewrap 执行安全命令，仅持久化当前项目内的写入，使用独立临时目录和网络命名空间；策略判定为高风险的命令仍需人工批准，关键风险仍直接拒绝。三种模式都会等待命令终态并将反馈回注同一 Agent Run。
- 命令在当前项目真实路径下运行。
- 命令输出、退出码、超时、停止和失败状态会持久化。
- 流式 Agent Run 在等待命令审批时不会结束；批准或拒绝后，命令的终态、输出和退出码会作为同一个工具调用的结果返回模型，Agent 自动继续当前任务和回复。
- Windows 会先把命令 shell 切换为 UTF-8，并设置 Python UTF-8 环境；输出收集器识别 UTF-8、GB18030/GBK，以及带 BOM 或明显结构的 UTF-16。界面显示、持久化记录和返回 Agent 的工具结果共用同一份解码后文本。
- 如果旧记录已经含有 `�` 替换字符，原始字节已经丢失，界面会提示重新运行命令；这种历史文本无法无损恢复。
- Windows 下停止或超时会终止命令进程树，减少残留子进程。
- Agent 只有在命令退出码为 0 后才能声称验证通过。

### 2.10 Skill

- 支持全局 Skill：`~/.dashou/skills/<name>/SKILL.md`。
- 支持项目 Skill：`<project>/.dashou/skills/<name>/SKILL.md`。
- Skill 默认不启用，需要用户在设置中明确开启。
- Agent 只看到 Skill 的名称和描述，在相关任务中通过 `use_skill` 按需加载正文。
- 项目 Skill 按项目隔离，运行时会再次校验，不能通过伪造 ID 加载其他项目的 Skill。
- 当前仓库包含 Code Review 示例 Skill。
- 设置页提供 Skill 安装与管理界面，可从本地目录或 `SKILL.md` 安装到全局或当前项目作用域，并可选择安装后立即启用。
- 安装过程复制完整目录但不执行脚本，拒绝符号链接、路径越界和超限文件；只有带罗佳托管标记的安装副本可以从界面卸载，手工 Skill 不会被删除。

### 2.11 Hook 与 Git 工作流

- 声明式 Tool Registry 现为工具定义的唯一事实源，统一保存 Schema、来源、作用域、能力标签、策略分类、基础/最高风险、默认决策、动态评估器、副作用、超时方式、执行函数、结果压缩和进展判定。Agent Loop 和 ToolPolicyEngine 使用同一个 Registry；动态注册的未来 MCP 工具也会自动进入相同的作用域检查、策略、Hook、日志和结果回注链路。
- Hook Runtime 覆盖 Run、Context Compiler、模型、工具、文件写入和 Git 生命周期，支持全局/项目作用域、启停、超时、输出限制及阻塞策略。
- ToolPolicyEngine 在工具执行前统一合并注册策略、动态参数分类和结构化 `tool.policy` Hook，使用 `deny > require_approval > allow` 合并决策并保留最高风险；`high` 至少人工复核，`critical` 直接拒绝，自动模式不能绕过强制审核，批准后启动进程前仍会二次复核。
- 内置策略保护 `.git`、`.dashou`、全部 `.env.*`、环境密钥、凭证与私钥文件，并对灾难性、敏感文件 Shell 绕过、删除、网络、安装、发布、Git 变更、命令拼接、项目外路径、项目脚本和提权命令分类处理。Shell 只自动放行使用可信绝对路径的罗佳运行时版本查询；裸 `git` 和其他未知命令默认送审。命令子进程会移除 Core API Key、令牌、密码、常见云凭证和代码注入型启动变量；策略 Hook 只接收脱敏参数，不接收文件正文。
- 通用 Tool Approval 支持任意注册工具在原 Agent Run 内等待批准、拒绝和取消。批准后会重新执行策略，只有未升级为 `deny` 才调用工具；相关事件、风险、理由和脱敏参数进入流式消息与诊断日志。Git 工具固定解析可信绝对路径、使用脱敏环境，并关闭原生 Hook、fsmonitor、外部 diff/textconv 和自动签名；Agent 创建 Git 检查点按高风险工具强制送审。
- Hook 以当前项目为工作目录，结果进入结构化日志；超时会终止进程树。Hook 命令继承用户权限，因此只应配置可信命令。
- 项目级 Git 工作流支持初始化、状态、Diff、检查点、安全恢复与显式提交。Git 仓库顶层必须与授权项目根目录一致。
- 检查点使用临时索引和独立 Git ref，不切换分支或清空工作区；恢复前自动创建安全检查点，并保留额外的未跟踪文件。
- Agent 只能读取 Git 状态、Diff 和创建检查点；恢复及正式提交仅由用户界面触发。

### 2.12 本地长期记忆

- 长期记忆由 Node.js Core 本地管理，不依赖额外模型、Python 或网络服务。
- Memory 按项目隔离，同时允许显式的全局 Memory。
- 未提供项目 ID 时只召回全局 Memory，不会混入所有项目的数据。
- 任务结果可自动写入长期记忆。
- `note_only` 会作为项目偏好或事实持久化。
- 检索结合关键词、中文二元/三元词组、时间和固定状态；只向 Context Compiler 提供少量相关结果。
- 旧版 `memories.json` 会保留文本、作用域和类型，并自动移除历史向量字段。

### 2.13 日志与诊断

- 记录 run、模型请求、Context Compiler 决策、上下文编译、目标、任务、工具、Skill 和 Memory 事件。
- UI 可查看当前项目状态和近期运行日志。
- API Key、Authorization、token、文件正文、Skill 正文和命令输出会脱敏或只记录长度。
- 日志默认保存在 `~/.dashou/runtime-events.jsonl`。
- 单文件达到 5 MB 时自动轮转，最多保留 5 个归档。

### 2.14 单模型多角色 Orchestrator

- Context Compiler 完成目标归属后，Orchestrator 按 `PLAN → EXECUTE → REVIEW → REVISE/COMPLETE` 有限状态机推进任务。
- Planner、Executor、Reviewer 共用当前配置的同一个模型和 API Key；角色由独立系统提示区分，不需要额外模型服务。
- 简单问答、状态读取和单步导出由复杂度路由选择直接模式，不调用 Planner/Reviewer；代码修改、调试、审核、复杂文档和分析进入计划模式。
- Planner 和 Reviewer 不注册业务工具。Planner 可看到可用工具名称和说明，优先规划现有高层工具；PlanLedger 将步骤落实为可持久化的 `pending / in_progress / completed / blocked / skipped` 状态，消解循环依赖，并且只允许更新当前活动步骤。完成必须提交证据摘要，跳过必须说明原因。
- Reviewer 输出 `pass / revise / inconclusive`。内核会把 Reviewer 的逐步覆盖与 PlanLedger 真实证据交叉检查；错误 JSON 类型、未完成步骤、无账本证据、`requirementsCovered=false`、`testsPassed=false`、高危问题或没有退出码为 0 的真实测试命令都会拒绝 `pass`。`revise` 最多触发一次自动返工。
- Reviewer 默认使用 48k 独立上下文预算，优先保留失败命令、写入文件、Git staged/unstaged diff 和验收证据。文档写入工具不再反复返回完整文档状态；主循环会把较早工具组压缩为证据索引，安全只读工具支持同轮并发。
- Reviewer 服务超时或故障时不会抹掉 Executor 已产生的回复和工具时间线；本轮降级为 `inconclusive`，任务进入 `blocked`，界面显示明确的审核故障提示。
- 等待用户回答后继续任务时，原始任务请求与 interaction answer 分开传递；最终记忆仍以原始任务为主键语义。
- 命令审批、用户提问和取消仍会暂停当前 Run。用户回答后复用持久化的原计划，不重新调用 Context Compiler 或重复规划。
- 计划、审核记录、返工次数和最终阶段保存在任务的 `orchestration` 字段；Planner/Reviewer 阶段同时进入流式界面和结构化运行日志。
- Planner/Reviewer 调用也执行 `model.before / model.after / model.failed` Hook，并使用独立的 60 秒默认超时。工具超时或用户取消会向底层工具传播 `AbortSignal`；文件写入在 Hook 返回后和最终落盘前再次检查取消状态。
- Agent 在已经产生工具结果后发生模型断连时，会把部分 Trace 和消息时间线随失败任务持久化，重新打开项目仍可检查失败前已经读取、写入或执行的操作。

### 2.15 取消、超时与恢复

- Context Compiler 默认超时 30 秒。
- Planner/Reviewer 默认超时 60 秒。
- Agent 单轮模型请求默认超时 120 秒。
- 单个工具默认超时 60 秒。
- 用户点击停止或 SSE 客户端断开后，取消信号会传递到排队任务、模型请求和工具等待。Word 读取/导出会终止 Python 子进程；Oracle 查询会调用连接中断并回滚只读事务。
- 取消的任务保存为 `cancelled`，不会继续污染活动上下文。
- 持久化写队列在单次磁盘写入失败后可以恢复，避免后续所有保存永久失效。
- Agent Run 按项目根目录分别排队：同一项目保持串行，不同项目互不阻塞。流式和非流式接口都会等待命令终态并将结果回注模型。
- Agent 上下文预算对中文和非 ASCII 文本采用更保守的估算，并为工具 schema 与模型输出分别预留空间。

## 3. 当前运行方式

安装依赖并启动完整应用：

```powershell
npm install
npm.cmd start
```

仅运行自动测试：

```powershell
npm.cmd test
```

仅构建前端：

```powershell
npm.cmd run build
```

`npm start` 会先构建 Vue UI，再启动 Node.js Core。Core 默认只绑定 `127.0.0.1` 的随机端口，并生成随机本地会话 token。

## 4. 本地数据位置

默认数据目录为 `~/.dashou`，主要文件包括：

| 文件 | 内容 |
|---|---|
| `workspace-roots.json` | 用户授权的多根目录 |
| `agent-settings.json` | 模型、Memory、软检查点、总轮次和运行安全预算设置 |
| `task-state.json` | 各项目目标、任务、历史和项目备注 |
| `documents.json` | 各项目的文档 Brief、大纲、章节进度和审校状态 |
| `pending-changes.json` | 升级前文件修改提案及兼容状态 |
| `command-runs.json` | 命令提案、运行状态和输出 |
| `memories.json` | 本地结构化长期记忆 |
| `skill-settings.json` | Skill 启用状态 |
| `hooks.json` | 全局和项目 Hook 配置 |
| `git-checkpoints.json` | 罗佳 Git 检查点元数据 |
| `runtime-events.jsonl` | 结构化运行日志 |

可通过 `DASHOU_DATA_DIR` 修改数据目录。

## 5. Phase 进度

| 阶段 | 状态 | 当前成果 | 尚缺内容 |
|---|---|---|---|
| Phase 0：Workspace Runtime | 已完成 | Node Core、本地 Web 桥接、多根目录、路径安全、会话 token | 后续只需持续补平台兼容测试 |
| Phase 1：只读 Coding Agent | 已完成 | 项目画像、文件列表、读取、搜索、流式回答 | 可继续增强代码索引和符号级检索 |
| Phase 2：安全修改与 Diff | 已完成 | 项目文件直接写入、路径安全、遗留提案兼容、任务证据 | 可增加 patch 级修改与更专业的 Diff 视图 |
| Phase 3：终端与反馈闭环 | 核心完成 | 命令提案、审批、输出、退出码、超时、停止、同一 Run 自动恢复、任务自动对账 | 尚未实现跨进程重启的持久化恢复 |
| Phase 4：规划、摘要与项目记忆 | 核心完成 | 目标/任务、自动分类、目标归档、复杂度路由、受控 PlanLedger、单模型 Planner/Executor/Reviewer、有限返工、256k 编译、项目备注、纯 Node 本地 Memory | 后续可增加语义化复杂度评分和跨进程执行恢复 |
| Phase 5：Skill 与 MCP | 部分完成 | 全局/项目 Skill、启用和按需加载、统一 Tool Registry | MCP 尚未接入；当前没有必须依赖 MCP 的核心功能 |
| Phase 6：可靠性与产品化 | 进行中 | Tool Registry、ToolPolicyEngine、通用 Tool Approval、多角色 Orchestrator、日志、诊断、Hook、Git 检查点、超时、取消、旧数据迁移、Windows/麒麟一键安装包、100 项核心回归测试 | 自动升级、跨进程崩溃恢复、跨平台 CI、系统密钥库仍需完成 |
| 特化能力：文档写作 | MVP 完成 | 文档任务识别、Brief/大纲、逐节写作、持久进度、审校定稿、Word 模板和 DOCX 导出 | PDF 导出、引用管理、专门 Reviewer 模型尚未实现 |

整体判断：已经具备一个可以实际读取和修改项目、审批并运行命令、维护目标并使用 Skill/Memory 的本地 Coding Agent MVP。当前工作重点已经从“能不能运行”转向“能否长期稳定地完成复杂任务”。

## 6. 当前质量状态

截至本文更新：

- 核心自动测试：64 项通过。
- 前端生产构建：通过。
- Node.js 核心文件语法检查：通过。
- `git diff --check`：通过。
- 当前构建仍提示前端主 bundle 大于 500 KB，但不影响运行。

自动测试已经覆盖：

- 目标切换和归档；
- 项目上下文隔离；
- Context Compiler 自动决策；
- `note_only` 持久化；
- 失败和取消任务状态；
- 并发状态保存；
- 模型请求超时/取消；
- 工具软检查点、保险总上限、重复调用检测和暂停后的最终总结；
- SSE 文本与工具事件；
- 运行日志脱敏；
- 命令结果项目隔离；
- 大型工具结果上下文压缩；
- Memory 项目隔离；
- 提案生命周期状态；
- 写入工具项目边界。
- 直接文件写入的任务完成状态和运行元数据。
- 命令审批等待、终态反馈回注和同一 Agent Run 继续执行。
- UTF-8 分块输出、Windows GB18030/GBK 中文解码，以及中文命令结果回注模型的端到端闭环。
- 审核模式自动执行、Markdown 换行持久化、旧历史 Markdown 恢复、DSML 工具协议兼容、有序消息时间线和前端历史窗口折叠。

## 7. 已知限制与技术债务

### Oracle 只读数据库能力

当前已接入基于 `node-oracledb` Thin 模式的 Oracle 多连接只读能力。设置中可同时维护最多 20 个数据库连接，每个连接具有独立 ID、账号和 Schema 白名单；旧版单库设置会迁移为 `default` 连接。统一 Tool Registry 注册数据库信息、Schema、对象列表、对象结构、结构化数据查询和受控聚合查询 6 个工具，每次调用均显式携带 `connectionId`。多库场景缺少连接 ID 时直接拒绝，避免按 Schema 名猜库或误查其他环境；不开放任意 SQL 或 PL/SQL。所有访问受 Schema 白名单、只读数据库账号、只读事务、绑定变量、行数/超时限制、审批和运行日志共同约束。

### 测试分析结构化数据能力

当前已增加 Excel `.xlsx`、CSV、TSV、XML 和 Word `.docx` 的结构化只读工具，以及 Oracle 的受控聚合查询。表格工具支持工作表检查、表头选择、有限行读取、来源行号和字段统计；XML 工具拒绝外部实体并限制解析复杂度；Word 工具读取正文、表格、页眉页脚并可靠分页。内置“测试分析报告”Skill 规范测试对象编号、测试编号、时间、单位、状态、过程文档和证据来源的关联流程。判定矩阵作为统计单一事实来源，定稿内核对固定统计句执行确定性审核。

1. **MCP 尚未实现。** 当前扩展能力只有内置工具和 Skill。
2. **仍是单模型部署。** Context Compiler、Planner、Executor 和 Reviewer 复用同一个模型，通过角色提示和工具权限隔离；暂不具备使用不同模型交叉审核的独立性。
3. **计划调度仍是单 Agent 顺序执行。** PlanLedger 已强制依赖、步骤状态、证据和跳过理由，但尚未把独立步骤分发给多个并行 Agent，也没有跨进程恢复正在进行的模型上下文。
4. **Agent Run 尚不能跨进程恢复。** 浏览器连接和 Core 进程存活时，命令审批后会自动继续；如果等待期间刷新页面、断开 SSE 或重启 Core，本轮模型上下文还不能从持久化检查点恢复。
5. **Memory 质量控制仍有限。** 已有项目隔离和内容去重，但尚未实现衰减、冲突合并、用户编辑和自动遗忘策略。
6. **API Key 仍保存在本地设置 JSON。** Unix 平台会限制目录和文件权限，Windows 当前主要依赖用户账户边界；后续应接入系统凭据库或加密存储。
7. **沙箱目前只覆盖 Linux 命令执行。** 银河麒麟/Ubuntu 已支持 Bubblewrap；Windows 会明确显示沙箱不可用，不会静默退化为宿主 Shell。Hook、Git 专用工具和文档导出仍使用各自的受控执行路径，不属于命令沙箱。
8. **前端 bundle 偏大。** Element Plus 和当前单页结构使主 JS 超过 1 MB，后续应做按需导入和代码拆分。
9. **尚未建立完整的跨平台自动化兼容矩阵。** Windows 10/11 x64 安装包已在本机完成安装、运行、Word 导出和卸载验收，银河麒麟 V10 SP1 x86_64 已在虚拟机完成运行验收；Ubuntu 和海光实体机仍需验证。
10. **附加资源目前都是应用级共享。** 尚不能把数据、文档或共享代码目录只绑定给某一个项目；后续将按“独立项目 / 当前项目附加 / 全局共享”三种关系扩展。
11. **升级前已被压成单行的 Markdown 只能部分恢复。** 加载时会保守恢复带有明确标记的标题、表格、分隔线和代码围栏；已经失去标记或代码内部换行的信息无法无损推断。新产生的历史会完整保留原始换行。

## 8. 建议的下一阶段

建议将下一阶段定义为“Phase 3.5 / Phase 6 基础可靠性”，优先顺序如下：

1. **持久化可恢复 Agent Run。** 当前已支持在线审批后的同一 Run 继续执行；下一步将检查点持久化，使页面刷新或 Core 重启后也能恢复。
2. **统一 Capability Registry。** 把内置工具、Skill 和未来 MCP 统一为能力描述、权限、生命周期和审计接口。
3. **增强 Planner。** 支持任务树、依赖、验收条件、重新规划，以及计划与实际工具证据的对应关系。
4. **引入可选多模型角色。** 主模型之外增加 Planner、Reviewer/Verifier，但保持单模型回退路径。
5. **完善 Memory 治理。** 增加记忆去重、用户查看/编辑/删除、冲突处理和重要性评分。
6. **继续加强跨平台命令安全。** Linux 已接入 Bubblewrap；后续需要为 Windows 选择受限令牌、Job Object 或容器化后端，并继续收紧 Hook 与专用工具的执行边界。
7. **开始跨平台产品化。** 建立 Windows、Ubuntu、麒麟系统 CI/手工验收清单，并选择轻量的 Node Core 启动与 Web UI 分发方式。

## 9. 关键代码位置

| 模块 | 文件 |
|---|---|
| Node Core 与 API | `core/server.cjs` |
| 命令输出编码处理 | `core/command-output-decoder.cjs` |
| 前端历史窗口裁剪 | `core/history-window.cjs` |
| 主 Agent Loop | `core/read-only-agent.cjs` |
| Context Compiler | `core/context-compiler.cjs` |
| Goal & Task Manager | `core/task-manager.cjs` |
| Memory | `core/memory-store.cjs` |
| Skill | `core/skill-manager.cjs` |
| Runtime Logger | `core/runtime-logger.cjs` |
| 提案任务状态规则 | `core/proposal-task-state.cjs` |
| 当前主界面 | `src/App.vue` |
| 核心自动测试 | `tests/core-runtime.test.cjs` |

相关设计文档：

- [总体设计与实施路线](./coding-agent-roadmap.md)
- [Phase 0：Workspace Runtime 与 Local Web 安全桥接计划](./phase-0-workspace-runtime-plan.md)
