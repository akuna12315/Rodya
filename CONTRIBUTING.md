# 参与贡献

感谢你愿意改进罗佳。项目目前处于 Beta 阶段，优先接受能够提高可靠性、安全性、跨平台兼容性和中文技术文档质量的修改。

## 开发环境

- Node.js 24 或更高版本
- npm（随 Node.js 提供）
- 可选：Python 3.8 或更高版本，用于 Word 读取和导出
- 可选：Git，用于 Git 工作流功能
- Linux 沙箱模式需要 Bubblewrap（`bwrap`）

```powershell
git clone https://github.com/akuna12315/Rodya.git
cd dashou
npm install
python -m pip install -r services/requirements-docx.txt
npm test
npm start
```

只开发前端时可以运行 `npm run dev`，但 Vite 开发服务器不会代替 Node.js Core。

## 修改原则

1. 不绕过工作区根目录、ToolPolicyEngine、审批或沙箱边界。
2. 新工具必须通过统一 Tool Registry 注册，声明参数 Schema、能力、风险、默认决策、副作用和结果压缩方式。
3. 外部服务凭证不得进入模型上下文、工具 Schema、普通日志或前端持久化历史。
4. 数据库能力默认只读，不接受任意 SQL，不把工具层检查当作数据库权限控制的替代品。
5. 行为变化需要自动测试；修复缺陷时应先增加能够复现问题的测试。
6. 保持 Node.js Core 与浏览器 UI 解耦，不把核心文件权限交回浏览器运行时。

## 提交前检查

```powershell
npm test
npm run build
npm audit --omit=dev
```

当前 `exceljs` 依赖链可能报告一个来自 `uuid` 的中危公告。请阅读 [`SECURITY.md`](./SECURITY.md) 中的已知风险说明，不要为了消除审计输出而提交未经 Win7/Node 12 兼容测试的依赖强制覆盖。

还需要确认：

- 没有提交 API Key、数据库口令、访问令牌、私钥、真实测试数据或本地用户目录；
- 没有提交 `node_modules`、`dist`、`release`、`.dashou`、运行日志或临时 Office 文件；
- Windows 和 Linux 脚本的行尾没有被意外转换；
- README、部署文档和用户可见错误提示已同步更新。

## 提交与合并请求

- 一个提交尽量只解决一个问题，提交信息建议使用 `feat:`、`fix:`、`docs:`、`test:`、`refactor:` 或 `build:` 前缀。
- 合并请求应说明问题、方案、安全影响、验证方法和兼容性影响。
- 涉及 ToolPolicyEngine、命令执行、路径边界、凭证、数据库、Hook、安装脚本或自动更新的修改，请在标题或说明中明确标注安全相关。

提交贡献即表示你同意按照项目的 Apache-2.0 许可证提供该贡献。
