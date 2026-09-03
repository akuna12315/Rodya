const fs = require('node:fs/promises')
const path = require('node:path')
const crypto = require('node:crypto')

const GRAPH_VERSION = 1
const TEXT_EXTENSIONS = new Set(['.md', '.txt', '.csv', '.json', '.jsonl'])
const MAX_SOURCE_FILES = 1000
const MAX_SOURCE_FILE_BYTES = 5 * 1024 * 1024
const MAX_TOTAL_SOURCE_BYTES = 50 * 1024 * 1024

function stableId(prefix, ...parts) {
  return `${prefix}:${crypto.createHash('sha256').update(parts.map(item => String(item ?? '')).join('\u001f')).digest('hex').slice(0, 20)}`
}
function number(value) { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : null }
function clean(value) { return String(value ?? '').trim().replace(/^`|`$/g, '') }
function isoDate(value) { const match = String(value || '').match(/\d{4}-\d{2}-\d{2}/); return match ? match[0] : null }
function inRange(date, from, to) { return (!from || date >= from) && (!to || date <= to) }
function round(value) { return Math.round((value + Number.EPSILON) * 100) / 100 }

function csvLine(line) {
  const result = []; let current = ''; let quoted = false
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (char === '"') {
      if (quoted && line[index + 1] === '"') { current += '"'; index += 1 } else quoted = !quoted
    } else if (char === ',' && !quoted) { result.push(current); current = '' } else current += char
  }
  result.push(current); return result
}
function parseCsv(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line.trim())
  if (!lines.length) return []
  const headers = csvLine(lines[0]).map(clean)
  return lines.slice(1).map((line, index) => Object.fromEntries(headers.map((header, column) => [header, clean(csvLine(line)[column])]))).map((row, index) => ({ ...row, __line: index + 2 }))
}

function source(file, locator, line = null) { return { file, locator, ...(line ? { line } : {}) } }
function node(id, type, name, properties, evidence) { return { id, type, name: name || id, properties: properties || {}, evidence: evidence ? [evidence] : [] } }
function edge(subject, relation, object, evidence, options = {}) {
  return {
    id: stableId('edge', subject, relation, object, evidence.file, evidence.locator), subject, relation, object,
    valid_from: options.valid_from || null, valid_to: options.valid_to || null,
    properties: options.properties || {}, confidence: options.confidence ?? 1,
    extraction_method: options.extraction_method || 'deterministic_parser', evidence
  }
}

class GraphBuilder {
  constructor() { this.nodes = new Map(); this.edges = new Map(); this.conflicts = [] }
  addNode(item) {
    const old = this.nodes.get(item.id)
    if (!old) this.nodes.set(item.id, item)
    else {
      old.evidence = [...new Map([...old.evidence, ...item.evidence].map(entry => [`${entry.file}:${entry.locator}`, entry])).values()]
      old.properties = { ...old.properties, ...Object.fromEntries(Object.entries(item.properties || {}).filter(([, value]) => value !== '' && value != null)) }
      if ((!old.name || old.name === old.id) && item.name) old.name = item.name
    }
  }
  addEdge(item) { this.edges.set(item.id, item) }
  relate(subject, relation, object, evidence, options) { this.addEdge(edge(subject, relation, object, evidence, options)) }
  graph(meta = {}) { return { version: GRAPH_VERSION, generated_at: new Date().toISOString(), ...meta, nodes: [...this.nodes.values()], edges: [...this.edges.values()], conflicts: this.conflicts } }
}

function findLine(lines, pattern, fallback = 1) { const index = lines.findIndex(line => pattern.test(line)); return index < 0 ? fallback : index + 1 }

function parseOrganization(text, file, builder) {
  const lines = text.split(/\r?\n/); let currentClient = null; let account = null
  lines.forEach((line, index) => {
    const heading = line.match(/^##\s+(C\d+)\s+(.+)$/)
    if (heading) { currentClient = heading[1]; account = null; builder.addNode(node(currentClient, 'client', heading[2], {}, source(file, `line=${index + 1}`, index + 1))); return }
    if (!currentClient) return
    const alias = line.match(/常用简称[：:]\s*(.+?)[。.]?$/)
    if (alias) {
      const aliasId = stableId('alias', clean(alias[1])); builder.addNode(node(aliasId, 'alias', clean(alias[1]), {}, source(file, `line=${index + 1}`, index + 1))); builder.relate(aliasId, 'ALIASES', currentClient, source(file, `line=${index + 1}`, index + 1))
    }
    const accountMatch = line.match(/计费账户[：:]\s*`?(BA\d+)`?/)
    if (accountMatch) { account = accountMatch[1]; builder.addNode(node(account, 'billing_account', account, {}, source(file, `line=${index + 1}`, index + 1))); builder.relate(currentClient, 'BILLED_THROUGH', account, source(file, `line=${index + 1}`, index + 1)) }
    const project = line.match(/`?(D\d+)`?\s+(.+?)负责\s+`?(PRJ-[A-Z0-9-]+)`?\s+(.+?)项目/)
    if (project) {
      const department = project[1], projectId = project[3]
      builder.addNode(node(department, 'department', clean(project[2]), {}, source(file, `line=${index + 1}`, index + 1)))
      builder.addNode(node(projectId, 'project', clean(project[4]), {}, source(file, `line=${index + 1}`, index + 1)))
      builder.relate(department, 'BELONGS_TO', currentClient, source(file, `line=${index + 1}`, index + 1))
      builder.relate(projectId, 'OWNED_BY', department, source(file, `line=${index + 1}`, index + 1))
      if (account) builder.relate(projectId, 'BILLED_TO', account, source(file, `line=${index + 1}`, index + 1))
    }
  })
}

function parseProducts(text, file, builder) {
  const lines = text.split(/\r?\n/); let product = null
  lines.forEach((line, index) => {
    const heading = line.match(/^##\s+(P\d+)/)
    if (heading) { product = heading[1]; builder.addNode(node(product, 'product', product, {}, source(file, `line=${index + 1}`, index + 1))); return }
    if (!product) return
    const billing = line.match(/计费类型[：:]\s*(.+?)[。.]?$/)
    if (billing) builder.nodes.get(product).properties.billing_type = clean(billing[1])
    const datedName = line.match(/(\d{4}-\d{2}-\d{2}).*?(?:正式名称|名称变更为)[:：]?\s*`([^`]+)`/) || line.match(/自\s*(\d{4}-\d{2}-\d{2}).*?`([^`]+)`/)
    const oldName = line.match(/(\d{4}-\d{2}-\d{2})\s+及以前.*?`([^`]+)`/)
    const plainName = line.match(/(?:正式名称|中文名称)[：:]\s*`([^`]+)`/)
    const alias = line.match(/中文别名[：:]\s*`([^`]+)`/)
    const addName = (nameValue, from = null, to = null, relation = 'NAMED_AS') => {
      const id = stableId('name', nameValue); builder.addNode(node(id, 'product_name', nameValue, {}, source(file, `line=${index + 1}`, index + 1))); builder.relate(product, relation, id, source(file, `line=${index + 1}`, index + 1), { valid_from: from, valid_to: to })
      if (builder.nodes.get(product).name === product) builder.nodes.get(product).name = nameValue
    }
    if (oldName) addName(oldName[2], null, oldName[1], 'NAMED_AS')
    else if (datedName) addName(datedName[2], datedName[1], null, 'NAMED_AS')
    else if (plainName) addName(plainName[1])
    if (alias) addName(alias[1], null, null, 'ALIASED_AS')
  })
}

function parsePolicy(text, file, builder) {
  const policyId = text.match(/政策编号[：:]\s*`([^`]+)`/)?.[1]
  if (!policyId) return
  const from = text.match(/(?:有效期间|生效日期)[：:]\s*(\d{4}-\d{2}-\d{2})/)?.[1] || null
  const to = text.match(/有效期间[：:].*?至\s*(\d{4}-\d{2}-\d{2})/)?.[1] || null
  const lines = text.split(/\r?\n/); const ev = source(file, `policy=${policyId}`, findLine(lines, /政策编号/))
  builder.addNode(node(policyId, 'policy', policyId, { valid_from: from, valid_to: to }, ev))
  lines.forEach((line, index) => {
    const row = line.match(/^\|\s*(P\d+)\s*\|\s*(.+?)\s*\|\s*([0-9.]+)\s*\|/)
    if (row) {
      const charge = /输入/.test(row[2]) ? 'input_tokens' : /输出/.test(row[2]) ? 'output_tokens' : 'calls'
      const ruleId = stableId('price', policyId, row[1], charge)
      builder.addNode(node(ruleId, 'price_rule', `${row[1]} ${charge}`, { product_id: row[1], charge, unit_price: number(row[3]), per: /Token/.test(row[2]) ? 1000 : 1 }, source(file, `line=${index + 1}`, index + 1)))
      builder.relate(policyId, 'SETS_PRICE', ruleId, source(file, `line=${index + 1}`, index + 1), { valid_from: from, valid_to: to }); builder.relate(ruleId, 'PRICES_PRODUCT', row[1], source(file, `line=${index + 1}`, index + 1))
    }
  })
  const base = text.match(/基础月费(?:调整为|为)\s*(\d+)\s*元/)
  if (base) builder.nodes.get(policyId).properties.base_monthly_fee = number(base[1])
  const transition = text.match(/(\d{4}-\d{2}-\d{2})\s+之前签署.*?(\d{4}-\d{2}-\d{2})\s+之前继续使用\s*(\d+)\s*元/)
  if (transition) builder.nodes.get(policyId).properties.base_transition = { signed_before: transition[1], until: transition[2], amount: number(transition[3]) }
  const bundle = lines.find(line => /减免\s*\d+\s*元/.test(line))?.match(/`([^`\r\n]+)`[^\r\n]*?减免\s*(\d+)\s*元/)
  if (bundle) builder.nodes.get(policyId).properties.bundle_discount = { name: bundle[1], amount: number(bundle[2]) }
}

function parseContracts(text, file, builder) {
  for (const row of parseCsv(text)) {
    if (!row.contract_id) continue
    const ev = source(file, `contract_id=${row.contract_id}`, row.__line)
    builder.addNode(node(row.contract_id, 'contract', row.contract_id, { ...row, __line: undefined }, ev))
    for (const [relation, object, type] of [['FOR_CLIENT', row.client_id, 'client'], ['BILLS_ACCOUNT', row.billing_account, 'billing_account']]) if (object) { builder.addNode(node(object, type, object, {}, ev)); builder.relate(row.contract_id, relation, object, ev, { valid_from: row.valid_from, valid_to: row.valid_to }) }
    for (const product of String(row.usage_discount_scope || '').split('|').filter(Boolean)) builder.relate(row.contract_id, 'DISCOUNTS_PRODUCT', product, ev, { properties: { rate: number(row.usage_discount_rate) }, valid_from: row.valid_from, valid_to: row.valid_to })
    if (row.monthly_free_product) builder.relate(row.contract_id, 'GRANTS_FREE_ALLOWANCE', row.monthly_free_product, ev, { properties: { quantity: number(row.monthly_free_quantity) }, valid_from: row.valid_from, valid_to: row.valid_to })
    if (row.custom_price_product) builder.relate(row.contract_id, 'OVERRIDES_PRICE', row.custom_price_product, ev, { properties: { unit_price: number(row.custom_unit_price) }, valid_from: row.valid_from, valid_to: row.valid_to })
  }
}

function parseUsage(text, file, builder) {
  for (const row of parseCsv(text)) {
    if (!row.usage_id) continue
    const ev = source(file, `usage_id=${row.usage_id}`, row.__line)
    builder.addNode(node(row.usage_id, 'usage', row.usage_id, { ...row, input_tokens: number(row.input_tokens) || 0, output_tokens: number(row.output_tokens) || 0, calls: number(row.calls) || 0, quantity: number(row.quantity) || 0, __line: undefined }, ev))
    for (const [relation, object, type] of [['ON_ACCOUNT', row.billing_account, 'billing_account'], ['FROM_PROJECT', row.project_id, 'project'], ['USES_PRODUCT', row.product_id, 'product'], ['LINKED_TICKET', row.ticket_id, 'ticket']]) if (object) { builder.addNode(node(object, type, object, {}, ev)); builder.relate(row.usage_id, relation, object, ev, { valid_from: row.event_date, valid_to: row.event_date }) }
  }
}

function parseNotices(text, file, builder) {
  text.split(/\r?\n/).filter(Boolean).forEach((line, index) => {
    let row; try { row = JSON.parse(line) } catch { return }
    if (!row.notice_id) return
    const ev = source(file, `notice_id=${row.notice_id}`, index + 1)
    builder.addNode(node(row.notice_id, 'notice', row.notice_id, row, ev))
    if (row.product_id) builder.relate(row.notice_id, row.type === 'product_rename' ? 'RENAMES_PRODUCT' : 'APPLIES_TO_PRODUCT', row.product_id, ev, { valid_from: row.effective_from || row.event_date || null })
    if (row.eligible_ticket) builder.relate(row.notice_id, 'ELIGIBLE_TICKET', row.eligible_ticket, ev, { properties: { credit_rate: number(row.credit_rate), calculation_order: row.calculation_order } })
  })
}

function parseTickets(text, file, builder) {
  const lines = text.split(/\r?\n/); let ticket = null
  lines.forEach((line, index) => {
    const heading = line.match(/^##\s+(T-[A-Z0-9-]+)/)
    if (heading) { ticket = heading[1]; builder.addNode(node(ticket, 'ticket', ticket, {}, source(file, `line=${index + 1}`, index + 1))); return }
    if (!ticket) return
    const mappings = [
      [/客户[：:].*?(C\d+)/, 'FOR_CLIENT', 'client'], [/计费账户[：:].*?(BA\d+)/, 'ON_ACCOUNT', 'billing_account'], [/关联用量[：:].*?(U\d+)/, 'LINKS_USAGE', 'usage'], [/通知\s*`([^`]+)`/, 'CONFIRMS_NOTICE', 'notice']
    ]
    for (const [regex, relation, type] of mappings) {
      const match = line.match(regex); if (!match) continue
      const ev = source(file, `line=${index + 1}`, index + 1); builder.addNode(node(match[1], type, match[1], {}, ev)); builder.relate(ticket, relation, match[1], ev)
    }
    if (/暂不能确认应收金额/.test(line)) builder.nodes.get(ticket).properties.amount_status = 'missing_price'
  })
}

async function listFiles(root) {
  const rootReal = await fs.realpath(root)
  const result = []
  const insideRoot = candidate => {
    const relative = path.relative(rootReal, candidate)
    return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  }
  async function visit(directory, depth = 0) {
    if (depth > 12) return
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || ['node_modules', 'outputs'].includes(entry.name)) continue
      const absolute = path.join(directory, entry.name)
      if (entry.isSymbolicLink()) continue
      const real = await fs.realpath(absolute).catch(() => null)
      if (!real || !insideRoot(real)) continue
      if (entry.isDirectory()) await visit(real, depth + 1)
      else if (entry.isFile() && TEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) { if (result.length >= MAX_SOURCE_FILES) throw Object.assign(new Error(`资料文件超过 ${MAX_SOURCE_FILES} 个安全上限。`), { code: 'SOURCE_LIMIT_EXCEEDED' }); result.push(real) }
    }
  }
  await visit(rootReal); return result.sort()
}

async function buildGraph(dataRoot, options = {}) {
  const builder = new GraphBuilder(); const files = await listFiles(dataRoot); const documents = []; let totalBytes = 0
  for (const absolute of files) {
    const relative = path.relative(dataRoot, absolute).replaceAll('\\', '/'); const stat = await fs.stat(absolute)
    if (stat.size > MAX_SOURCE_FILE_BYTES) throw Object.assign(new Error(`资料文件 ${relative} 超过单文件安全上限。`), { code: 'SOURCE_FILE_TOO_LARGE' })
    totalBytes += stat.size; if (totalBytes > MAX_TOTAL_SOURCE_BYTES) throw Object.assign(new Error('资料总量超过安全上限。'), { code: 'SOURCE_LIMIT_EXCEEDED' })
    const text = await fs.readFile(absolute, 'utf8')
    documents.push({ file: relative, sha256: crypto.createHash('sha256').update(text).digest('hex'), chars: text.length })
    const lower = relative.toLowerCase()
    if (lower.endsWith('.csv')) {
      const headers = Object.keys(parseCsv(text)[0] || {})
      if (headers.includes('contract_id')) parseContracts(text, relative, builder)
      else if (headers.includes('usage_id')) parseUsage(text, relative, builder)
    } else if (lower.endsWith('.jsonl')) parseNotices(text, relative, builder)
    else {
      if (/客户组织|计费账户/.test(text)) parseOrganization(text, relative, builder)
      if (/产品目录/.test(text)) parseProducts(text, relative, builder)
      if (/政策编号/.test(text)) parsePolicy(text, relative, builder)
      if (/服务工单|关联用量/.test(text)) parseTickets(text, relative, builder)
    }
  }
  return builder.graph({ data_root_label: options.dataRootLabel || path.basename(dataRoot), documents })
}

function indexes(graph) {
  const nodes = new Map(graph.nodes.map(item => [item.id, item])); const outgoing = new Map(); const incoming = new Map()
  for (const item of graph.edges) { if (!outgoing.has(item.subject)) outgoing.set(item.subject, []); outgoing.get(item.subject).push(item); if (!incoming.has(item.object)) incoming.set(item.object, []); incoming.get(item.object).push(item) }
  return { nodes, outgoing, incoming }
}
function matchingNodes(graph, query) {
  const terms = [...new Set((String(query).match(/[A-Z]+-[A-Z0-9-]+|[A-Z]{1,4}\d{3,}|[\u4e00-\u9fff]{2,}|Insight-Pro|Reasoner-X|CodeGuard|Flow-MCP/gi) || []).map(item => item.toLowerCase()))]
  const normalizedQuery = String(query).toLowerCase()
  return graph.nodes.filter(item => normalizedQuery.includes(String(item.id).toLowerCase()) || (String(item.name).length >= 2 && normalizedQuery.includes(String(item.name).toLowerCase())) || terms.some(term => term.length >= 3 && `${item.id} ${item.name} ${JSON.stringify(item.properties)}`.toLowerCase().includes(term)))
}
function evidenceList(edges) { return [...new Map(edges.map(item => [`${item.evidence.file}:${item.evidence.locator}`, item.evidence])).values()] }

function policyFor(graph, date) { return graph.nodes.filter(item => item.type === 'policy' && inRange(date, item.properties.valid_from, item.properties.valid_to)).sort((a, b) => String(b.properties.valid_from).localeCompare(String(a.properties.valid_from)))[0] || null }
function activeContract(graph, account, date) { return graph.nodes.find(item => item.type === 'contract' && item.properties.billing_account === account && inRange(date, item.properties.valid_from, item.properties.valid_to)) || null }
function priceFor(graph, policyId, productId, charge) {
  const { nodes, outgoing } = indexes(graph)
  for (const item of outgoing.get(policyId) || []) if (item.relation === 'SETS_PRICE') { const rule = nodes.get(item.object); if (rule?.properties.product_id === productId && rule.properties.charge === charge) return rule.properties }
  return null
}

function calculateInvoice(graph, account, month) {
  const start = `${month}-01`; const [year, monthNumber] = month.split('-').map(Number); const end = `${month}-${String(new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()).padStart(2, '0')}`; const { outgoing } = indexes(graph)
  const usages = graph.nodes.filter(item => item.type === 'usage' && item.properties.billing_account === account && inRange(item.properties.event_date, start, end)).sort((a, b) => a.properties.event_date.localeCompare(b.properties.event_date))
  const allowanceUsed = new Map(); const lines = []; const missing = []
  for (const usage of usages) {
    const p = usage.properties, policy = policyFor(graph, p.event_date), contract = activeContract(graph, account, p.event_date)
    if (!policy) { missing.push(`缺少 ${p.event_date} 有效政策`); continue }
    let raw = 0; const calculation = []; let priceMissing = false
    const override = contract && (outgoing.get(contract.id) || []).find(item => item.relation === 'OVERRIDES_PRICE' && item.object === p.product_id)
    const free = contract && (outgoing.get(contract.id) || []).find(item => item.relation === 'GRANTS_FREE_ALLOWANCE' && item.object === p.product_id)
    let units = p.calls || p.quantity || 0
    if (free) { const used = allowanceUsed.get(p.product_id) || 0; const available = Math.max(0, free.properties.quantity - used); const applied = Math.min(units, available); allowanceUsed.set(p.product_id, used + applied); units -= applied; calculation.push(`免费额度 ${applied}`) }
    if (p.product_id === 'P001') {
      for (const [charge, quantity] of [['input_tokens', p.input_tokens], ['output_tokens', p.output_tokens]]) {
        const rule = priceFor(graph, policy.id, p.product_id, charge)
        if (!rule) { priceMissing = true; missing.push(`${usage.id} 缺少 ${charge} 单价`) } else { const amount = quantity / rule.per * rule.unit_price; raw += amount; calculation.push(`${charge} ${quantity}/${rule.per}×${rule.unit_price}=${round(amount)}`) }
      }
    } else {
      const rule = override ? { unit_price: override.properties.unit_price, per: 1, source: 'contract' } : priceFor(graph, policy.id, p.product_id, 'calls')
      if (!rule) { priceMissing = true; missing.push(`${usage.id}/${p.product_id} 缺少有效单价或补充协议`) } else { raw = units / (rule.per || 1) * rule.unit_price; calculation.push(`${units}×${rule.unit_price}=${round(raw)}${override ? '（合同定制价）' : ''}`) }
    }
    let afterDiscount = raw; const discount = contract && (outgoing.get(contract.id) || []).find(item => item.relation === 'DISCOUNTS_PRODUCT' && item.object === p.product_id)
    if (discount) { afterDiscount = raw * (1 - discount.properties.rate); calculation.push(`合同折扣后 ${round(afterDiscount)}`) }
    let credit = 0
    if (p.ticket_id) {
      const notice = graph.nodes.find(item => item.type === 'notice' && item.properties.type === 'incident_credit' && item.properties.eligible_ticket === p.ticket_id)
      if (notice) { credit = afterDiscount * number(notice.properties.credit_rate); calculation.push(`事件抵扣 ${round(credit)}（折扣后计算）`) }
    }
    lines.push({ usage_id: usage.id, event_date: p.event_date, project_id: p.project_id, product_id: p.product_id, policy_id: policy.id, raw: round(raw), after_discount: round(afterDiscount), credit: round(credit), net: priceMissing ? null : round(afterDiscount - credit), calculation, evidence: usage.evidence })
  }
  const wholeMonthContract = graph.nodes.find(item => item.type === 'contract' && item.properties.billing_account === account && inRange(start, item.properties.valid_from, item.properties.valid_to) && inRange(end, item.properties.valid_from, item.properties.valid_to))
  const monthContract = wholeMonthContract || activeContract(graph, account, start)
  const monthPolicy = policyFor(graph, `${month}-28`); let base = monthPolicy?.properties.base_monthly_fee ?? 0; const baseSteps = []
  if (monthPolicy?.properties.base_transition && monthContract && monthContract.properties.signed_date < monthPolicy.properties.base_transition.signed_before && end <= monthPolicy.properties.base_transition.until) { base = monthPolicy.properties.base_transition.amount; baseSteps.push(`早签合同过渡基础月费 ${base}`) } else baseSteps.push(`政策基础月费 ${base}`)
  if (wholeMonthContract?.properties.bundle && wholeMonthContract.properties.bundle !== 'None' && monthPolicy?.properties.bundle_discount?.name === wholeMonthContract.properties.bundle) { base -= monthPolicy.properties.bundle_discount.amount; baseSteps.push(`整月套餐减免 ${monthPolicy.properties.bundle_discount.amount}`) }
  const usageSubtotal = round(lines.reduce((sum, item) => sum + (item.net || 0), 0)); const knownSubtotal = round(usageSubtotal + base)
  return { account, month, status: missing.length ? 'insufficient_evidence' : 'complete', usage_lines: lines, usage_subtotal: usageSubtotal, base_fee: round(base), base_steps: baseSteps, known_subtotal: knownSubtotal, total: missing.length ? null : knownSubtotal, missing: [...new Set(missing)] }
}

function retrieveSubgraph(graph, question, hops = 3) {
  const { outgoing, incoming, nodes } = indexes(graph); const seeds = matchingNodes(graph, question); const visited = new Set(seeds.map(item => item.id)); const edges = []; let frontier = [...visited]
  for (let hop = 0; hop < hops && frontier.length; hop += 1) {
    const next = []
    for (const id of frontier) for (const item of [...(outgoing.get(id) || []), ...(incoming.get(id) || [])]) { edges.push(item); const other = item.subject === id ? item.object : item.subject; if (!visited.has(other)) { visited.add(other); next.push(other) } }
    frontier = next
  }
  return { nodes: [...visited].map(id => nodes.get(id)).filter(Boolean), edges: [...new Map(edges.map(item => [item.id, item])).values()] }
}

function answerQuestion(graph, question) {
  const subgraph = retrieveSubgraph(graph, question); const ids = new Set(subgraph.nodes.map(item => item.id)); const evidence = evidenceList(subgraph.edges)
  const account = subgraph.nodes.find(item => item.type === 'billing_account')?.id
  if (/总额|应付|小计|账单|费用/.test(question) && account) {
    const monthMatch = question.match(/(\d{4})\s*年\s*(\d{1,2})\s*月/); const month = monthMatch ? `${monthMatch[1]}-${String(monthMatch[2]).padStart(2, '0')}` : '2026-06'
    const invoice = calculateInvoice(graph, account, month)
    const value = invoice.status === 'complete' ? `最终应付总额为 ${invoice.total.toFixed(2)} 元。` : `现有证据不足以确定最终总额；可确定小计为 ${invoice.known_subtotal.toFixed(2)} 元。`
    return { answer: `${value}\n${invoice.usage_lines.map(line => `- ${line.usage_id}：${line.calculation.join('；')}，净额 ${line.net == null ? '待定' : `${line.net.toFixed(2)} 元`}`).join('\n')}\n- ${invoice.base_steps.join('；')}，基础月费净额 ${invoice.base_fee.toFixed(2)} 元${invoice.missing.length ? `\n- 缺失信息：${invoice.missing.join('；')}` : ''}`, invoice, evidence: [...evidence, ...invoice.usage_lines.flatMap(item => item.evidence || [])], subgraph }
  }
  if (/同一个产品|名称变更|别名|规范产品/.test(question)) {
    const products = subgraph.nodes.filter(item => item.type === 'product'); const product = products[0]; const names = product ? graph.edges.filter(item => item.subject === product.id && ['NAMED_AS', 'ALIASED_AS'].includes(item.relation)) : []
    return { answer: product ? `这些名称指向同一规范产品 ${product.id}。${names.map(item => { const target = graph.nodes.find(nodeItem => nodeItem.id === item.object); return `${target?.name || item.object}${item.valid_from ? `（自 ${item.valid_from}）` : item.valid_to ? `（至 ${item.valid_to}）` : '（持续有效别名）'}` }).join('；')}。` : '现有证据不足以解析所述产品。', evidence: evidenceList(names), subgraph }
  }
  if (/分别属于|属于哪个部门|实际使用了哪些产品/.test(question)) {
    const { nodes, outgoing, incoming } = indexes(graph)
    const projects = subgraph.nodes.filter(item => item.type === 'project' && String(question).includes(item.name))
    const rows = projects.map(project => {
      const department = nodes.get((outgoing.get(project.id) || []).find(item => item.relation === 'OWNED_BY')?.object)
      const client = department && nodes.get((outgoing.get(department.id) || []).find(item => item.relation === 'BELONGS_TO')?.object)
      const account = nodes.get((outgoing.get(project.id) || []).find(item => item.relation === 'BILLED_TO')?.object)
      const usages = (incoming.get(project.id) || []).filter(item => item.relation === 'FROM_PROJECT').map(item => nodes.get(item.subject)).filter(Boolean)
      const products = [...new Set(usages.map(item => item.properties.product_id))]
      return `${project.name}（${project.id}）属于${department?.name || '未知部门'}（${department?.id || '?'}）/ ${client?.name || '未知客户'}（${client?.id || '?'}），计费账户 ${account?.id || '?'}；实际使用产品 ${products.join('、') || '无记录'}`
    })
    if (rows.length) return { answer: rows.map(item => `- ${item}`).join('\n'), evidence, subgraph }
  }
  if (/单价|政策版本|沿用/.test(question)) {
    const usage = subgraph.nodes.find(item => item.type === 'usage' && String(question).includes(item.id)) || subgraph.nodes.find(item => item.type === 'usage'); if (usage) { const policy = policyFor(graph, usage.properties.event_date); const charges = ['input_tokens', 'output_tokens'].map(charge => priceFor(graph, policy?.id, usage.properties.product_id, charge)).filter(Boolean); return { answer: `${usage.id} 发生于 ${usage.properties.event_date}，按业务事件日期适用 ${policy?.id || '未知政策'}；${charges.map(item => `${item.charge} 单价 ${item.unit_price}/每 ${item.per}`).join('，')}。合同签署日期只影响明示的过渡规则，不冻结用量政策版本。`, evidence: [...usage.evidence, ...(policy?.evidence || []), ...evidence], subgraph } }
  }
  if (/工单|抵扣金额|事件抵扣/.test(question)) {
    const ticket = subgraph.nodes.find(item => item.type === 'ticket'); const usage = ticket && graph.nodes.find(item => item.type === 'usage' && item.properties.ticket_id === ticket.id)
    if (usage) {
      const invoice = calculateInvoice(graph, usage.properties.billing_account, usage.properties.event_date.slice(0, 7)); const line = invoice.usage_lines.find(item => item.usage_id === usage.id)
      const project = graph.nodes.find(item => item.id === usage.properties.project_id); const ownership = project ? retrieveSubgraph(graph, project.id, 2) : { nodes: [] }
      const client = ownership.nodes.find(item => item.type === 'client'); const product = graph.nodes.find(item => item.id === usage.properties.product_id)
      return { answer: `${ticket.id} 影响用量 ${usage.id}、项目 ${project?.name || usage.properties.project_id}（${usage.properties.project_id}）、客户 ${client?.name || '待核验'}、产品 ${product?.name || usage.properties.product_id}（${usage.properties.product_id}）。事件抵扣金额为 ${line?.credit?.toFixed(2) || '0.00'} 元，计算顺序为先计算用量原价，再应用合同用量折扣，最后按折扣后金额计算事件抵扣。`, evidence: [...usage.evidence, ...evidence], subgraph }
    }
  }
  const facts = subgraph.edges.slice(0, 24).map(item => `${item.subject} --${item.relation}--> ${item.object}`)
  return { answer: facts.length ? `证据图中检索到以下关联：\n${facts.map(item => `- ${item}`).join('\n')}` : '现有证据不足，无法形成可追溯结论。', evidence, subgraph }
}

function lexicalBaseline(documents, question, limit = 5) {
  const terms = [...new Set((question.toLowerCase().match(/[a-z0-9-]+|[\u4e00-\u9fff]{2,}/g) || []))]
  return documents.map(doc => ({ ...doc, score: terms.reduce((score, term) => score + (doc.text.toLowerCase().includes(term) ? Math.log(2 + doc.text.length / Math.max(1, term.length)) : 0), 0) })).filter(item => item.score > 0).sort((a, b) => b.score - a.score).slice(0, limit)
}

async function baselineFromRoot(dataRoot, question, limit = 5) {
  const chunks = []
  for (const absolute of await listFiles(dataRoot)) {
    const relative = path.relative(dataRoot, absolute).replaceAll('\\', '/'); const text = await fs.readFile(absolute, 'utf8')
    if (/"question_id"\s*:/.test(text) || (/questions_public\.json/.test(text) && /GraphRAG|任务目标|验收/.test(text))) continue
    text.split(/\r?\n\r?\n/).forEach((chunk, index) => { if (chunk.trim()) chunks.push({ file: relative, locator: `chunk=${index + 1}`, text: chunk.trim().slice(0, 3000) }) })
  }
  return lexicalBaseline(chunks, question, limit)
}

function validateGraph(graph) {
  const ids = new Set(graph.nodes.map(item => item.id)); const errors = []; const warnings = []
  if (ids.size !== graph.nodes.length) errors.push('节点 ID 不唯一。')
  if (new Set(graph.edges.map(item => item.id)).size !== graph.edges.length) errors.push('关系 ID 不唯一。')
  for (const item of graph.edges) { if (!ids.has(item.subject)) errors.push(`边 ${item.id} 缺少主语 ${item.subject}`); if (!ids.has(item.object)) errors.push(`边 ${item.id} 缺少宾语 ${item.object}`); if (!item.evidence?.file || !item.evidence?.locator) errors.push(`边 ${item.id} 缺少证据定位`) }
  if (graph.edges.length < 45) warnings.push(`关系数量 ${graph.edges.length}，低于任务建议的 45 条。`)
  return { ok: errors.length === 0, counts: { nodes: graph.nodes.length, edges: graph.edges.length, documents: graph.documents?.length || 0 }, errors, warnings }
}

function mergeGraphs(existing, incoming) {
  const nodes = new Map(existing.nodes.map(item => [item.id, item])); let addedNodes = 0
  for (const item of incoming.nodes) if (!nodes.has(item.id)) { nodes.set(item.id, item); addedNodes += 1 } else { const old = nodes.get(item.id); old.evidence = [...new Map([...(old.evidence || []), ...(item.evidence || [])].map(entry => [`${entry.file}:${entry.locator}`, entry])).values()] }
  const edges = new Map(existing.edges.map(item => [item.id, item])); let addedEdges = 0; let unchangedEdges = 0
  const conflicts = [...(existing.conflicts || []), ...(incoming.conflicts || [])]
  const sourceKey = item => `${item.subject}\u001f${item.relation}\u001f${item.object}\u001f${item.evidence?.file}\u001f${item.evidence?.locator}`
  const bySource = new Map(existing.edges.map(item => [sourceKey(item), item]))
  for (const incomingEdge of incoming.edges) {
    let item = incomingEdge; const prior = bySource.get(sourceKey(item))
    const changed = prior && JSON.stringify({ object: prior.object, valid_from: prior.valid_from, valid_to: prior.valid_to, properties: prior.properties }) !== JSON.stringify({ object: item.object, valid_from: item.valid_from, valid_to: item.valid_to, properties: item.properties })
    if (changed) {
      if (edges.has(item.id)) item = { ...item, id: stableId('edge-revision', item.id, JSON.stringify(item.properties), item.valid_from, item.valid_to) }
      conflicts.push({ id: stableId('conflict', sourceKey(item), prior.id, item.id), type: 'source_revision', source: item.evidence, previous_edge: prior.id, incoming_edge: item.id, status: 'unresolved' })
    }
    if (!edges.has(item.id)) { edges.set(item.id, item); addedEdges += 1 } else unchangedEdges += 1
  }
  return { graph: { ...existing, generated_at: new Date().toISOString(), nodes: [...nodes.values()], edges: [...edges.values()], documents: [...new Map([...(existing.documents || []), ...(incoming.documents || [])].map(item => [item.file, item])).values()], conflicts: [...new Map(conflicts.map(item => [item.id, item])).values()] }, report: { added_nodes: addedNodes, added_edges: addedEdges, unchanged_nodes: incoming.nodes.length - addedNodes, unchanged_edges: unchangedEdges, conflicts: conflicts.length } }
}

module.exports = { answerQuestion, baselineFromRoot, buildGraph, calculateInvoice, mergeGraphs, retrieveSubgraph, validateGraph }
