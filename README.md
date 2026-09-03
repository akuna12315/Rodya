# 罗佳（Rodya）

> 当前版本：`1.0.0-beta.1`。这是一个仍在快速演进的 Beta 版本，请不要在没有备份、审批或沙箱保护的情况下用于生产环境或关键数据。

罗佳是一个本地优先、面向代码与技术文档的智能体。浏览器只负责界面，Node.js Core 管理多项目工作区、独立上下文、规划与审核、工具、Skill、Memory、安全策略和模型调用。它支持 OpenAI 兼容 API，也支持内网免密模型服务。

[快速开始](#运行) · [架构说明](./docs/architecture.md) · [安全策略](./SECURITY.md) · [参与贡献](./CONTRIBUTING.md) · [版本记录](./CHANGELOG.md)

## 为什么做罗佳

罗佳希望让智能体不仅能“聊天”，还可以在明确边界内完成真实工作：读取和修改项目文件、运行受控命令、理解测试数据、查询只读数据库，以及按规范生成可审计的技术报告。它强调本地数据边界、工具闭环和人工复核，而不是把宿主机 Shell 无限制交给模型。

## 核心能力

- **代码工作流：** 多项目隔离、规划/执行/审核、文件读写、命令闭环、Git 检查点与流式工具轨迹。
- **文档工作流：** 大纲确认、分节写作、Word 模板、ReportSpec、结构化表格和测试分析报告。
- **数据能力：** 安全读取 CSV、TSV、Excel、XML、Word，以及多个 Oracle 数据库的结构化只读查询；可构建带来源和有效期的 Evidence Graph，执行多跳、时态规则与增量证据推理。
- **扩展能力：** Skill、Hook、统一 Tool Registry 和声明式只读业务 Connector。
- **安全机制：** ToolPolicyEngine、逐项审批/自动/沙箱模式、敏感路径保护、凭证脱敏和审计日志。
- **部署目标：** Windows 10/11、银河麒麟 V10/海光；另有隔离内网场景使用的 Windows 7 兼容构建链。

## 架构概览

```text
Browser UI
    │  session token + SSE
    ▼
Node.js Core
    ├─ Context Compiler ─ Planner / Executor / Reviewer
    ├─ Tool Registry ─ ToolPolicyEngine ─ Approval / Sandbox
    ├─ Workspace / History / Memory / Skill / Hook / Git
    ├─ Document / ReportSpec / Structured Data / Oracle
    ├─ Evidence Graph / Temporal Rules / Lexical Baseline
    └─ Service Connectors
            │
            ▼
      Local files, commands and bounded external services
```

完整的数据流、信任边界和目录职责见[内部架构说明](./docs/architecture.md)。

## 项目工作台与流式对话

- 左侧项目栏可以添加多个项目；每个项目独立保存目标、任务、对话历史和 Memory 作用域。
- 数据、文档和共享目录作为附加资源展示，并继续受到工作区边界保护。
- 工作台提供 Evidence Graph 动态视图：可从任一授权目录加载图谱 JSON，按实体类型筛选并保留一跳邻居，拖动/缩放布局，点击节点查看属性、关系方向和证据来源；超大图会按展示上限截断，但不会修改原图。
- 项目和附加资源右侧的“移除”只会解除罗佳中的目录注册：项目不再显示对应对话入口，附加资源不再提供给 Agent；该操作不会删除、移动或修改本地源目录及其中的文件。
- 中央消息栏使用模型原生 SSE 流式输出，Agent 文本会随生成过程显示。
- Markdown 使用 `marked` 渲染，并通过 `DOMPurify` 清理模型产生的 HTML。
- Agent、工具调用和工具结果按实时发生顺序持久化；兼容模型输出的 DSML 工具协议会转换为标准工具调用，不会显示给用户或写入历史与 Memory。
- 连续的同类非交互式工具调用会压缩成一张摘要卡，默认只显示次数、目标和总耗时；展开后仍可逐项检查参数与结果。命令审批和用户询问始终独立显示。
- 流式与非流式 Agent API 使用相同的命令等待闭环；不同项目可以并行运行，同一项目内仍按顺序执行，避免写入竞争。
- 文件读取、搜索、Skill、直接写入、命令和执行结果均作为消息流中的工具卡片显示。
- Agent 可以直接读写当前项目内的文本文件；附加资源保持只读，终端命令可选择逐条审核或自动执行。
- 消息流提供“全部同意”，可一次批准当前项目遗留的文件提案和待运行命令。
- 流式 Agent Run 遇到命令审批时会保持连接；批准并执行结束后，命令输出和退出码会回到同一轮模型上下文，Agent 自动继续分析和回复。
- 命令的审批按钮、运行状态、输出和退出码直接显示在对应工具消息中，按实际发生顺序穿插在 Agent 回复之间，不再在消息列表底部单独堆积。
- Windows 命令输出统一请求 UTF-8，并在检测到非 UTF-8 字节时回退到 GB18030/GBK 解码，避免中文 stdout/stderr 乱码。
- 输入框下方可切换“全部由用户审核”“自动模式”和“沙箱模式”。沙箱模式在 Linux/银河麒麟/Ubuntu 上使用 Bubblewrap：安全命令可自动运行，但只有当前项目和临时命名空间可写，宿主用户目录不会映射，网络默认隔离；高风险与关键风险仍由 ToolPolicyEngine 要求审批或直接拒绝。所有模式都会等待终态并把输出、状态和退出码返回同一 Agent Run。
- 对话输入框使用 Enter 发送；Ctrl+Enter 或 Shift+Enter 换行，并兼容中文输入法组合输入，避免选词确认时误发送。
- 重新打开项目时只加载最近约 32,000 字符的完整消息段，更早消息显示为折叠数量；新保存的历史会保留 Markdown 换行和代码块结构，旧版本压平的标题、表格、分隔线和代码围栏会在加载时尽力恢复，旧历史中的 DSML 协议块也会自动隐藏。
- Agent 在架构、技术路线、长文大纲或关键歧义需要用户决定时，会显示结构化询问卡片并把任务置为 `waiting_user`。用户选择选项或补充文字后，系统跳过重新分类，继续原目标和原任务；刷新页面后待回答问题仍会保留。

## 技术文档、报告与 Word 模板

- Context Compiler 会把技术文档、报告、手册和方案识别为 `document` 任务。
- Agent 先创建写作 Brief、大纲、目标长度和 `writingProfile`，再逐节生成内容；默认画像是正式中文技术报告，Markdown 只作为内部可持续修订的源格式。
- 技术报告从第一段开始使用正式、客观、可核验的完整论述，限制聊天口吻、README 式短句、频繁粗体和列表堆砌；列表只用于真实并列项、步骤和验收项。
- 长文或存在多种合理结构时，Agent 会先通过询问卡片请用户确认大纲，再开始逐节写作。
- 文档状态、章节进度和审校结果保存在 `~/.dashou/documents.json`，并按项目隔离；对话页右上角的“文档”可查看进度。
- 中等长度默认约 8,000 字符并以 10 页以内为目标，长文默认约 30,000 字符；可按任务覆盖，最大 200,000 字符。
- 定稿前强制检查所有章节、最低完成度、事实、前后一致性和写作风格。模型不能把未核实信息声明为事实。
- Agent 可以通过只读 `read_docx` 工具读取授权目录中的 Word 正文、表格、页眉和页脚。长文使用 `nextOffset` 连续分页；读取器限制压缩包、展开体积和部件数量，不返回宿主绝对路径，也不执行宏、公式或外部链接。
- 已定稿文档可以导出为 `.docx`；导出器从普通 Word 模板继承版式、样式、页眉页脚和分页设置，不需要安装或启动 Microsoft Word。
- 停止 Agent 时，Word 读取/导出子进程会同步终止；Oracle 只读查询会中断当前请求、回滚并关闭连接，不在后台继续执行。
- 内置模板的中文正文采用两端对齐、两字符首行缩进和 1.5 倍行距；技术报告/技术方案导出时自动按大纲层级生成 `1`、`1.1`、`1.1.1` 章节编号。
- 模板支持全局和项目两种作用域，每个项目可以选择自己的默认模板。内置的标准中文技术报告模板位于 [`templates/standard-technical-report.docx`](./templates/standard-technical-report.docx)。
- 自定义模板至少需要一个 `{{content}}` 槽位；还可使用 `{{document_title}}`、`{{subtitle}}`、`{{author}}` 和 `{{date}}`。详细说明见 [Word 模板指南](./docs/word-template-guide.md)。
- “文档”面板可以查看 Brief、修订号、目标字符进度、完整章节大纲和单节 Markdown 预览，并提供继续撰写、修改章节、调整大纲和检查定稿入口。
- 用户调整大纲后，Agent 可重排、增删或重命名章节；引用原 `sectionId` 的章节会保留既有内容。已定稿文档可以重新打开为下一修订版后继续修改。

## 运行

Windows 10/11 x64 可以直接使用自包含的一键安装包，不要求预装 Node.js、Git、Python
或 Microsoft Word。安装、升级、数据目录和打包方式见
[Windows 安装与打包说明](./docs/windows-deployment.md)。银河麒麟 V10 / 海光部署见
[麒麟部署说明](./docs/kylin-v10-hygon-deployment.md)。

```powershell
npm install
python -m pip install -r services/requirements-docx.txt
npm start
```

`npm start` 会构建 Vue UI、启动 Node.js Core，并在默认浏览器中打开本地页面。Core 默认只监听 `127.0.0.1`，启动时生成随机会话 token；不要手动将该地址暴露到局域网。

如果系统中有多个 Python，可用 `DASHOU_DOCX_PYTHON` 指定 Word 导出运行时：

```powershell
$env:DASHOU_DOCX_PYTHON = 'D:\path\to\python.exe'
npm start
```

开发前端：

```powershell
npm run dev
```

> 开发服务器不会启动 Node.js Core。需要使用工作区 API 时，请先运行 `npm run build` 再运行 `npm run core`。

## 本地长期记忆

长期记忆完全由 Node.js Core 在本机管理，不需要额外模型、Python 或网络服务。任务结果、用户偏好和项目事实按工作区隔离保存，并通过关键词、中文词组、时间和固定状态进行相关度排序。旧版 `memories.json` 中的文本会自动保留，历史向量字段会在加载时清理。

## Skills

Skill 是可复用的 Agent 工作流程，采用 `SKILL.md` 文件。可以放在以下任一位置：

```text
~/.dashou/skills/<skill-name>/SKILL.md        # 所有项目可用
<project-root>/.dashou/skills/<skill-name>/SKILL.md  # 只属于该项目
```

在“Agent 设置”的 Skills 区域手动启用后，Agent 会在任务相关时通过 `use_skill` 按需读取指令。项目内 Skill 默认关闭，不会自动信任或注入提示词。仓库提供了一个示例：[Code Review Skill](./skills/code-review/SKILL.md)。

也可以在“设置 → Skills → 安装 Skill”中填写 Skill 目录或 `SKILL.md` 的绝对路径，选择“当前项目”或“所有项目”并安装。Core 会把整个 Skill 目录复制到受管目录，校验路径、大小和符号链接，但不会执行其中的脚本。界面只能卸载由罗佳安装且带托管标记的副本；手工创建的目录必须由用户自行管理，避免误删源码。

安装包限制为最多 200 个文件、总计 5 MB，单文件不超过 1 MB，`SKILL.md` 不超过 64 KB。当前 Agent 仍只通过 `use_skill` 加载 `SKILL.md` 正文；复制 `references/`、`scripts/` 和 `assets/` 是为后续多文件 Skill 能力保留目录结构。

## Hooks 与 Git 工作流

## Oracle 只读数据库工具

- 设置页可以同时配置最多 20 个 Oracle 数据库连接。每个连接拥有稳定的连接 ID、显示名称、主机、端口、Service Name、独立只读账号和独立 Schema 白名单；可在界面中逐个启用、测试和删除。驱动使用 `node-oracledb` Thin 模式，不要求罗佳所在机器安装 Oracle Client。旧版单库配置会自动迁移为 `default` 连接。
- Agent 只获得 6 个结构化工具：数据库信息、Schema 列表、表/视图列表、对象结构说明、有限行数据查询和受控聚合查询。没有任意 SQL、PL/SQL、存储过程、写入、删除或 DDL 工具。
- 元数据工具为低风险只读操作；真实数据查询固定为高风险并要求用户审批。查询使用绑定变量、单条结构化 SELECT、最多 1000 行、最长 60 秒，并在每个连接上先执行 `SET TRANSACTION READ ONLY`，结束时统一 rollback。
- 所有数据库工具都带 `connectionId`。只有一个可用连接时运行时仍兼容旧调用；配置多个库后若没有明确连接 ID 会直接拒绝，不会按 Schema 名或配置顺序猜库。工具只能访问目标连接自己的 Schema 白名单。密码不会进入模型工具参数、审批卡片、工具日志或查询结果。
- 数据库侧必须使用专用最小权限账号，只授予允许对象的 `SELECT` 权限，不授予 `INSERT`、`UPDATE`、`DELETE`、`MERGE`、DDL、存储过程执行或系统管理权限。工具层防线不能替代数据库自身授权。

## 测试分析数据与报告

- 普通文本和源码通过 `read_file` 按字符分页，长文件返回 `nextOffset`，因此压缩上下文不会导致文件后半段永远不可读。Excel `.xlsx`、CSV、TSV、XML 和 Word `.docx` 使用专门的结构化只读工具，不通过 Shell 解析。Excel 不执行宏、公式或外部链接；XML 拒绝 `DOCTYPE` 和 `ENTITY`；Word 读取限制压缩包展开规模并支持可靠分页。
- Oracle 增加受控统计工具，只允许 `COUNT`、`MIN`、`MAX`、`AVG`、`SUM`、有限分组和绑定变量过滤；仍不接受任意 SQL。
- 安装包内置“测试分析报告”Skill，可在设置中启用。该工作流先读取结构化结果和 Word 过程文档，再提取测试对象编号、测试编号和时间范围，核对文件与 Oracle 数据，并为关键结论保留文件位置、来源行、事件编号和查询条件。
- 测试报告在写正文前通过 `set_analysis_matrix` 提交判定矩阵。首批使用 `replace`，后续批次使用 `upsert`；文档状态返回分类计数、矩阵摘要哈希和 `analysisReview`。定稿时内核核对固定统计句的总数、分类计数和编号清单，并把审核结果及矩阵哈希写入定稿记录；不一致会拒绝定稿，避免模型在长报告中重新心算或产生统计漂移。
- 内置 `test-analysis-v1` V2 ReportSpec 把标准报告和既有成品报告的七章、29个章节及子章节固化为可执行规范。它覆盖过程与组织、子系统状态、异常处置与闭环、覆盖偏离、关键测量、专项测试、设备软件影响、数据质量和待复核事项，并兼容 V1 事实。Agent 先使用 `validate_report_facts` 校验结构化事实和证据，再通过 `apply_report_spec` 确定性生成章节、固定表述、表格和判定矩阵；规范化文档不能再用自由章节写入绕过规则。配套 Word 模板支持 `{{field:...}}` 普通字段和 `{{rows:...}}` 动态表格行，并自动保留模板中的多级表头、合并单元格、列宽和样式。
- ReportSpec 的数据结构、Agent 调用顺序、修订原则和示例见 [规范化测试报告指南](./docs/report-spec-guide.md)。
- 报告输出继续使用现有 Markdown/Word 文档能力；当前不引入额外的复杂签批模板体系。

## 业务服务 Connector

- 既有 Web 系统可以通过声明式 Connector 接入统一 Tool Registry。Agent 只能调用 Manifest 中写死的业务工具，不能提交任意 URL、HTTP 方法、请求头或服务凭证。凭证与服务 origin 绑定，更换协议、主机或端口时必须重新输入。
- 首版规范只允许有界只读 HTTP JSON 请求，统一限制参数、页大小、超时和响应体积；持续流、WebSocket、写入和删除不会注册给 Agent。实时系统应先由服务侧生成时间窗快照、摘要或有限采样，再提供查询工具。
- 当前内置 BatWeb 电池测试平台 Connector，提供实验统计、筛选项、实验文件分页列表和测量记录分页列表 4 个工具，不开放仿真运行、参数修改、特征生成和完整时序下载。
- 在“Agent 设置 → 业务服务 Connector”中填写 BatWeb 服务地址和访问令牌即可测试、启用。令牌只保存在本机私有配置中，不进入模型 Schema、工具日志或结果。非本机 HTTP 默认拒绝，确需可信内网 HTTP 时必须显式确认。服务结果会标记为外部不可信数据，读取后的写入和执行操作自动升级为人工复核。完整规范见 [业务服务 Connector 接入规范](./docs/service-connector-standard.md)。

- 内置工具统一注册在声明式 Tool Registry 中。每个条目同时声明模型 Schema、来源、作用域、能力标签、策略分类、基础/最高风险、默认决策、动态评估器、副作用、超时方式、执行函数、结果压缩和进展判定；Agent Loop 与 ToolPolicyEngine 共享同一个 Registry，不再分别维护工具名称和权限清单。
- `GET /api/v1/tools` 可查看当前注册工具的公开元数据。Registry 已支持注册带独立 `source` 和执行函数的扩展工具，未来接入 MCP 时只需增加工具来源和连接器，不需要改写 Agent Loop。
- “设置 → Hooks”可以为全局或当前项目配置生命周期命令，覆盖 Run、Context Compiler、模型、工具、文件写入与 Git 事件。
- 正式的 ToolPolicyEngine 会在普通 `tool.before` Hook 之前执行不可关闭的内核规则，并把注册时的静态风险、调用参数的动态风险和 `tool.policy` Hook 风险合并。决策优先级为 `deny > require_approval > allow`，风险取最高等级；Hook 不能降低内置决策或风险。`high` 至少要求人工复核，`critical` 直接拒绝。
- 内置策略禁止 Agent 写入 `.git`、`.dashou` 控制目录，也禁止普通文件、搜索、表格、XML 和 Word 工具直接读取这些目录；Git 与 Skill 必须通过各自的专用工具访问，因此未启用 Skill 不能被 `read_file` 绕过。系统同时禁止读取 `.env.*`、常见环境密钥、凭证和私钥文件，并从全文搜索中排除这些敏感文件。灾难性系统命令和明显的敏感文件 Shell 绕过直接拒绝；只有使用可信绝对路径的罗佳运行时版本查询进入 Shell 低风险白名单，裸 `git` 命令仍需审核。项目脚本、未知命令、命令拼接、项目外路径、删除、Git 变更、网络访问、依赖安装、发布和提权命令均强制人工审核。命令子进程不会继承 Core 的 API Key、令牌、密码、常见云凭证或可注入启动代码的环境变量。
- `require_approval` 适用于所有注册工具，不再局限于终端命令。高风险文件、Git、Skill 或未来 MCP 工具会在原 Agent Run 内暂停，用户批准后重新执行策略并继续；拒绝、取消或二次复核升级为 `deny` 时不会执行。Git 工具固定使用从绝对 PATH 目录解析的可执行文件、脱敏环境，并关闭原生 Hook、fsmonitor、外部 diff/textconv 和自动签名；Agent 创建 Git 检查点必须人工批准。
- `tool.policy` Hook 从 stdin 接收脱敏 JSON；文件正文只提供字符数和字节数，不会发送实际内容。Hook 应在 stdout 最后一行返回 `{"decision":"allow|deny|require_approval|abstain","risk":"low|medium|high|critical","reason":"..."}`。阻塞型策略 Hook 超时、失败或返回非法结果时按 `require_approval` 处理。
- Hook 以当前项目根目录作为工作目录，具有超时和 64 KB 输出上限，执行结果会写入运行日志。前置 Hook 可以设置为阻塞型，失败时停止对应操作；非阻塞 Hook 只记录失败。
- Hook 命令继承当前系统用户权限，因此只应安装和配置可信命令。删除或关闭 Hook 不会修改项目文件。
- 对话页顶部的“Git”面板提供仓库初始化、状态、Diff、检查点、恢复和提交功能。Agent 也可以读取 Git 状态与 Diff，并创建检查点，但不能自行恢复检查点或创建正式提交。
- Git 检查点通过临时索引和 `refs/dashou/checkpoints/*` 保存，不切换分支、不清空工作区。恢复前会自动创建安全检查点；恢复不会删除检查点之外的未跟踪文件。
- 为避免越过工作区边界，Git 仓库顶层目录必须与当前项目根目录完全一致。

## 自动上下文编译与运行诊断

每次用户消息会先经过 Context Compiler。它使用当前配置的主模型进行一次轻量 JSON 判断，自动区分：

- `new_goal`：建立新目标，并将旧目标和计划归档；
- `continue_goal`：延续当前目标，新增当前任务；
- `note_only`：记录偏好或事实，不替换当前目标。

当模型不支持 `response_format` 时会自动重试普通 JSON 提示。Compiler 会参考当前目标、近期任务和近期真实对话；如果分类请求失败或返回无效 JSON，本次运行会明确失败且不会把新消息静默写入旧目标。Agent 最终只接收当前目标、相关任务、当前项目画像、少量近期对话、相关长期记忆和当前项目可用的 Skill。

任务先经过确定性复杂度路由：简单问答、状态读取和单步导出采用直接模式，只调用 Executor；代码库修改、调试、审核、复杂文档和分析任务进入计划模式。涉及认证、权限、多租户、数据库、架构、安全、部署和 Agent 内核等高影响区域的新增或改造也会强制进入计划模式。计划模式由同一个已配置模型依次承担 Planner、Executor、Reviewer 三个角色。Planner 生成结构化步骤、依赖和验收标准后，内核 PlanLedger 把步骤转换为 `pending / in_progress / completed / blocked / skipped` 状态；依赖环会被确定性消解，Executor 只能更新当前活动步骤，完成时必须提交证据摘要，跳过必须说明原因，步骤状态会在任务结束前实时持久化。Reviewer 同时核对计划账本证据、逐步骤覆盖、工具结果、写入文件快照与 Git 证据；模型自行声称 `covered` 不能代替账本证据，只有退出码为 0 的真实测试命令才能支持“测试通过”。返工最多一次，审核故障降级为 `inconclusive` 并保留 Executor 结果。

模型设置支持两种 OpenAI 兼容接入方式：`API Key` 模式需要服务地址、模型名和密钥；`内网服务（免密）`模式只需要服务地址和模型名，并且不会发送 `Authorization` 请求头。服务地址填写到兼容接口根路径（例如 `http://192.168.1.20:8000/v1`），罗佳自动请求 `/chat/completions`。旧配置默认保持 API Key 模式。

### Windows 7 SP1 x64 特别兼容版

Win7 使用独立的 `npm run package:windows7` 构建链，不降低或替换 Windows 10/11 主安装包的运行时。兼容包固定使用 Node.js 12.22.12、Python 3.8.5 和 Git for Windows 2.46.2，并在打包副本中转译 Core、注入缺失平台 API；主源码和现代安装包不加载这些兼容代码。Win7 已停止安全支持，因此该版本仅用于确实无法升级的隔离内网设备，不作为默认发行版。

兼容安装包要求 Windows 7 SP1 x64，并随包校验和安装 `KB4490628`（服务堆栈）、`KB4474419`（SHA-2）与 `KB3118401`（Universal C Runtime）。首次补齐系统更新后应重启一次。应用安装在 `%ProgramFiles%\Rodya-Win7`，配置和项目元数据仍按登录用户隔离保存。安装包不会捆绑第三方浏览器；Win7 建议另行部署 Supermium。启动器会在 Win7 上优先查找当前用户或 Program Files 中的 Supermium，再回退到系统默认浏览器。也可在 `%APPDATA%\Dashou\dashou.env` 中通过 `DASHOU_BROWSER=C:\浏览器\chrome.exe` 指定浏览器。

Win7 的 Oracle 能力使用 `node-oracledb 5.5.0` Thick 模式。安装包不再分发 Oracle 客户端；管理员需要另行安装有合法授权且与系统匹配的 Oracle Instant Client，并在 `%APPDATA%\Dashou\dashou.env` 中设置 `DASHOU_ORACLE_CLIENT_DIR=C:\路径\instantclient`。未安装客户端时，代码、文档、Skill、Git 等其他功能仍可使用，但 Oracle 连接测试和查询会失败。

右上角“运行诊断”可查看当前目标、任务、模型、Memory、Skill，以及每次运行的编译决策、模型轮次、工具调用和状态。结构化日志保存在 `~/.dashou/runtime-events.jsonl`，单文件达到 5 MB 时自动轮转。API Key、认证信息、文件正文、命令输出和 Skill 正文会被脱敏或仅记录长度。

在“设置 → 模型 → 运行预算”中可以保存模型上下文上限（默认 256000 tokens，范围 16000–2000000）和模型请求超时（默认 600 秒，范围 30–3600 秒）。上下文值应按服务端实际容量填写，不会改变模型本身的容量；Agent 按实际工具 Schema 大小和输出预留量计算输入预算，Reviewer 的证据预算也跟随此配置缩小。若核心指令、当前输入或最近工具反馈无法安全放入预算，会明确提示，不会静默丢失工具反馈后继续执行。

请求超时覆盖完整响应（包括响应头之后的 JSON 正文或 SSE 流），用户取消仍可中断请求。未显式保存统一超时时，仍支持旧环境变量 `DASHOU_COMPILER_TIMEOUT_MS`、`DASHOU_ROLE_TIMEOUT_MS`、`DASHOU_AGENT_TIMEOUT_MS`。Planner 超时或 JSON 修复仍失败时使用内核简化计划继续，并记录降级原因；这不会跳过工具安全审核、用户询问或 Reviewer 验收。所有中途内核 system 提醒会合并到首条 system 消息，以兼容严格要求 system 置顶的服务。

明确的短继续指令走 Context Compiler 快路径；不支持可选请求字段的模型服务会有限次兼容重试，成功后记住能力结果。Reviewer 输入默认最多约 48k Token，并优先保留失败命令、文件修改、Git diff 和验收证据；可通过 `DASHOU_REVIEW_CONTEXT_TOKENS` 调整，但不超过模型上下文设置允许的预算。旧工具交互会确定性压缩，文档写入只返回状态摘要，多个明确标记为并行安全的只读工具可在同轮并发执行。

工具轮次采用软检查点：默认每 20 个工具轮提醒模型重新检查目标、进度和证据，但不会停止任务；默认保险总上限为 200 轮。连续失败、连续完全相同的工具调用或超过最长运行时间时才会暂停，并把任务标记为 `blocked` 以便后续继续。以上预算都可以在“Agent 设置”中调整。

运行核心自动测试：

```powershell
npm test
```

## Phase 0 能力

- 用户手动添加一个项目根目录和多个数据/文档/共享目录。
- 每个根目录由 Node.js Core 持久化；项目根目录可读写，附加资源目录只读。
- 目录列举、文本文件预览、文本搜索。
- 路径穿越、未知根目录、软链接越界和无会话请求均由 Core 拒绝。

后续计划见 [总体路线](./docs/coding-agent-roadmap.md) 与 [Phase 0 计划](./docs/phase-0-workspace-runtime-plan.md)。

## 受保护安装包

Windows、Windows 7 与麒麟安装包默认使用受保护发行构建：核心一方 JavaScript 会在暂存目录内混淆，Python 文档辅助程序编译为字节码，麒麟构建不再默认生成源码包。开发仓库本身不受影响。保护范围、构建方法与边界见 [受保护发行构建](./docs/protected-distribution.md)。
