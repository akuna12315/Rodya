# Phase 0：Workspace Runtime 与 Local Web 安全桥接计划

**状态：** Planned

**日期：** 2026-07-14

**依赖：** 总体路线 [coding-agent-roadmap.md](./coding-agent-roadmap.md)。
**阶段目标：** 建立一个由用户定义、Node.js Core 强制执行的多根资源边界，使本地浏览器 UI 和后续 Agent 可以安全、结构化地读取项目文件。

---

## 1. 范围

本阶段只实现受限的 Node.js workspace runtime 与 Local Web 桥接契约，不实现 Agent 修改代码、终端执行、自动规划或 MCP。

本阶段交付：

- 用户创建、查看和移除资源根目录。
- 多根资源目录及其用途、权限的持久化。
- Node.js Core 路径解析、边界校验和结构化错误。
- 只读文件工具：列目录、读文件、文本搜索。
- loopback HTTP API / WebSocket 白名单与 Vue UI 调用封装。
- 为 Phase 1 的 Agent tool adapter 固化接口。

明确不在本阶段交付：

- 写文件、删除、重命名、补丁应用。
- 命令执行、终端输出、Git 操作。
- 临时放宽根目录边界或由模型自动发现根目录。

---

## 2. 安全模型

### 2.1 根目录由用户定义

用户从目录选择器选定目录。模型、浏览器 UI 和工具调用都不能直接传入一个未登记的绝对路径来获得访问权限。

每个资源根目录为：

```ts
type WorkspaceRoot = {
  id: string
  path: string              // Node.js Core 标准化后的绝对路径
  label: string
  kind: 'project' | 'data' | 'docs' | 'shared'
  permissions: Array<'read' | 'write' | 'execute' | 'git'>
  createdAt: string
}
```

规则：

- 至少一个 `project` 根目录；Phase 0 仅允许一个项目根目录。
- 可添加多个附加根目录，首期均只授予 `read`。
- 所有文件操作使用 `rootId + relativePath`，不接受工具层的绝对路径。
- 解析后路径必须仍在对应根目录内；任何路径穿越均返回 `PATH_OUTSIDE_ROOT`。
- 符号链接、junction 或 reparse point 解析后的真实路径也必须落在该根目录内；否则拒绝。

### 2.2 浏览器 UI 与 Node.js Core 边界

- Node `fs`、`child_process` 与工作区状态只驻留在 Node.js Core，绝不由浏览器 UI 直接访问。
- Core 默认仅监听 `127.0.0.1` / `::1` 的随机端口，不暴露局域网地址。
- Core 启动时生成一次性随机 session token，并仅使用系统默认浏览器打开带 token 的本地入口。
- API 和 WebSocket 均校验 session token 与允许的 `Origin`；CORS 默认拒绝其他来源，UI 使用严格 CSP。
- Core 是唯一能够读取磁盘、解析路径和执行权限判断的位置；所有 API 输入都必须重新校验。

---

## 3. Local Web API 契约

### 3.1 Workspace 管理

```ts
POST /api/v1/workspace/roots/project:choose
POST /api/v1/workspace/roots/additional:choose { kind }
GET  /api/v1/workspace/roots
DELETE /api/v1/workspace/roots/:rootId
```

`choose*` 通过跨平台目录选择机制创建根目录。首期可由 Core 启动系统目录选择器；若目标平台不可用，则 UI 请求用户粘贴目录并由 Core 验证。移除根目录只移除应用内授权记录，不删除用户文件。

### 3.2 只读操作

```ts
POST /api/v1/workspace/list-directory {
  rootId: string
  path?: string
  depth?: number
}

POST /api/v1/workspace/read-file {
  rootId: string
  path: string
  maxBytes?: number
}

POST /api/v1/workspace/search-text {
  rootId: string
  query: string
  path?: string
  maxResults?: number
}
```

建议统一结果包装，避免将 Node 或系统错误字符串直接当作产品接口：

```ts
type Result<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string; details?: unknown } }
```

最少错误代码：`ROOT_NOT_FOUND`、`PERMISSION_DENIED`、`PATH_OUTSIDE_ROOT`、`NOT_FOUND`、`NOT_A_FILE`、`NOT_A_DIRECTORY`、`BINARY_FILE`、`FILE_TOO_LARGE`、`INVALID_INPUT`、`INTERNAL_ERROR`。

---

## 4. 实现任务

### 4.1 数据与配置

- [ ] 定义 `WorkspaceRoot`、`Result<T>`、目录和搜索结果的共享类型/契约。
- [ ] 选择跨平台持久化位置：用户配置目录下的 JSON 或 settings store；不得放入浏览器 localStorage。
- [ ] 实现根目录增删查与应用重启后的恢复。
- [ ] 定义资源根目录变更事件，供浏览器 UI 刷新。

### 4.2 Node.js Core Workspace Runtime

- [ ] 实现跨平台目录选择器适配器和项目/附加根目录创建逻辑；提供手工路径验证回退。
- [ ] 实现 `resolveWorkspacePath(rootId, relativePath)`：输入校验、`path.resolve`、`path.relative`、真实路径校验。
- [ ] 限制单次 `readFile` 最大字节数并识别二进制文件；返回可截断标记。
- [ ] 实现可控深度、可忽略噪声目录的 `listDirectory`。
- [ ] 实现有结果数、文件大小和搜索范围上限的 `searchText`。
- [ ] 所有 API handler 返回 `Result<T>`，不直接抛出未处理错误。

### 4.3 Local Web API 与 Vue UI 接口

- [ ] 实现 `/api/v1` 路由、session token、Origin 校验、CORS 和 CSP。
- [ ] 增加 WebSocket 或 Server-Sent Events 契约，为后续命令/Agent 事件流做准备。
- [ ] 编写浏览器 UI 侧薄封装，统一处理 `Result<T>` 和用户可见错误。
- [ ] 禁止浏览器 UI 直接访问 Node、绕过 API 的绝对路径执行或伪造授权状态。

### 4.4 最小 UI

- [ ] 增加“打开项目”入口，显示当前项目根目录。
- [ ] 增加“附加资源目录”入口，选择 `data/docs/shared` 类型。
- [ ] 展示根目录标签、路径、权限，并可安全移除。
- [ ] 未选择项目根目录时，显示引导状态而不是让 Agent 假设当前目录。

### 4.5 验证与回归

- [ ] 单元测试：路径穿越（`..`）、绝对路径、空路径、未知 rootId。
- [ ] 单元测试：读权限缺失、文件不存在、目录当文件读取、超大/二进制文件。
- [ ] 集成测试：项目根目录 + 只读数据根目录，均可读取且不能越界。
- [ ] 手动验证：重启应用后根目录恢复；移除根目录后调用被拒绝。
- [ ] 构建验证：Node.js Core 和 Vue Local Web UI 均可启动，浏览器可打开受认证的本地入口。

---

## 5. 验收标准

Phase 0 完成需同时满足：

1. 用户能选择一个项目目录，并可额外添加至少一个只读数据目录。
2. 浏览器 UI 只能通过带 session token 的 loopback API 读取资源；Node.js Core 能拒绝未知根、越界路径和无读权限请求。
3. `listDirectory`、`readFile`、`searchText` 均返回结构化成功或错误结果，且输出大小可控。
4. 不存在可由模型或浏览器 UI 自行扩大目录访问范围的接口。
5. 资源目录配置重启后可恢复，移除记录不会影响真实用户文件。
6. Local Web UI 仍能加载现有聊天与 Agent 界面，且不因新增 workspace 能力失效。

---

## 6. 与后续阶段的接口

- **Phase 1：** 为 `list_files`、`read_file`、`search_text` Agent tools 直接复用本阶段 Local Web API 契约；工具 schema 中显式包含 `rootId`。
- **Phase 2：** 在同一 `WorkspaceRoot` 权限模型上新增 `write`，并将写操作接入 Diff/确认 UI。
- **Phase 3：** 命令默认使用 `project` 根目录为 `cwd`；附加根目录只能通过显式、授权的输入暴露给命令。
- **Phase 5：** Skill/MCP 能力必须通过相同权限模型访问本地根目录，不得绕过 Workspace Runtime。

---

## 7. 实施注意事项

- 现有 Electron 包装层不再作为本阶段依赖；不应把其 IPC channel 作为 Core 的接口契约。
- Windows 下需特别测试盘符、大小写、UNC 路径、junction 与 reparse point；Ubuntu/麒麟下需测试大小写敏感路径、符号链接与权限位。
- 初期不要用 `glob`/`grep` 命令作为权限实现；先在主进程中完成路径授权与范围限制，再按平台选择合适的搜索实现。
- 根目录只是文件访问边界；未来的命令执行、网络访问、MCP 外部动作仍需各自的授权与审计。
