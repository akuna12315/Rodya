# 罗佳 Beta：银河麒麟 V10 / 海光部署说明

## 1. 目标环境

- 操作系统：银河麒麟桌面操作系统 V10
- 处理器：海光，按 `x86_64`/AMD64 兼容架构部署
- 网络：支持完全内网运行；首次打包时由开发机下载并校验 Node.js 官方运行时
- 界面：系统浏览器
- Core：本机 Node.js 服务，只监听 `127.0.0.1`
- 命令沙箱：Bubblewrap（`bwrap`），隔离宿主用户目录、持久化写入范围和网络命名空间
- 数据边界：每次“添加目录”创建一个独立项目；一个项目可以继续添加多个授权根目录

运行包内置 Node.js 24 LTS Linux x64，不要求目标机安装 Node/npm，也不包含用户的
`.dashou` 数据、API Key 或项目内容。源码包用于继续开发，两者互相独立。

运行包和 DEB 都记录 `BUILD_ID`、源码 Git commit、应用哈希与运行时哈希。兼容安装器
先写入带构建 ID 的临时 release，全部验证后再原子切换 `current`，不会直接覆盖正在
运行的同版本目录。

## 2. 在 Windows 开发机打包

```powershell
npm ci
npm test
npm run package:kylin
```

产物位于 `release/`：

- `dashou-coding-agent_0.1.0~beta.3_amd64.deb`：麒麟原生一键安装包
- `dashou-0.1.0-beta.3-kylin-v10-hygon-x86_64.tar.gz`：离线运行与安装包
- `dashou-0.1.0-beta.3-source.tar.gz`：源码包
- 对应的 `.sha256`：完整性校验文件

后续在断网环境重新打包时，脚本会复用 `.cache/kylin-runtime/` 中已经校验过的
Node.js 运行时。也可以显式指定：

```powershell
$env:DASHOU_OFFLINE = "1"
$env:DASHOU_NODE_ARCHIVE = "D:\offline\node-v24.18.0-linux-x64.tar.xz"
$env:DASHOU_NODE_SHA256 = "<官方 SHA-256>"
npm run package:kylin
```

## 3. 一键安装（推荐）

把 `.deb` 复制到银河麒麟后双击，使用系统软件包安装器确认并输入一次管理员密码。
安装完成后，从开始菜单搜索并点击“罗佳”。第一次启动会自动创建当前用户的私有配置、
生成本地会话令牌、启用 systemd 用户服务并打开浏览器。

旧版 `~/.local/opt/dashou` 用户服务会在首次启动时自动迁移；已有项目、对话、模型设置、
目标、任务、Skill 和日志仍使用原来的用户数据目录，不会被覆盖。

也可以安装同一个包：

```bash
sha256sum -c "dashou-coding-agent_0.1.0~beta.3_amd64.deb.sha256"
sudo apt install "./dashou-coding-agent_0.1.0~beta.3_amd64.deb"
dashou open
```

程序安装在 `/opt/dashou`，用户数据仍位于用户主目录。卸载或升级软件包不会删除用户
数据。当前 Beta 包尚未使用组织证书签名，因此 KYSEC 警告模式可能显示一次来源确认；
正式内网发布时应使用部署单位的软件签名证书签名。

原生安装包会通过麒麟软件源补齐 Git 与 Bubblewrap；如果部署网完全断网，应先把麒麟 V10 对应的 Git、
Bubblewrap 及其系统依赖放入内网软件源。Node.js、前端资源和 Word 导出依赖已经包含在安装包中。

## 4. 开启虚拟机 SSH

当前 VMware NAT 地址为 `192.168.27.128`。在麒麟虚拟机的终端中执行：

```bash
sudo systemctl enable --now sshd
sudo systemctl status sshd --no-pager
```

如果提示没有 `sshd.service`，先用系统实际提供的包管理器安装：

```bash
sudo dnf install -y openssh-server
# 或：sudo yum install -y openssh-server
# Debian 系麒麟镜像则使用：sudo apt install -y openssh-server
```

如果防火墙已启用，还需要放行 SSH：

```bash
sudo firewall-cmd --permanent --add-service=ssh
sudo firewall-cmd --reload
```

确认 `ip addr` 显示的地址后，开发机应能执行：

```powershell
ssh <麒麟用户名>@192.168.27.128
```

## 5. 传输与离线安装（兼容方式）

如果开发机已把本项目的 `release` 目录注册成 VMware 共享目录
`DashouRelease`。安装了 `open-vm-tools` 的麒麟虚拟机通常可在
`/mnt/hgfs/DashouRelease` 直接访问；如果目录没有自动挂载，可执行：

```bash
sudo mkdir -p /mnt/hgfs
sudo vmhgfs-fuse .host:/ /mnt/hgfs -o allow_other
ls /mnt/hgfs/DashouRelease
```

也可以在 SSH 开启后从 Windows 传输：

```powershell
scp release\dashou-0.1.0-beta.3-kylin-v10-hygon-x86_64.tar.gz <麒麟用户名>@192.168.27.128:~/
scp release\dashou-0.1.0-beta.3-kylin-v10-hygon-x86_64.tar.gz.sha256 <麒麟用户名>@192.168.27.128:~/
```

在麒麟终端中：

```bash
sha256sum -c dashou-0.1.0-beta.3-kylin-v10-hygon-x86_64.tar.gz.sha256
tar -xzf dashou-0.1.0-beta.3-kylin-v10-hygon-x86_64.tar.gz
cd dashou-0.1.0-beta.3-kylin-v10-hygon-x86_64
kysec_set -n exectl -v original install.sh
bash install.sh
~/.local/bin/dashou doctor
~/.local/bin/dashou open
```

安装过程不需要 root 权限，默认位置如下：

- 程序：`~/.local/opt/dashou`
- 配置：`~/.config/dashou/dashou.env`
- 运行数据：`~/.local/share/dashou`
- 用户服务：`~/.config/systemd/user/dashou.service`

兼容安装方式要求系统已经安装 Git；缺少 Git 时安装器会明确停止，不再以“Git 工作流
不可用”的残缺状态通过验收。完全离线环境应先从麒麟内网软件源安装 Git。

配置文件权限为 `0600`，运行数据目录权限为 `0700`。Core 固定监听回环地址，
不会直接暴露给局域网。

银河麒麟的 KYSEC 会阻止标签为 `unknown` 的外来脚本和二进制。安装前只需给
`install.sh` 添加 `original` 标签；安装器会继续为内置 Node.js、管理脚本和 DOCX
导出脚本添加标签，不会关闭 KYSEC 或把整个目录加入白名单。

## 6. 运维命令

```bash
dashou status
dashou logs
dashou restart
dashou stop
dashou open
dashou doctor
dashou acceptance
```

如果桌面环境没有可用的 systemd 用户会话，控制脚本会自动使用当前用户的后台进程。

## 7. 模型与内网配置

可以在界面中保存模型设置，也可以编辑 `~/.config/dashou/dashou.env`：

```dotenv
DASHOU_LLM_BASE_URL=http://内网模型服务地址/v1
DASHOU_LLM_API_KEY=内网服务密钥
DASHOU_LLM_MODEL=模型名称
```

如果内网模型服务不需要认证，可以在界面选择“内网服务（免密）”，或者在环境文件中设置：

```bash
DASHOU_LLM_AUTH_MODE=intranet
DASHOU_LLM_BASE_URL=http://内网模型服务地址/v1
DASHOU_LLM_MODEL=模型名称
```

免密模式不会发送 `Authorization` 请求头。两种模式当前都要求服务端提供 OpenAI 兼容的 `/chat/completions` 接口。

修改环境文件后执行 `dashou restart`。不要把真实密钥写入源码包、部署文档或
systemd service 文件。

## 8. Word 导出与 Python 3.8

Coding Agent、文件读写、命令、Skill、记忆、上下文编译和 Git 工作流本身不依赖 Python；
DOCX 导出使用银河麒麟 V10 自带的 Python 3.8。安装包离线携带并校验以下依赖，不使用
系统 pip、不修改系统 Python，也不需要目标机访问 PyPI：

- `python-docx 1.1.2`
- `lxml 6.1.1`
- `typing-extensions 4.13.2`

私有依赖安装在罗佳程序目录的 `python-packages` 中，仅由 DOCX 导出进程通过
`PYTHONPATH` 使用。执行 `dashou doctor` 可以同时检查 Python 3.8 和以上离线依赖。

## 9. 源码持续开发

源码包可以解压到普通项目目录。目标机开发构建还需要与 `package-lock.json` 匹配的
Linux x64 npm 依赖；建议在内网设置 npm 镜像，或在同版本麒麟/海光联网构建机上执行
`npm ci` 后建立离线缓存。不要把 Windows 的 `node_modules` 复制到麒麟，因为 Vite
构建链包含平台相关二进制。

Core 本身只使用 Node.js 内置模块，前端已经构建后可以直接使用运行包内的 Node.js。

## 10. 验收清单

### Oracle 只读连接（可选）

安装包包含 `node-oracledb` Thin 驱动，不需要在麒麟主机安装 Oracle Client 或 Instant Client。管理员应为每个 Oracle 实例创建专用只读账号，只对允许的表和视图授予 `SELECT`，不得授予写入、DDL、存储过程执行或 DBA 权限。然后在“Agent 设置 → Oracle 只读数据库”中为各数据库添加唯一连接 ID，分别填写主机、端口、Service Name、账号、密码和 Schema 白名单并逐个测试。配置多个库后，Agent 的每次数据库工具调用必须显式选择连接 ID；缺少 ID 时 Core 会拒绝执行。完全内网部署还需保证麒麟主机到每个数据库监听端口的网络可达性。

1. `dashou doctor` 全部通过，Core 只监听 `127.0.0.1:3210`。
2. 添加项目目录后，文件与目录按“目录优先、名称排序”显示。
3. 在项目根目录内直接读取、写入和修改文件，不弹出逐文件审批。
4. 手动审核模式下，命令审批后 Agent 不停止，并能读到 stdout/stderr 后继续回复。
5. 自动模式下，ToolPolicyEngine 仍拒绝越权路径和高风险操作。
6. 沙箱模式下，项目内写入能够落盘，项目外写入不会出现在宿主机，且命令无法访问宿主用户目录或外部网络。
6. 中文文件名、终端输出、Markdown 历史和流式回复显示正常。
7. 重启服务后，项目、目标、任务、对话、Skill、Hook 和 Git 检查点能够恢复。
8. `SIGTERM`/停止服务时，Agent 启动的命令及子进程不会遗留。
