const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { buildGraph, calculateInvoice, mergeGraphs, validateGraph, answerQuestion } = require('../extensions/evidence-graph/engine.cjs')
const { builtinDefinitions } = require('../core/tool-registry.cjs')
const { createEvidenceGraphManager } = require('../core/evidence-graph-manager.cjs')

async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rodya-graph-'))
  const files = {
    'organizations.md': '# 客户组织、项目与计费账户\n## C001 示例客户\n- 常用简称：示例。\n- 统一计费账户：`BA001`。\n- `D001` 研发部负责 `PRJ-A` 分析项目。',
    'products.md': '# 产品目录\n## P001\n- 计费类型：Token。\n- 2026-06-19 及以前的正式名称：`Insight-Pro`。\n- 中文别名：`洞察Pro`。\n- 自 2026-06-20 起正式名称变更为 `Reasoner-X`。\n## P002\n- 正式名称：`CodeGuard`。\n- 计费类型：调用次数。\n## P003\n- 正式名称：`Flow-MCP`。\n- 计费类型：调用次数。',
    'policy1.md': '# API 计费政策 v1\n政策编号：`POLICY-2026-V1`  \n有效期间：2026-01-01 至 2026-06-14。\n| 产品编号 | 计费项 | 单价 |\n|---|---|---:|\n| P001 | 输入 Token，每 1,000 Token | 0.008 |\n| P001 | 输出 Token，每 1,000 Token | 0.024 |\n| P002 | 每次调用 | 0.060 |\n| P003 | 每次调用 | 0.040 |\n- 标准账户基础月费为 800 元。\n- `Enterprise Bundle` 在整个自然月持续有效时，基础月费减免 300 元。',
    'policy2.md': '# API 计费政策 v2\n政策编号：`POLICY-2026-V2`  \n生效日期：2026-06-15。未声明终止日期。\n| 产品编号 | 计费项 | 单价 |\n|---|---|---:|\n| P001 | 输入 Token，每 1,000 Token | 0.007 |\n| P001 | 输出 Token，每 1,000 Token | 0.020 |\n| P002 | 每次调用 | 0.065 |\n| P003 | 每次调用 | 0.050 |\n- 标准账户基础月费调整为 900 元。\n- 2026-05-01 之前签署的合同，在 2026-09-30 之前继续使用 800 元基础月费。\n- `Enterprise Bundle` 整月有效时仍减免 300 元基础月费。',
    'contracts.csv': 'contract_id,client_id,billing_account,signed_date,valid_from,valid_to,usage_discount_scope,usage_discount_rate,monthly_free_product,monthly_free_quantity,bundle,custom_price_product,custom_unit_price\nK-1,C001,BA001,2026-02-01,2026-01-01,2026-12-31,P001|P002,0.10,P003,2000,Enterprise Bundle,,',
    'usage.csv': 'usage_id,event_date,billing_account,project_id,product_id,input_tokens,output_tokens,calls,quantity,ticket_id\nU001,2026-06-10,BA001,PRJ-A,P001,2000000,500000,0,0,\nU002,2026-06-18,BA001,PRJ-A,P001,1000000,200000,0,0,T-1\nU003,2026-06-22,BA001,PRJ-A,P003,0,0,3000,0,\nU004,2026-06-25,BA001,PRJ-A,P002,0,0,1000,0,',
    'notices.jsonl': '{"notice_id":"N-1","type":"incident_credit","event_date":"2026-06-18","product_id":"P001","credit_rate":0.20,"eligible_ticket":"T-1","scope":"linked_usage_records_only","calculation_order":"after_contract_usage_discount"}\n',
    'tickets.md': '# 服务工单摘录\n## T-1\n- 客户：C001 示例客户。\n- 计费账户：BA001。\n- 关联用量：U002。\n- 财务确认：该记录符合通知 `N-1`。'
  }
  await Promise.all(Object.entries(files).map(([name, content]) => fs.writeFile(path.join(directory, name), content, 'utf8')))
  return directory
}

test('evidence graph builds traceable relations and validates references', async t => {
  const directory = await fixture(); t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const graph = await buildGraph(directory); const validation = validateGraph(graph)
  assert.equal(validation.ok, true); assert.ok(validation.counts.edges >= 45)
  assert.ok(graph.edges.every(edge => edge.evidence.file && edge.evidence.locator))
})

test('temporal invoice applies policy, allowance, discount, credit, transition and bundle in order', async t => {
  const directory = await fixture(); t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const graph = await buildGraph(directory); const invoice = calculateInvoice(graph, 'BA001', '2026-06')
  assert.equal(invoice.status, 'complete'); assert.equal(invoice.usage_subtotal, 141.62); assert.equal(invoice.base_fee, 500); assert.equal(invoice.total, 641.62)
  assert.equal(invoice.usage_lines.find(item => item.usage_id === 'U002').policy_id, 'POLICY-2026-V2')
  assert.equal(invoice.usage_lines.find(item => item.usage_id === 'U002').credit, 1.98)
})

test('entity aliases and general question intents resolve without question ids', async t => {
  const directory = await fixture(); t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const graph = await buildGraph(directory)
  const answer = answerQuestion(graph, '洞察Pro 和 Reasoner-X 是同一个产品吗，名称何时变化？')
  assert.match(answer.answer, /P001/); assert.match(answer.answer, /2026-06-20/); assert.ok(answer.evidence.length >= 2)
})

test('incremental merge is idempotent', async t => {
  const directory = await fixture(); t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const graph = await buildGraph(directory); const merged = mergeGraphs(graph, graph)
  assert.equal(merged.report.added_nodes, 0); assert.equal(merged.report.added_edges, 0); assert.equal(merged.graph.edges.length, graph.edges.length)
})

test('incremental merge preserves a changed sourced fact and records an unresolved conflict', async t => {
  const directory = await fixture(); t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const graph = await buildGraph(directory); const changed = structuredClone(graph)
  const edge = changed.edges.find(item => item.relation === 'DISCOUNTS_PRODUCT'); edge.properties.rate = 0.2
  const merged = mergeGraphs(graph, changed)
  assert.equal(merged.report.conflicts, 1); assert.equal(merged.graph.conflicts.length, 1)
  assert.equal(merged.graph.edges.filter(item => item.subject === edge.subject && item.relation === edge.relation && item.object === edge.object).length, 2)
})

test('evidence graph tools are registered with explicit policies', () => {
  const tools = new Map(builtinDefinitions().map(item => [item.name, item]))
  for (const name of ['evidence_graph_build', 'evidence_graph_update', 'evidence_graph_query', 'evidence_graph_validate']) assert.ok(tools.has(name))
  assert.equal(tools.get('evidence_graph_build').policy.kind, 'project_write'); assert.equal(tools.get('evidence_graph_query').policy.kind, 'read')
})

test('manager keeps source read-only and rejects project path traversal', async t => {
  const data = await fixture(); const project = await fs.mkdtemp(path.join(os.tmpdir(), 'rodya-graph-project-'))
  t.after(() => Promise.all([fs.rm(data, { recursive: true, force: true }), fs.rm(project, { recursive: true, force: true })]))
  const roots = new Map([
    ['project', { id: 'project', kind: 'project', path: project, permissions: ['read', 'write'] }],
    ['data', { id: 'data', kind: 'data', path: data, permissions: ['read'] }]
  ])
  const manager = createEvidenceGraphManager({ getRoot: id => roots.get(id) })
  const built = await manager.build({ rootId: 'project', dataRootId: 'data', outputPath: 'outputs/graph.json' })
  assert.equal(built.ok, true); assert.equal((await fs.stat(path.join(project, 'outputs', 'graph.json'))).isFile(), true)
  const escaped = await manager.build({ rootId: 'project', dataRootId: 'data', outputPath: '../escape.json' })
  assert.equal(escaped.ok, false); assert.equal(escaped.error.code, 'PATH_OUTSIDE_ROOT')
  roots.set('project-readonly', { id: 'project-readonly', kind: 'project', path: project, permissions: ['read'] })
  const denied = await manager.build({ rootId: 'project-readonly', dataRootId: 'data', outputPath: 'outputs/denied.json' })
  assert.equal(denied.ok, false); assert.equal(denied.error.code, 'PERMISSION_DENIED')
  const queried = await manager.query({ rootId: 'project-readonly', graphPath: 'outputs/graph.json', question: '示例客户是谁？' })
  assert.equal(queried.ok, true)
})

test('evidence graph does not follow source symlinks outside an authorized data root', async t => {
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'rodya-graph-symlink-data-'))
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'rodya-graph-symlink-outside-'))
  t.after(() => Promise.all([fs.rm(data, { recursive: true, force: true }), fs.rm(outside, { recursive: true, force: true })]))
  await fs.writeFile(path.join(outside, 'secret.json'), '{"notice_id":"N-SECRET","product_id":"P-SECRET"}\n', 'utf8')
  try { await fs.symlink(path.join(outside, 'secret.json'), path.join(data, 'leak.jsonl'), 'file') } catch (error) {
    if (['EPERM', 'EACCES', 'ENOSYS'].includes(error.code)) return t.skip(`当前平台不允许创建测试符号链接：${error.code}`)
    throw error
  }
  const graph = await buildGraph(data)
  assert.equal(graph.documents.length, 0)
  assert.equal(graph.nodes.some(item => item.id === 'N-SECRET'), false)
})
