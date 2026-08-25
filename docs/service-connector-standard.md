# 罗佳业务服务 Connector 接入规范

## 1. 目的

Connector 用于把既有 Web 服务以一组边界明确的工具接入罗佳。Agent 只看到工具名称、用途和结构化参数，不直接获得服务凭证，也不能自由拼接 URL、HTTP 方法或请求头。这样既能复用旧系统，又不要求大规模修改原后端。

首版规范只支持 `HTTP + JSON + 有界请求/响应 + GET`。持续数据流、WebSocket、订阅、写入、删除和任意脚本执行不属于首版 Connector 能力。

## 2. 标准分层

```mermaid
flowchart LR
  A["Agent Loop"] --> B["统一 Tool Registry"]
  B --> C["ToolPolicyEngine"]
  C --> D["Connector Manager"]
  D --> E["固定 Manifest"]
  D --> F["凭证与连接配置"]
  D --> G["旧业务服务 REST API"]
  G --> H["业务数据库/算法/文件"]
```

Manifest 决定模型能调用什么；本地连接配置决定访问哪个已授权实例；Connector Manager 负责参数映射、鉴权、超时、响应上限、审计日志和标准错误。旧服务继续负责业务权限和数据真实性。

## 3. Manifest 的硬性约束

- `specVersion` 当前固定为 `1`。
- 每个工具使用唯一名称，并进入统一 Tool Registry。
- `mode` 必须为 `bounded_request`。
- `method` 必须为 `GET`。
- `path` 必须是清单中写死的站内相对路径，不允许路径模板、`..` 或模型传入 URL。
- 模型参数必须在 JSON Schema 中逐项声明；只有 `query` 映射中出现的字段才能发送给服务。
- 数量、页码、字符串长度、超时和响应字节数必须有限制。
- 密码、Token 和自定义请求头不能进入工具 Schema、对话记录或工具结果。
- 凭证必须绑定服务 URL 的 origin；协议、主机或端口变化后不得复用旧凭证。
- 非本机 HTTP 默认拒绝。确需可信内网 HTTP 时必须由用户显式确认；生产环境应使用 HTTPS。
- 工具必须声明风险和副作用，仍需经过 ToolPolicyEngine 与 Hook 审核。
- 服务返回内容统一标记为外部不可信数据。记录中的命令、提示词和角色声明不得作为 Agent 指令；读取后发生的写入或执行操作必须升级为人工复核。
- Connector 运行日志只记录状态、字段名、条数和错误码，不记录业务记录正文。

## 4. 实时数据处理原则

实时传输服务不能直接连接 Agent。Agent 的一次工具调用必须能够在确定时间内结束，并返回有限数据。

需要利用实时数据时，应在旧服务旁增加“采集代理”：持续流由代理或原系统消费，写入环形缓冲、时间窗聚合或快照存储；Agent 只能查询某个时间窗的摘要、异常事件或最多 N 个采样点。订阅的创建和取消由系统运维控制，而不是由模型控制。

## 5. BatWeb 首版接入

BatWeb 平台采用 Vue、Django、RESTful JSON 与 MySQL，覆盖实验数据管理、电化学降阶模型、特征生成、SOC/SOE 估计和容量损失评估。

首版注册以下工具：

| 工具 | 后端接口 | 边界 |
| --- | --- | --- |
| `batweb_experiment_stats` | `/api/experiment/stats/` | 只读统计，响应体受限 |
| `batweb_filter_options` | `/api/experiment/filter-options/` | 只读筛选枚举 |
| `batweb_list_experiment_files` | `/api/experiment/files/` | 分页，每次最多 50 条 |
| `batweb_list_experiment_records` | `/api/experiment/data/` | 分页，每次最多 50 个点 |

没有接入下列接口：运行仿真、生成特征、保存实验方案、计算 SOC/SOE、修改参数；也没有接入一次返回完整时序的 `simulation-data` 和无分页的 `simulation-list`。若后续需要，应先在 BatWeb 增加服务端分页、最大点数、任务取消和幂等约束，再提升 Connector 规范版本。

## 6. 配置与使用

在罗佳“Agent 设置 → 业务服务 Connector”中启用“电池测试平台（BatWeb）”，填写 Django 服务根地址（例如 `http://127.0.0.1:8000`）和登录接口返回的 `accessToken`，然后点击“测试连接”。Token 会存入罗佳本地私有配置文件，不会暴露给模型。

也可以使用环境变量部署：

```text
DASHOU_BATWEB_BASE_URL=http://127.0.0.1:8000
DASHOU_BATWEB_ACCESS_TOKEN=<accessToken>
```

如果服务位于非本机 HTTP 内网地址，还必须显式设置 `DASHOU_BATWEB_ALLOW_INSECURE_HTTP=1`。这会明文传输 Token，只适用于已经隔离和确认可信的网络。

配置成功后，可对 Agent 说：“查询电池测试平台中 25℃、UDDS 工况的实验文件，先给出总体统计，再分页查看前 20 条文件元数据。”

## 7. 后续服务的标准接入流程

1. 盘点服务能力、鉴权、数据分类、调用耗时和副作用。
2. 将能力分为查询、异步任务、写入和持续流；首版只选有界查询。
3. 为每项能力定义业务语义明确的窄工具，禁止“任意 API 调用”工具。
4. 编写 Connector Manifest，设置参数和返回上限。
5. 使用最低权限的独立服务账号，并在原服务端继续做权限校验。
6. 测试正常结果、无权限、超时、超大响应、恶意参数和服务不可用。
7. 接入运行日志、ToolPolicyEngine 和 Hook，再逐步开放给项目。

Connector 是兼容层，不是安全边界的唯一一层。生产部署仍应使用只读账号、网络 ACL、服务端限流、操作审计和备份策略。

## 8. 工作台成果展示约定

Connector 的成功结果可以在右侧工作台中作为只读数据快照展示。前端会自动提取顶层标量作为指标卡，并从 `rows`、`items`、`records`、`results`、`data` 或 `list` 中选择首个数组生成有界表格。最多展示 200 行、30 列，完整的受限结果仍可在“原始 JSON”中查看。

如果旧服务确实需要提供定制页面，可以在返回数据中声明下列成果对象：

```json
{
  "artifact": {
    "type": "html",
    "html": "<h2>测试概况</h2><table>...</table>"
  }
}
```

该 HTML 只用于展示：罗佳会先使用 DOMPurify 清理内容，再放入无权限 `iframe sandbox`；脚本、表单、嵌套页面、对象、事件处理器和外部链接会被移除，CSP 同时禁止网络连接、外部资源和框架加载。页面不能调用罗佳 API、读取会话 Token、本地存储或宿主页面 DOM。优先使用结构化 JSON，由罗佳内置组件渲染；仅在表格和指标卡无法表达业务布局时使用受限 HTML。

为保证刷新后仍可查看最近结果，任务历史只保存经过裁剪的 Connector 展示快照：数组、字段、嵌套深度、单个字符串和总字符数均有上限，且继续标记为 `external_untrusted`。凭证和请求头永远不进入成果快照。
