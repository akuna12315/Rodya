const VALID_SCOPES = new Set(['authorized_root', 'active_project', 'run'])
const VALID_POLICY_KINDS = new Set(['read', 'project_write', 'command'])
const VALID_POLICY_DECISIONS = new Set(['allow', 'require_approval', 'deny', 'dynamic'])
const VALID_RISKS = new Set(['low', 'medium', 'high', 'critical'])

function normalizePolicy(policy = {}) {
  const kind = policy.kind || 'read'
  const defaultDecision = policy.defaultDecision || (kind === 'command' ? 'dynamic' : 'allow')
  const baseRisk = policy.baseRisk || policy.risk || (kind === 'read' ? 'low' : 'medium')
  const defaultEffects = kind === 'read'
    ? ['filesystem.read']
    : kind === 'project_write'
      ? ['filesystem.write']
      : ['process.execute']
  return {
    ...policy,
    kind,
    risk: baseRisk,
    baseRisk,
    maxRisk: policy.maxRisk || baseRisk,
    defaultDecision,
    effects: [...new Set(Array.isArray(policy.effects) && policy.effects.length ? policy.effects : defaultEffects)]
  }
}

function compactDefault(_name, result) { return result }
function compactReadFile(_name, result) {
  if (!result?.ok || !result.data) return result
  const data = result.data
  const content = String(data.content || '')
  const preview = content.slice(0, 8_000)
  return { ok: true, data: { path: data.path, offset: Number(data.offset) || 0, nextOffset: data.nextOffset ?? null, totalChars: data.totalChars ?? content.length, returnedChars: data.returnedChars ?? content.length, truncated: Boolean(data.truncated || content.length > preview.length), size: data.size, preview } }
}
function compactDocx(_name, result) {
  if (!result?.ok || !result.data) return result
  const data = result.data
  const preview = (data.blocks || []).slice(0, 40).map(block => block.text).join('\n').slice(0, 8_000)
  return { ok: true, data: { path: data.path, size: data.size, offset: data.offset, nextOffset: data.nextOffset, totalChars: data.totalChars, returnedChars: data.returnedChars, truncated: data.truncated, preview } }
}
function compactList(limit) {
  return (_name, result) => result?.ok && Array.isArray(result.data) ? { ok: true, data: result.data.slice(0, limit) } : result
}
function compactSkill(_name, result) {
  if (!result?.ok || !result.data) return result
  return { ok: true, data: { name: result.data.name, scope: result.data.scope } }
}
function compactWriteFile(_name, result) {
  if (!result?.ok || !result.data) return result
  const data = result.data
  return { ok: true, data: { rootId: data.rootId, path: data.path, size: data.size, isNewFile: data.isNewFile, unchanged: data.unchanged, taskId: data.taskId } }
}
function compactCommand(_name, result) {
  if (!result?.ok || !result.data) return result
  const data = result.data
  return { ok: true, data: { id: data.id, rootId: data.rootId, command: data.command, risk: data.risk, policy: data.policy, requiresApproval: data.requiresApproval, status: data.status, exitCode: data.exitCode, output: String(data.output || '').slice(0, 2000), outputEncoding: data.outputEncoding, outputTruncated: data.outputTruncated, taskId: data.taskId } }
}
function compactCommandResults(_name, result) {
  if (!result?.ok || !Array.isArray(result.data)) return result
  return { ok: true, data: result.data.slice(0, 10).map(item => ({ ...item, output: String(item.output || '').slice(0, 2000) })) }
}
function compactDocument(_name, result) {
  if (!result?.ok || !result.data) return result
  return { ok: true, data: { ...result.data, sections: (result.data.sections || []).slice(0, 40).map(section => ({ ...section, ...(section.content ? { content: String(section.content).slice(0, 6000) } : {}) })) } }
}
function compactDocumentMutation(_name, result) {
  if (!result?.ok || !result.data) return result
  const data = result.data
  return { ok: true, data: {
    id: data.id || data.documentId, rootId: data.rootId, path: data.path, title: data.title,
    status: data.status, revision: data.revision, contentChars: data.contentChars,
    sectionCount: Array.isArray(data.sections) ? data.sections.length : data.sections,
    completedSections: Array.isArray(data.sections) ? data.sections.filter(item => item.status === 'completed').length : undefined,
    analysisReview: data.analysisReview ? { ok: data.analysisReview.ok, problems: (data.analysisReview.problems || []).slice(0, 5) } : undefined,
    reportReview: data.reportReview ? { ok: data.reportReview.ok, problems: (data.reportReview.problems || []).slice(0, 5) } : undefined,
    size: data.size, template: data.template ? { id: data.template.id, label: data.template.label } : undefined,
    taskId: data.taskId
  } }
}
function compactGitDiff(_name, result) {
  if (!result?.ok || !result.data) return result
  return { ok: true, data: { ...result.data, diff: String(result.data.diff || '').slice(0, 16_000) } }
}
function compactDatabase(_name, result) {
  if (!result?.ok || !result.data) return result
  const data = result.data
  if (Array.isArray(data.rows)) return { ok: true, data: { ...data, rows: data.rows.slice(0, 100) } }
  return result
}

function schemaContext(getRoots, context = {}) {
  const roots = getRoots()
  const rootIds = roots.map(root => root.id)
  const rootDescription = roots.map(root => `${root.id}: ${root.label} (${root.kind}, ${root.path})`).join('\n') || '当前没有已授权的资源目录。'
  const rootId = { type: 'string', enum: rootIds, description: `目标资源根目录 ID。可用根目录：\n${rootDescription}` }
  return {
    ...context,
    rootId,
    path: { type: 'string', description: '相对于 rootId 的路径；根目录使用空字符串。禁止绝对路径。' },
    activeProjectRoot: { ...rootId, enum: context.activeRootId ? [context.activeRootId] : [] }
  }
}

function definition(name, description, options = {}) {
  return {
    name,
    description,
    source: 'builtin',
    scope: options.scope || 'authorized_root',
    capabilities: options.capabilities || ['project-read'],
    policy: normalizePolicy(options.policy || { kind: 'read', risk: 'low' }),
    timeout: options.timeout || 'default',
    parallelSafe: options.parallelSafe === true,
    schema: options.schema,
    compactResult: options.compactResult || compactDefault,
    madeProgress: options.madeProgress || (result => Boolean(result?.ok)),
    available: options.available || (() => true)
  }
}

function builtinDefinitions() {
  const active = ctx => ctx.activeProjectRoot
  const oracleConnection = ctx => ({ type: 'string', enum: (ctx.oracleConnections || []).map(item => item.id), description: `Oracle 连接 ID。可用连接：${(ctx.oracleConnections || []).map(item => `${item.id}: ${item.label}`).join('；')}` })
  return [
    definition('list_files', '列出授权目录中的文件和子目录。', { parallelSafe: true, policy: { kind: 'read', risk: 'low', protectedReadPathArgument: 'path' }, schema: ctx => ({ type: 'object', properties: { rootId: ctx.rootId, path: ctx.path, depth: { type: 'integer', minimum: 0, maximum: 4 } }, required: ['rootId'] }), compactResult: compactList(80) }),
    definition('read_file', '分页读取授权范围内的文本文件；长文件必须按返回的 nextOffset 继续读取，不能假设首段代表完整文件。', { parallelSafe: true, policy: { kind: 'read', risk: 'low', sensitivePathArgument: 'path', protectedReadPathArgument: 'path' }, schema: ctx => ({ type: 'object', properties: { rootId: ctx.rootId, path: ctx.path, offset: { type: 'integer', minimum: 0, description: '字符偏移；首次为 0，后续使用上一段的 nextOffset。' }, maxChars: { type: 'integer', minimum: 1000, maximum: 8000, description: '本段最多返回的字符数，默认 8000。' } }, required: ['rootId', 'path'] }), compactResult: compactReadFile }),
    definition('search_text', '在授权目录内搜索文本。', { parallelSafe: true, policy: { kind: 'read', risk: 'low', protectedReadPathArgument: 'path' }, schema: ctx => ({ type: 'object', properties: { rootId: ctx.rootId, path: ctx.path, query: { type: 'string' }, maxResults: { type: 'integer', minimum: 1, maximum: 200 } }, required: ['rootId', 'query'] }), compactResult: compactList(20) }),
    definition('inspect_tabular_file', '检查授权目录中的 Excel (.xlsx)、CSV 或 TSV 文件，返回工作表、行列数和基本格式，不执行宏或公式。', { parallelSafe: true, capabilities: ['project-read', 'structured-data-read'], policy: { kind: 'read', risk: 'low', sensitivePathArgument: 'path', protectedReadPathArgument: 'path', effects: ['filesystem.read', 'structured_data.inspect'] }, schema: ctx => ({ type: 'object', properties: { rootId: ctx.rootId, path: ctx.path }, required: ['rootId', 'path'] }), compactResult: compactDatabase }),
    definition('read_tabular_data', '按工作表和表头行读取 Excel、CSV 或 TSV 的有限行结构化数据，并可生成字段缺失数、去重数和数值统计。不会执行宏、公式或外部链接。', { capabilities: ['project-read', 'structured-data-read'], policy: { kind: 'read', risk: 'medium', sensitivePathArgument: 'path', protectedReadPathArgument: 'path', effects: ['filesystem.read', 'structured_data.read'] }, schema: ctx => ({ type: 'object', properties: { rootId: ctx.rootId, path: ctx.path, sheet: { type: 'string' }, headerRow: { type: 'integer', minimum: 1, maximum: 1000 }, limit: { type: 'integer', minimum: 1, maximum: 5000 }, includeSummary: { type: 'boolean' }, summaryColumns: { type: 'array', maxItems: 50, items: { type: 'string' } } }, required: ['rootId', 'path'] }), compactResult: compactDatabase }),
    definition('read_docx', '读取授权范围内的 Word (.docx) 文档正文、表格和页眉页脚；不执行宏、公式或外部链接。按 nextOffset 分段读取长文档。', { parallelSafe: true, capabilities: ['project-read', 'document-read'], policy: { kind: 'read', risk: 'low', sensitivePathArgument: 'path', protectedReadPathArgument: 'path', effects: ['filesystem.read', 'structured_document.read'] }, schema: ctx => ({ type: 'object', properties: { rootId: ctx.rootId, path: ctx.path, maxChars: { type: 'integer', minimum: 1000, maximum: 100000, description: '本段最大字符数，默认 30000。' }, offset: { type: 'integer', minimum: 0, description: '从上次返回的 nextOffset 继续读取。' } }, required: ['rootId', 'path'] }), compactResult: compactDocx }),
    definition('read_xml_records', '安全解析授权目录中的 XML，拒绝 DOCTYPE/ENTITY，通过记录路径读取有限记录并可生成字段统计。', { capabilities: ['project-read', 'structured-data-read'], policy: { kind: 'read', risk: 'medium', sensitivePathArgument: 'path', protectedReadPathArgument: 'path', effects: ['filesystem.read', 'structured_data.read'] }, schema: ctx => ({ type: 'object', properties: { rootId: ctx.rootId, path: ctx.path, recordPath: { type: 'string', description: '以点分隔的记录数组路径，例如 report.tests.test。省略时返回根结构的有限扁平化结果。' }, limit: { type: 'integer', minimum: 1, maximum: 5000 }, includeSummary: { type: 'boolean' }, summaryColumns: { type: 'array', maxItems: 50, items: { type: 'string' } } }, required: ['rootId', 'path'] }), compactResult: compactDatabase }),
    definition('evidence_graph_build', '从已授权的数据目录确定性抽取实体、时态关系和来源定位，构建可追溯证据图并写入当前项目。不会修改数据源。', { scope: 'active_project', capabilities: ['project-read', 'structured-data-read', 'project-write', 'evidence-graph'], policy: { kind: 'project_write', risk: 'medium', protectedPathArgument: 'outputPath', effects: ['filesystem.read', 'filesystem.write', 'evidence_graph.build'] }, schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), dataRootId: ctx.rootId, outputPath: { type: 'string', description: '当前项目内的图谱 JSON 相对路径，默认 .rodya/evidence-graph.json。' } }, required: ['rootId', 'dataRootId'] }) }),
    definition('evidence_graph_update', '把新增授权资料增量合并到当前项目中的证据图；采用稳定 ID 去重并保留既有事实和来源。', { scope: 'active_project', capabilities: ['project-read', 'structured-data-read', 'project-write', 'evidence-graph'], policy: { kind: 'project_write', risk: 'medium', protectedPathArgument: 'graphPath', effects: ['filesystem.read', 'filesystem.write', 'evidence_graph.update'] }, schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), dataRootId: ctx.rootId, graphPath: { type: 'string', description: '当前项目内已有图谱 JSON 相对路径。' } }, required: ['rootId', 'dataRootId'] }) }),
    definition('evidence_graph_query', '基于当前项目中的证据图执行多跳、时态和计费规则查询；返回结论、证据定位和证据不足说明。', { scope: 'active_project', capabilities: ['project-read', 'evidence-graph'], parallelSafe: true, policy: { kind: 'read', risk: 'low', protectedReadPathArgument: 'graphPath', effects: ['filesystem.read', 'evidence_graph.query'] }, schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), graphPath: { type: 'string' }, question: { type: 'string', minLength: 1, maxLength: 10000 } }, required: ['rootId', 'question'] }), compactResult: compactDatabase }),
    definition('evidence_graph_validate', '校验证据图引用完整性、证据定位和关系数量，不修改图谱。', { scope: 'active_project', capabilities: ['project-read', 'evidence-graph'], parallelSafe: true, policy: { kind: 'read', risk: 'low', protectedReadPathArgument: 'graphPath', effects: ['filesystem.read', 'evidence_graph.validate'] }, schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), graphPath: { type: 'string' } }, required: ['rootId'] }) }),
    definition('write_file', '直接写入当前项目中的 UTF-8 文本文件，可创建新文件或覆盖现有文件；不需要用户逐文件批准。', { scope: 'active_project', capabilities: ['project-write'], policy: { kind: 'project_write', risk: 'medium', protectedPathArgument: 'path' }, schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), path: ctx.path, content: { type: 'string', description: '写入后的完整 UTF-8 文件内容。' } }, required: ['rootId', 'path', 'content'] }), compactResult: compactWriteFile, madeProgress: result => Boolean(result?.ok && !result.data?.unchanged) }),
    definition('propose_command', '为当前项目请求执行终端命令。根据当前审核模式由用户批准或自动执行；工具会等待命令结束，再把输出与退出码返回给你。', { scope: 'active_project', capabilities: ['terminal-execute'], policy: { kind: 'command', baseRisk: 'low', maxRisk: 'critical', defaultDecision: 'dynamic', evaluator: 'shell_command', effects: ['process.execute', 'filesystem.conditional', 'network.conditional'] }, timeout: 'run', schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), command: { type: 'string' } }, required: ['rootId', 'command'] }), compactResult: compactCommand, madeProgress: result => Boolean(result?.ok && result.data?.status === 'succeeded') }),
    definition('get_command_results', '读取当前项目近期命令的状态、输出和退出码。', { scope: 'run', schema: () => ({ type: 'object', properties: {}, required: [] }), compactResult: compactCommandResults }),
    definition('git_status', '读取当前项目的 Git 分支、工作区变更和罗佳检查点，不修改仓库。', { scope: 'active_project', capabilities: ['project-read', 'git-read'], schema: ctx => ({ type: 'object', properties: { rootId: active(ctx) }, required: ['rootId'] }) }),
    definition('git_diff', '读取当前项目未暂存或已暂存的 Git Diff，不修改仓库。', { scope: 'active_project', capabilities: ['project-read', 'git-read'], schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), staged: { type: 'boolean' }, path: { type: 'string', description: '可选的项目内相对路径。' } }, required: ['rootId'] }), compactResult: compactGitDiff }),
    definition('git_checkpoint', '把当前工作区保存为可恢复的罗佳 Git 检查点，不切换分支、不改变工作区。仓库必须已有初始提交。', { scope: 'active_project', capabilities: ['project-write', 'git-write'], policy: { kind: 'project_write', risk: 'high', defaultDecision: 'require_approval', reason: 'Git 检查点会读取整个工作区、创建内部索引并写入罗佳检查点引用；仓库配置的内容过滤器也可能参与处理。', effects: ['filesystem.read', 'git.refs.write', 'repository.filters.conditional'] }, schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), label: { type: 'string' } }, required: ['rootId', 'label'] }) }),
    definition('oracle_database_info', '读取指定 Oracle 连接的实例、服务、版本、当前用户和当前 Schema 信息。只读，不接受 SQL。', { scope: 'active_project', capabilities: ['database-metadata-read'], available: ctx => Boolean(ctx.oracleConfigured), policy: { kind: 'read', risk: 'low', effects: ['database.metadata.read', 'network.database'] }, schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), connectionId: oracleConnection(ctx) }, required: ['rootId', 'connectionId'] }), compactResult: compactDatabase }),
    definition('oracle_list_schemas', '列出指定 Oracle 连接白名单中可用的 Schema。只读，不接受 SQL。', { scope: 'active_project', capabilities: ['database-metadata-read'], available: ctx => Boolean(ctx.oracleConfigured), policy: { kind: 'read', risk: 'low', effects: ['database.metadata.read', 'network.database'] }, schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), connectionId: oracleConnection(ctx), pattern: { type: 'string', description: '可选的 Schema 名称片段，不含 SQL 通配表达式。' }, limit: { type: 'integer', minimum: 1, maximum: 1000 } }, required: ['rootId', 'connectionId'] }), compactResult: compactDatabase }),
    definition('oracle_list_objects', '列出指定 Oracle 连接和 Schema 中可见的表、视图或物化视图。只读，不接受 SQL。', { scope: 'active_project', capabilities: ['database-metadata-read'], available: ctx => Boolean(ctx.oracleConfigured), policy: { kind: 'read', risk: 'low', effects: ['database.metadata.read', 'network.database'] }, schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), connectionId: oracleConnection(ctx), schema: { type: 'string' }, pattern: { type: 'string' }, types: { type: 'array', maxItems: 3, items: { type: 'string', enum: ['TABLE', 'VIEW', 'MATERIALIZED VIEW'] } }, limit: { type: 'integer', minimum: 1, maximum: 1000 } }, required: ['rootId', 'connectionId', 'schema'] }), compactResult: compactDatabase }),
    definition('oracle_describe_object', '读取指定 Oracle 连接中表或视图的字段类型、注释、约束和索引。只读，不接受 SQL。', { scope: 'active_project', capabilities: ['database-metadata-read'], available: ctx => Boolean(ctx.oracleConfigured), policy: { kind: 'read', risk: 'low', effects: ['database.metadata.read', 'network.database'] }, schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), connectionId: oracleConnection(ctx), schema: { type: 'string' }, object: { type: 'string' } }, required: ['rootId', 'connectionId', 'schema', 'object'] }), compactResult: compactDatabase }),
    definition('oracle_query_rows', '从指定 Oracle 连接的表或视图查询有限行数据。只能使用结构化列、过滤和排序参数，不能提交任意 SQL、PL/SQL、写入、删除或 DDL。', { scope: 'active_project', capabilities: ['database-data-read'], available: ctx => Boolean(ctx.oracleConfigured), policy: { kind: 'read', risk: 'high', defaultDecision: 'require_approval', reason: '查询真实数据库记录可能暴露业务或个人数据，必须由用户确认。', effects: ['database.data.read', 'network.database'] }, timeout: 'default', schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), connectionId: oracleConnection(ctx), schema: { type: 'string' }, object: { type: 'string' }, columns: { type: 'array', maxItems: 100, items: { type: 'string' } }, filters: { type: 'array', maxItems: 20, items: { type: 'object', properties: { column: { type: 'string' }, operator: { type: 'string', enum: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'like', 'in', 'is_null', 'is_not_null'] }, value: {}, valueType: { type: 'string', enum: ['auto', 'date', 'timestamp', 'timestamp_tz'], description: '日期时间条件必须显式选择对应类型并使用 ISO 8601。' } }, required: ['column', 'operator'] } }, orderBy: { type: 'array', maxItems: 10, items: { type: 'object', properties: { column: { type: 'string' }, direction: { type: 'string', enum: ['asc', 'desc'] } }, required: ['column'] } }, limit: { type: 'integer', minimum: 1, maximum: 1000 }, timeoutMs: { type: 'integer', minimum: 1000, maximum: 60000 } }, required: ['rootId', 'connectionId', 'schema', 'object'] }), compactResult: compactDatabase }),
    definition('oracle_aggregate_rows', '对指定 Oracle 连接的表或视图执行受控统计聚合，只允许 COUNT、MIN、MAX、AVG、SUM、有限分组和绑定变量过滤。', { scope: 'active_project', capabilities: ['database-data-read'], available: ctx => Boolean(ctx.oracleConfigured), policy: { kind: 'read', risk: 'high', defaultDecision: 'require_approval', reason: '统计查询仍会访问真实数据库记录，必须由用户确认。', effects: ['database.data.read', 'network.database'] }, schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), connectionId: oracleConnection(ctx), schema: { type: 'string' }, object: { type: 'string' }, groupBy: { type: 'array', maxItems: 10, items: { type: 'string' } }, aggregates: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'object', properties: { function: { type: 'string', enum: ['count', 'min', 'max', 'avg', 'sum'] }, column: { type: 'string' }, alias: { type: 'string' } }, required: ['function'] } }, filters: { type: 'array', maxItems: 20, items: { type: 'object', properties: { column: { type: 'string' }, operator: { type: 'string', enum: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'like', 'in', 'is_null', 'is_not_null'] }, value: {}, valueType: { type: 'string', enum: ['auto', 'date', 'timestamp', 'timestamp_tz'], description: '日期时间条件必须显式选择对应类型并使用 ISO 8601。' } }, required: ['column', 'operator'] } }, limit: { type: 'integer', minimum: 1, maximum: 1000 }, timeoutMs: { type: 'integer', minimum: 1000, maximum: 60000 } }, required: ['rootId', 'connectionId', 'schema', 'object', 'aggregates'] }), compactResult: compactDatabase }),
    definition('create_document', '在当前项目创建结构化文档计划和章节骨架。默认从第一段开始按正式中文技术报告体例写作，Markdown 仅作为可持续修订的内部源格式。', { scope: 'active_project', capabilities: ['project-write', 'document-write'], policy: { kind: 'project_write', risk: 'medium', protectedPathArgument: 'path' }, compactResult: compactDocumentMutation, schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), path: { type: 'string', description: '当前项目内的 .md 源文件相对路径。' }, title: { type: 'string' }, subtitle: { type: 'string' }, brief: { type: 'string', description: '文档目的、范围、已知材料、核心观点与需要核验的事项。' }, audience: { type: 'string' }, documentType: { type: 'string', enum: ['technical_report', 'technical_proposal', 'manual', 'general'], description: '默认 technical_report。只有用户明确要求方案、手册或其他体例时才改变。' }, writingRequirements: { type: 'string', description: '用户明确提出的语气、体例、引用或格式要求。' }, lengthMode: { type: 'string', enum: ['medium', 'long'] }, targetChars: { type: 'integer', minimum: 2000, maximum: 200000 }, outline: { type: 'array', minItems: 1, maxItems: 40, items: { type: 'object', properties: { title: { type: 'string' }, level: { type: 'integer', minimum: 2, maximum: 4 } }, required: ['title'] } } }, required: ['rootId', 'path', 'title', 'brief', 'lengthMode', 'outline'] }) }),
    definition('write_document_section', '按文档 writingProfile 写入或重写一个章节。技术报告应以完整、正式、可核验的论述段落为主；不要写成聊天回答、README、演示提纲或连续项目符号。', { scope: 'active_project', capabilities: ['project-write', 'document-write'], policy: { kind: 'project_write', risk: 'medium' }, compactResult: compactDocumentMutation, schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), documentId: { type: 'string' }, sectionId: { type: 'string' }, content: { type: 'string', description: '章节正文。不要重复章节标题；除真实并列项、步骤、表格或代码外，优先使用连贯段落。' } }, required: ['rootId', 'documentId', 'sectionId', 'content'] }) }),
    definition('update_document_outline', '根据用户反馈调整草稿文档的大纲，可重排、重命名、增加或删除章节。传入已有 sectionId 会保留该章节内容；省略 id 会创建新章节。', { scope: 'active_project', capabilities: ['project-write', 'document-write'], policy: { kind: 'project_write', risk: 'medium' }, compactResult: compactDocumentMutation, schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), documentId: { type: 'string' }, outline: { type: 'array', minItems: 1, maxItems: 40, items: { type: 'object', properties: { id: { type: 'string', description: '保留已有章节时传入原 sectionId；新章节省略。' }, title: { type: 'string' }, level: { type: 'integer', minimum: 2, maximum: 4 } }, required: ['title'] } } }, required: ['rootId', 'documentId', 'outline'] }) }),
    definition('reopen_document', '将已定稿文档重新打开为草稿并增加修订号，以便修改章节或大纲。草稿调用是幂等的。', { scope: 'active_project', capabilities: ['project-write', 'document-write'], policy: { kind: 'project_write', risk: 'medium' }, compactResult: compactDocumentMutation, schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), documentId: { type: 'string' } }, required: ['rootId', 'documentId'] }) }),
    definition('get_document', '读取当前项目中文档的进度、章节和可选章节内容。', { scope: 'active_project', capabilities: ['project-read', 'document-read'], schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), documentId: { type: 'string' }, sectionId: { type: 'string', description: '可选；仅返回指定章节内容，避免长文占满上下文。' } }, required: ['rootId', 'documentId'] }), compactResult: compactDocument }),
    definition('finalize_document', '在全部章节完成并经过事实、一致性、风格检查后定稿 Markdown 文档。', { scope: 'active_project', capabilities: ['project-write', 'document-write'], policy: { kind: 'project_write', risk: 'medium' }, compactResult: compactDocumentMutation, schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), documentId: { type: 'string' }, review: { type: 'object', properties: { factsChecked: { type: 'boolean' }, consistencyChecked: { type: 'boolean' }, styleChecked: { type: 'boolean' }, notes: { type: 'string' } }, required: ['factsChecked', 'consistencyChecked', 'styleChecked'] } }, required: ['rootId', 'documentId', 'review'] }) }),
    definition('list_document_templates', '列出当前项目可用的 Word 模板和默认模板。用户指定模板名称时，先调用本工具获得 templateId。', { scope: 'active_project', capabilities: ['document-read'], schema: ctx => ({ type: 'object', properties: { rootId: active(ctx) }, required: ['rootId'] }) }),
    definition('export_document_word', '将已定稿文档按已注册的 Word 模板导出为当前项目中的 .docx 文件。不依赖 Microsoft Word。省略 templateId 时使用项目默认模板。', { scope: 'active_project', capabilities: ['project-write', 'document-export'], policy: { kind: 'project_write', risk: 'medium', protectedPathArgument: 'path' }, compactResult: compactDocumentMutation, schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), documentId: { type: 'string' }, templateId: { type: 'string' }, path: { type: 'string', description: '当前项目内的 .docx 相对输出路径，父目录必须存在。' }, author: { type: 'string' }, date: { type: 'string' } }, required: ['rootId', 'documentId', 'path'] }) }),
    definition('request_user_input', '当关键需求不明确，或需要用户确认架构、技术路线、大纲等方向时暂停任务并询问用户。不要用于能从项目中查明的信息、可安全撤销的小决定或重复确认。调用后本轮会暂停，用户回答后继续原任务。', { scope: 'active_project', capabilities: ['interaction'], schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), kind: { type: 'string', enum: ['clarification', 'choice', 'review_checkpoint', 'authorization'] }, question: { type: 'string' }, context: { type: 'string', description: '简要说明为什么现在需要用户决定。' }, options: { type: 'array', maxItems: 5, items: { type: 'object', properties: { label: { type: 'string' }, value: { type: 'string' }, description: { type: 'string' } }, required: ['label', 'value'] } }, allowFreeText: { type: 'boolean' } }, required: ['rootId', 'kind', 'question'] }) }),
    definition('set_analysis_matrix', '提交测试判定矩阵，作为正文统计审核的单一事实来源。首批使用 replace，后续分批使用 upsert；定稿时内核核对固定统计句的总数、分类计数和编号清单。', { scope: 'active_project', capabilities: ['project-write', 'document-write'], policy: { kind: 'project_write', risk: 'medium' }, schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), documentId: { type: 'string', description: 'create_document 返回的文档 id，或当前项目内唯一的文档相对路径。' }, mode: { type: 'string', enum: ['replace', 'upsert'], description: '首批/重建使用 replace；后续批次或修订使用 upsert。默认 replace。' }, matrix: { type: 'array', minItems: 1, maxItems: 200, items: { type: 'object', properties: { id: { type: 'string', description: '判定行的唯一标识；重复或冲突记录也必须使用独立 id。' }, measuredValue: {}, lowerLimit: {}, upperLimit: {}, judgement: { type: 'string', enum: ['合格', '不合格', '数据缺失', '超出时间窗', '记录不一致', '重复记录', '无法判断', '待复核'] }, source: { type: 'string', description: '文件路径、工作表和来源行/记录号，必要时附数据库对象与过滤条件。' }, note: { type: 'string' } }, required: ['id', 'judgement'] } } }, required: ['rootId', 'documentId', 'matrix'] }) }),
    definition('list_report_specs', '列出内核提供的规范化报告结构、固定表述规则、表格和配套 Word 模板。', { scope: 'run', capabilities: ['document-read'], schema: () => ({ type: 'object', properties: {}, required: [] }) }),
    definition('validate_report_facts', '在写报告前校验详细 ReportSpec 事实：必填元数据、证据来源、唯一编号、合法判定、不合格明细与判定矩阵一致性、时间顺序。只校验，不修改文档。', { scope: 'active_project', capabilities: ['document-read'], policy: { kind: 'read', risk: 'low' }, schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), specId: { type: 'string', enum: ['test-analysis-v1'] }, facts: { type: 'object', description: '从文件和数据库证据整理出的详细报告事实。必含 metadata、references、analysisMatrix；尽量包含 process、governance、subsystems、softwareRecords、nonconformities、supplementalTests、qualityControls、coverage、commands、powerPeriods、measurements、specialTests、groundEquipment、groundSoftware、dataQualityIssues、openIssues、sectionAnalyses。业务记录必须带 source；测量和专项测试使用 subsystem=power/information/communication/control/functional；sectionAnalyses 使用 sectionKey/summary/findings/impact/recommendations/source，且不能指定6.1。' } }, required: ['rootId', 'specId', 'facts'] }) }),
    definition('apply_report_spec', '把已核验的结构化事实确定性编排为详细测试分析报告，生成七章、29个章节及子章节、固定统计句、子系统分析表、异常闭环、数据质量事项和判定矩阵。套用后章节由 ReportSpec 管理，修改必须重新提交事实。', { scope: 'active_project', capabilities: ['project-write', 'document-write'], policy: { kind: 'project_write', risk: 'medium' }, schema: ctx => ({ type: 'object', properties: { rootId: active(ctx), documentId: { type: 'string' }, specId: { type: 'string', enum: ['test-analysis-v1'] }, facts: { type: 'object', description: 'validate_report_facts 已通过的完整结构化事实；不得为追求通过而省略已经读取到的过程、治理、异常处置、覆盖偏离、设备软件影响、数据质量和待复核信息。所有判定和业务记录必须带 source。' } }, required: ['rootId', 'documentId', 'specId', 'facts'] }) }),
    definition('update_plan_step', '更新当前受控执行计划的活动步骤。完成步骤必须给出证据摘要；跳过步骤必须说明原因。只有计划任务可用。', { scope: 'run', capabilities: ['plan-update'], available: ctx => Boolean(ctx.planEnforced), policy: { kind: 'read', risk: 'low', effects: ['agent.plan.update'] }, schema: ctx => ({ type: 'object', properties: { stepId: { type: 'string', enum: (ctx.planSteps || []).map(step => step.id), description: '只能选择运行时处于 in_progress 的步骤；Schema 保留全部 ID 以支持后续步骤。' }, status: { type: 'string', enum: ['completed', 'blocked', 'skipped'] }, evidenceSummary: { type: 'string', minLength: 1, description: '完成依据：工具结果、文件路径、测试退出码或已经确认的事实；status=completed 时必填。' }, reason: { type: 'string', minLength: 1, description: '阻塞或跳过原因；跳过时必填。' } }, required: ['stepId', 'status'] }) }),
    definition('use_skill', '按任务需要读取一个已启用 Skill 的完整工作指令。', { scope: 'run', capabilities: ['skill-read'], available: ctx => Boolean(ctx.enabledSkills?.length), schema: ctx => ({ type: 'object', properties: { skillId: { type: 'string', enum: (ctx.enabledSkills || []).map(skill => skill.id) } }, required: ['skillId'] }), compactResult: compactSkill })
  ]
}

function createToolRegistry({ getRoots, handlers = {}, definitions = builtinDefinitions() }) {
  const tools = new Map()

  function register(input) {
    if (!input || !/^[a-z][a-z0-9_.-]*$/.test(input.name || '')) throw new Error('工具名称无效。')
    if (tools.has(input.name)) throw new Error(`工具“${input.name}”重复注册。`)
    if (!VALID_SCOPES.has(input.scope)) throw new Error(`工具“${input.name}”的作用域无效。`)
    if (!input.policy?.kind) throw new Error(`工具“${input.name}”必须显式声明策略分类。`)
    const policy = normalizePolicy(input.policy)
    if (!VALID_POLICY_KINDS.has(policy.kind)) throw new Error(`工具“${input.name}”缺少有效的策略分类。`)
    if (!VALID_RISKS.has(policy.risk)) throw new Error(`工具“${input.name}”缺少有效的风险等级。`)
    if (!VALID_RISKS.has(policy.maxRisk) || VALID_RISKS.has(policy.baseRisk) === false) throw new Error(`工具“${input.name}”缺少有效的风险范围。`)
    if ([...VALID_RISKS].indexOf(policy.maxRisk) < [...VALID_RISKS].indexOf(policy.baseRisk)) throw new Error(`工具“${input.name}”的最高风险不能低于基础风险。`)
    if (!VALID_POLICY_DECISIONS.has(policy.defaultDecision)) throw new Error(`工具“${input.name}”缺少有效的默认审核决策。`)
    if (policy.defaultDecision === 'dynamic' && !policy.evaluator) throw new Error(`工具“${input.name}”的动态策略缺少评估器。`)
    if (typeof input.schema !== 'function') throw new Error(`工具“${input.name}”缺少 Schema 工厂。`)
    const registered = Object.freeze({
      ...input,
      source: input.source || 'builtin',
      capabilities: Object.freeze([...(input.capabilities || [])]),
      policy: Object.freeze({ ...policy, effects: Object.freeze([...policy.effects]) }),
      timeout: input.timeout || 'default',
      execute: handlers[input.name] || input.execute || null,
      compactResult: input.compactResult || compactDefault,
      madeProgress: input.madeProgress || (result => Boolean(result?.ok)),
      available: input.available || (() => true)
    })
    tools.set(registered.name, registered)
    return registered
  }

  for (const item of definitions) register(item)

  function get(name) { return tools.get(name) || null }
  function list(context = {}) { return [...tools.values()].filter(item => item.available(context)) }
  function schemas(context = {}) {
    const ctx = schemaContext(getRoots, context)
    return list(ctx).map(item => ({ type: 'function', function: { name: item.name, description: item.description, parameters: item.schema(ctx) } }))
  }
  async function invoke(name, args, context = {}) {
    const tool = get(name)
    if (!tool?.execute) return { ok: false, error: { code: 'TOOL_NOT_FOUND', message: '工具未注册执行函数。' } }
    return tool.execute(args, context)
  }
  function compactResult(name, result) { return (get(name)?.compactResult || compactDefault)(name, result) }
  function madeProgress(name, result) { return (get(name)?.madeProgress || (() => false))(result) }
  function describe() {
    return [...tools.values()].map(item => ({ name: item.name, source: item.source, scope: item.scope, capabilities: [...item.capabilities], policy: { ...item.policy }, timeout: item.timeout, parallelSafe: Boolean(item.parallelSafe) }))
  }

  return { compactResult, describe, get, invoke, list, madeProgress, register, schemas }
}

module.exports = { builtinDefinitions, createToolRegistry }
