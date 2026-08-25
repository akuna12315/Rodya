# 罗佳 Beta：Windows 安装与打包说明

## 1. 支持范围

- Windows 10/11 x64
- 当前用户安装，不需要管理员权限
- 浏览器作为界面，本地 Node.js Core 只监听 `127.0.0.1:3210`
- 安装包内置 Node.js、Git for Windows、Python 和 DOCX 导出依赖
- 不要求目标机预装 Node.js、npm、Git、Python 或 Microsoft Word

默认程序目录为 `%LOCALAPPDATA%\Programs\Dashou`。用户数据、模型设置和 API Key 不放在
程序目录，因此升级或卸载程序不会删除：

- 配置：`%APPDATA%\Dashou\dashou.env`
- 项目、对话、Memory、Skill、文档和运行日志：`%LOCALAPPDATA%\Dashou\Data`
- Core 日志与 PID：`%LOCALAPPDATA%\Dashou`

## 2. 安装

双击以下文件并按向导安装：

```text
dashou-coding-agent-0.1.0-beta.3-windows-x64-setup.exe
```

安装向导可以选择创建桌面快捷方式和登录 Windows 时自动启动。安装完成后点击“罗佳”，
程序会在后台启动 Core 并使用默认浏览器打开界面。

启动控制器使用独占锁避免登录自启动和用户点击同时创建两个 Core。停止、升级和卸载会
先通过本地会话认证的 shutdown API 请求 Core 保存状态、结束命令子进程并退出；只有
优雅退出超时后才会按已验证的 Core PID 强制终止。安装器无法停止旧 Core 时会中止覆盖。

当前 Beta 安装包尚未使用代码签名证书。Windows SmartScreen 可能显示“未知发布者”；
正式发布前应使用组织的 Authenticode 代码签名证书签署安装程序。

## 3. 管理命令

在程序安装目录运行：

```powershell
.\dashou.cmd status
.\dashou.cmd open
.\dashou.cmd restart
.\dashou.cmd stop
.\dashou.cmd logs
.\dashou.cmd doctor
.\dashou.cmd acceptance
```

`doctor` 会检查内置 Node.js、Git、Python、Word 导出依赖、用户配置和 Core API。

## 4. 升级与卸载

新版本可以直接覆盖安装。安装器会先停止旧 Core，再替换程序文件；用户数据目录不会被
覆盖。通过 Windows“设置 → 应用”卸载时也只删除程序、快捷方式和自启动项，保留用户
数据，便于重新安装或继续开发。

如果确认不再需要历史项目和对话，可以在卸载后手动删除：

```text
%APPDATA%\Dashou
%LOCALAPPDATA%\Dashou
```

## 5. 在开发机打包

安装 Inno Setup 6：

```powershell
winget install --id JRSoftware.InnoSetup --exact --scope user
```

执行：

```powershell
npm ci
npm test
npm run package:windows
```

产物及 SHA-256 文件生成到 `release/`。打包脚本默认下载并校验固定版本的 Node.js、
MinGit、Python embeddable package 和 DOCX wheels，并缓存到
`.cache/windows-runtime/`。

每个包的 `MANIFEST.json` 会记录不可变构建 ID、源码 Git commit、应用目录哈希和所有
内置运行时哈希。发布同一源码的修复包时仍应提升 `package.json` 版本，不能覆盖已有
版本号的公开产物。

完全离线构建时可设置：

```powershell
$env:DASHOU_OFFLINE = '1'
$env:DASHOU_WINDOWS_NODE_ARCHIVE = 'D:\offline\node-v24.18.0-win-x64.zip'
$env:DASHOU_WINDOWS_GIT_ARCHIVE = 'D:\offline\MinGit-2.55.0.3-64-bit.zip'
$env:DASHOU_WINDOWS_PYTHON_ARCHIVE = 'D:\offline\python-3.11.9-embeddable-amd64.zip'
npm run package:windows
```

开发机已有合适运行时时，也可以使用构建覆盖项：

```powershell
$env:DASHOU_WINDOWS_NODE_EXE = (Get-Command node).Source
$env:DASHOU_WINDOWS_NODE_LICENSE = 'D:\offline\node-LICENSE'
$env:DASHOU_WINDOWS_GIT_DIR = 'D:\Git'
npm run package:windows
```

这些覆盖项只影响构建输入，最终安装包仍然自包含。

正式发布构建应使用 Windows 证书存储中的代码签名证书：

```powershell
$env:DASHOU_REQUIRE_SIGNING = '1'
$env:DASHOU_WINDOWS_CERT_THUMBPRINT = '<证书 SHA-1 指纹>'
$env:DASHOU_WINDOWS_TIMESTAMP_URL = 'http://timestamp.digicert.com'
npm run package:windows
```

打包脚本会调用 Windows SDK `signtool.exe` 完成 SHA-256 签名、时间戳和签名验证；缺少
证书或验证失败时，正式构建直接失败。

## 6. 当前验收结果

- 安装器静默安装和卸载均返回成功。
- 卸载后程序目录已删除，用户数据仍然保留。
- 内置 Node.js、Git、Python 和 Core API 诊断全部通过。
- 使用内置 Python 3.11.9、`python-docx 1.1.2` 和 `lxml 6.1.1` 成功导出中文
  技术报告 DOCX，并验证标题、章节和中文正文。
