# Word 模板与导出指南

罗佳使用普通 `.docx` 作为模板，并用 `python-docx` 在本地生成 Word 文件。生成过程不调用 Microsoft Word，因此可以在 Windows、Ubuntu 和麒麟系统上使用；系统只需具备 Python 3 和项目声明的导出依赖。Markdown 是文档状态的内部源格式，不是最终写作风格：Agent 会在创建阶段确定 `writingProfile`，默认从第一段开始按正式中文技术报告体例写作。

## 1. 直接使用内置模板

1. 让 Agent 完成文档的全部章节并执行三项审校，然后定稿。
2. 打开对话页右上角的“文档”。
3. 选中已定稿文档，点击“导出 Word”。
4. 选择“标准技术报告”，填写当前项目内的输出路径并导出。

标准模板使用 A4 页面，正文两端对齐、两字符首行缩进、1.5 倍行距。技术报告和技术方案会依据大纲层级自动生成章节编号。为了保持报告感，正文应以完整论述段落为主，仅在真实并列项、步骤、验收项和结构化数据处使用列表或表格。

Agent 也可以调用 `list_document_templates` 查看模板，再调用 `export_document_word` 完成同样操作。

## 2. 制作自己的模板

可以先复制 [`standard-technical-report.docx`](../templates/standard-technical-report.docx)，再用 Word、WPS 或兼容的 Office 编辑器调整：

- 页面大小、页边距与分节；
- `Normal`、`Heading 1` 至 `Heading 4`、`List Bullet`、`List Number`、`Quote`、`Caption` 等样式；
- 页眉、页脚、页码、Logo 和固定表格；
- 封面和正文插入位置。

模板使用以下文本槽位：

| 槽位 | 含义 | 是否必需 |
|---|---|---|
| `{{content}}` | 正文插入位置 | 是 |
| `{{document_title}}` | 文档标题 | 否 |
| `{{subtitle}}` | 副标题 | 否 |
| `{{author}}` | 导出时填写的作者 | 否 |
| `{{date}}` | 导出日期 | 否 |

每个槽位最好独占一个段落或单元格。`{{content}}` 必须位于文档正文中，不能只放在页眉、页脚、文本框或图片内。第一版不会解析 Word 文本框、SmartArt、域代码中的槽位。

## 3. 注册与作用域

在“文档 → Word 模板”中填写模板源文件路径并选择作用域：

- “当前项目”：只有这个项目能看到和使用；
- “所有项目”：作为全局模板供所有项目使用。

Core 会校验文件类型、大小和 `{{content}}` 槽位，然后把模板副本存入 `~/.dashou/document-templates/`。后续修改或删除源文件不会破坏已注册副本；若要更新格式，请重新添加新版本。

项目默认模板优先于全局默认模板。删除自定义模板不会删除任何已导出的 `.docx`，内置模板不能删除。

## 4. 内容转换范围

当前导出器支持：

- 多级标题、普通段落、粗体、斜体和行内代码；
- 有序列表、无序列表、引用和围栏代码块；
- Markdown 管道表格；
- 当前项目内的相对路径图片。

复杂的嵌套列表、跨行/跨列表格、脚注、公式、目录自动更新和交叉引用属于后续增强项。页码字段已写入文档；某些 Office 软件会在首次打开时刷新字段。

## 5. ReportSpec 复杂表格模板

规范化测试报告使用 [`templates/test-analysis-report-v1.docx`](../templates/test-analysis-report-v1.docx)。模板可以直接包含多级表头、纵向或横向合并单元格和固定列宽；罗佳不会重建这些表头，只填充字段和复制动态数据行。

- 普通字段使用 `{{field:test_object_id}}` 形式。
- 动态行中的任意单元格放置一次 `{{rows:judgement_summary}}` 作为行模板标记。
- 同一行使用 `{{row:judgement}}`、`{{row:count}}`、`{{row:ids}}` 等字段。
- 导出时罗佳按结构化事实复制模板行，保留该行的边框、底色、字体、对齐和单元格设置。
- 没有记录时生成“无本批次数据”，不允许模型补造表格内容。

ReportSpec 文档的配套模板由规范指定；调用 `export_document_word` 时可以省略 `templateId`。普通技术文档仍使用项目默认模板。

## 6. 运行依赖

```powershell
python -m pip install -r services/requirements-docx.txt
```

系统存在多个 Python 时，在启动 Core 前设置：

```powershell
$env:DASHOU_DOCX_PYTHON = 'D:\path\to\python.exe'
```

Word/WPS/LibreOffice 只用于人工编辑模板或查看生成结果，不是导出运行依赖。
