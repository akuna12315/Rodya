# ReportSpec 规范化测试报告指南

ReportSpec 用于处理“章节固定、表格复杂、部分表述必须逐字一致”的正式测试报告。它不替代测试分析 Skill：Skill 负责指导 Agent 如何盘点材料、查询数据和保留证据，ReportSpec 负责把已经核验的事实确定性编排为报告。

## 内置规范

当前内置 `test-analysis-v1` V2，结构来自标准测试报告、测试分析 Skill 和既有成品报告：概述、引用文件、测试阶段、测试状态及过程、覆盖性、统计与判读、测试设备及软件，共 7 章、29 个章节及子章节。V2 保留原规范 ID。

规范文件位于 [`report-specs/test-analysis-v1.json`](../report-specs/test-analysis-v1.json)，配套 Word 模板位于 [`templates/test-analysis-report-v1.docx`](../templates/test-analysis-report-v1.docx)。

## Agent 工作流程

1. 启用“测试分析报告”Skill，并通过专用只读工具读取 Excel、CSV、TSV、XML、Word 和 Oracle 数据。
2. 创建一个 Markdown 文档骨架。
3. 调用 `list_report_specs` 确认规范和配套模板。
4. 整理结构化事实并调用 `validate_report_facts`。必填信息包括测试对象编号、批次编号、起止时间、报告目的、引用来源和判定矩阵。
5. 每条判定、引用、异常、覆盖记录、指令、通电时段、测量数据、专项测试及设备/软件记录必须包含 `source`。缺少证据时校验失败。
6. 调用 `apply_report_spec`。内核自动生成 29 个章节、固定统计句、Markdown 表格、Word 模板字段和动态表格数据，同时同步判定矩阵。
7. 完成事实、一致性和风格检查后调用 `finalize_document`。
8. 调用 `export_document_word`；不传 `templateId` 时自动使用规范指定的模板。

## 修订原则

规范化文档不允许使用 `write_document_section` 或 `update_document_outline` 自由改写。这是为了防止模型在套用规范后改变固定表述、统计数字或章节结构。需要修订时，应修改结构化事实并重新调用 `apply_report_spec`。

## V2 事实模型

V2 不只保存“几张结果表”，而是把正式报告需要的业务事实分层保存：

- `metadata`：测试对象、批次、数据版本、时间基准与误差、执行单位、范围和环境。
- `process`、`governance`：初始状态、测试构型、执行顺序、数据采集、组织职责、质量、安全和文档控制。建议使用 `{ description, source }`，避免无法追溯的背景叙述。
- `subsystems`、`softwareRecords`、`qualityControls`：被测对象的子系统、软件和质量保障要素落实情况。
- `nonconformities`、`supplementalTests`：异常触发规则、事件、影响、处置、闭环状态和复测与原判定的关系。
- `coverage`、`commands`：计划—执行差异、偏离原因、后续安排以及指令—测试项映射。
- `powerPeriods`、`measurements`、`specialTests`：通电时段，按供电、数据采集、通信、控制、功能分类的测量和专项结果。
- `groundEquipment`、`groundSoftware`：设备校准、运行异常、数据影响和处置。
- `dataQualityIssues`、`openIssues`：重复、缺失、冲突等数据质量问题及后续责任事项。
- `sectionAnalyses`：按 `sectionKey` 补充“概述—主要发现—影响分析—建议”的证据化分析段。每个章节最多一条，必须提供 `source`；禁止写入 `6.1`，避免改写判定矩阵统计。
- `analysisMatrix`：全部分类计数和编号清单的单一事实来源。

除 `metadata` 中的基本标识外，各业务记录都应填写 `source`。V2 会检查不合格项明细与判定矩阵是否双向一致，也会检查测试及加电时段的时间顺序。

关键测量和专项测试通过 `subsystem` 分类，建议使用 `power`、`information`、`communication`、`control`、`functional`。未填写时内核会根据名称作保守归类；无法识别的记录保留在章节汇总中，不会静默丢弃。

## 示例

完整虚拟数据位于 [`examples/report-spec-demo/test-analysis-facts.json`](../examples/report-spec-demo/test-analysis-facts.json)。执行以下命令可以重复生成 Markdown 和 Word 示例：

```powershell
$env:DASHOU_DOCX_PYTHON = "python"
node scripts/build-report-spec-demo.cjs
```

生成结果位于 `examples/report-spec-demo/output/`。结构检查可以使用：

```powershell
python scripts/audit-report-spec-docx.py examples/report-spec-demo/output/test-analysis-report-demo.docx --expected-summary-rows 3
```

## 当前边界

- 内置规范目前覆盖通用测试分析报告；以后可以增加面向不同业务领域的 JSON 规范和编译器。
- 模板驱动动态行保留模板行的格式和既有合并表头，但动态行本身暂不根据内容执行新的跨行合并。
- 正文中的普通数据表仍由 Markdown 表格生成；模板中的关键复杂表格采用字段和动态行占位符填充。
- 规则可以阻止缺失证据、非法判定、重复编号和固定统计句漂移，但不能证明源材料本身真实，仍需 Reviewer 和人工复核。
