# 环境说明

- Node.js：Rodya 主版本要求 Node.js 24 或更高。
- Python：仅 `run.py` 启动器需要 Python 3.8+；核心不依赖第三方 Python 包。
- 运行时第三方依赖：无，核心仅使用 Node.js 标准库。
- 支持系统：Windows 7 兼容包使用随包运行时；Windows 10/11 与麒麟/Ubuntu 使用各自安装包运行时。

图谱是普通 UTF-8 JSON 文件，适合离线和内网环境，不要求 Neo4j、向量数据库或 Embedding 模型。
