# Rodya Evidence Graph 示例

这是 Rodya 的通用动态证据推理扩展。它从 Markdown、CSV、JSON 和 JSONL 中确定性抽取实体与关系，保留有效期、来源定位和置信度，并支持多跳问答、时态计费、增量合并及普通文本检索对照。

## 快速运行

```bash
python run.py build --data /path/to/materials --graph outputs/evidence-graph.json
python run.py validate --graph outputs/evidence-graph.json
python run.py answer --graph outputs/evidence-graph.json --question "某客户本月应付多少？"
python run.py baseline --data /path/to/materials --question "某客户本月应付多少？"
python run.py update --data /path/to/new-materials --graph outputs/evidence-graph.json
```

也可直接运行 `node extensions/evidence-graph/cli.cjs ...`。`run.py` 不含业务逻辑，只提供题目要求的统一 Python 入口。

## 在 Rodya 中使用

把资料目录添加为“数据”根，把交付目录添加为“项目”根，启用 `graphrag-engineer` Skill。对 Rodya 说“从数据目录构建证据图，校验后回答 questions_public.json 中的问题，并给出普通检索对照”，它会调用统一注册的四个工具。

## 设计边界

- 数据根只读，产物只写当前项目。
- 稳定实体/关系 ID 使重复更新保持幂等。
- 同一事实可保留多个来源；不同来源的冲突不会静默覆盖。
- 规则计算由代码完成，语言模型不负责心算金额。
- 无法由证据确定的金额不会补写为零。

当前解析器面向小型、可审计材料包；生产环境可在保持图 Schema 和 Tool API 不变的前提下增加 DOCX/XLSX 适配器或外部图数据库后端。
