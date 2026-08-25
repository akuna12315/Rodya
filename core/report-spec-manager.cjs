const fs = require('node:fs/promises')
const path = require('node:path')

const JUDGEMENTS = ['合格', '不合格', '数据缺失', '超出时间窗', '记录不一致', '重复记录', '无法判断', '待复核']
const EVIDENCE_COLLECTIONS = [
  'references', 'subsystems', 'softwareRecords', 'nonconformities', 'supplementalTests', 'qualityControls',
  'coverage', 'commands', 'powerPeriods', 'measurements', 'specialTests', 'groundEquipment', 'groundSoftware',
  'dataQualityIssues', 'openIssues', 'sectionAnalyses'
]
const CATEGORY_TITLES = {
  power: '供电', information: '数据采集', communication: '通信', control: '控制', functional: '功能'
}

function clone(value) { return JSON.parse(JSON.stringify(value)) }
function text(value, max = 2_000) { return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max) }
function valueAt(input, dotted) { return dotted.split('.').reduce((value, key) => value?.[key], input) }
function escaped(value) { return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ') }
function noData(items, fallback = '无本批次数据。') { return Array.isArray(items) && items.length ? null : fallback }
function paragraph(value, fallback = '未见记录。') { return text(value, 8_000) || fallback }
function normalizeArray(value, max = 200) { return Array.isArray(value) ? value.slice(0, max) : [] }
function sourceOf(item) { return text(item?.source, 1_000) }
function table(headers, rows) {
  if (!rows.length) return '无本批次数据。'
  return [`| ${headers.join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`, ...rows.map(row => `| ${row.map(escaped).join(' | ')} |`)].join('\n')
}
function limitsOf(item) {
  if (item?.limit != null && text(item.limit)) return text(item.limit, 200)
  const lower = item?.lowerLimit
  const upper = item?.upperLimit
  if (lower != null && upper != null) return `${lower} ～ ${upper}`
  if (lower != null) return `≥ ${lower}`
  if (upper != null) return `≤ ${upper}`
  return '未记录'
}
function evidenceParagraph(value, fallback) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const body = paragraph(value.description ?? value.content ?? value.value, fallback)
    return sourceOf(value) ? `${body}\n\n证据来源：${sourceOf(value)}` : body
  }
  return paragraph(value, fallback)
}
function categoryOf(item) {
  const raw = text(item?.subsystem || item?.category || item?.group, 100).toLowerCase()
  if (['power', '供电', '电源'].some(value => raw.includes(value))) return 'power'
  if (['information', '采集', '数据采集'].some(value => raw.includes(value))) return 'information'
  if (['communication', '通信', '链路'].some(value => raw.includes(value))) return 'communication'
  if (['control', '控制', '执行机构'].some(value => raw.includes(value))) return 'control'
  if (['functional', '功能', '业务'].some(value => raw.includes(value))) return 'functional'
  const searchable = `${text(item?.name)} ${text(item?.item)} ${text(item?.description)}`
  if (/母线|电压|电流|电池|供电|电源|纹波/.test(searchable)) return 'power'
  if (/数据采集|采集精度|采样/.test(searchable)) return 'information'
  if (/通信|链路|网络/.test(searchable)) return 'communication'
  if (/控制|执行机构|响应|振动/.test(searchable)) return 'control'
  if (/功能|业务流程|接口/.test(searchable)) return 'functional'
  return 'unclassified'
}

function validateFacts(spec, rawFacts) {
  const facts = rawFacts && typeof rawFacts === 'object' && !Array.isArray(rawFacts) ? clone(rawFacts) : {}
  const problems = []
  for (const field of spec.requiredFields || []) {
    const value = valueAt(facts, field)
    if (value == null || value === '' || (Array.isArray(value) && !value.length)) problems.push(`缺少必填事实：${field}`)
  }
  const start = Date.parse(facts.metadata?.startTime)
  const end = Date.parse(facts.metadata?.endTime)
  if (Number.isFinite(start) && Number.isFinite(end) && start > end) problems.push('metadata.startTime 不能晚于 metadata.endTime。')

  const rawMatrix = Array.isArray(facts.analysisMatrix) ? facts.analysisMatrix : []
  if (rawMatrix.length > 200) problems.push('analysisMatrix 不能超过 200 行。')
  const matrix = rawMatrix.slice(0, 200)
  const ids = new Set()
  for (const [index, item] of matrix.entries()) {
    const id = text(item?.id, 100)
    if (!id) problems.push(`analysisMatrix[${index}] 缺少 id。`)
    else if (ids.has(id)) problems.push(`analysisMatrix 存在重复 id：${id}`)
    ids.add(id)
    if (!JUDGEMENTS.includes(String(item?.judgement || ''))) problems.push(`analysisMatrix[${index}] judgement 无效。`)
    if (!sourceOf(item)) problems.push(`analysisMatrix[${index}] 缺少 source 证据。`)
  }
  for (const collection of EVIDENCE_COLLECTIONS) {
    const rows = normalizeArray(facts[collection])
    if (Array.isArray(facts[collection]) && facts[collection].length > 200) problems.push(`${collection} 不能超过 200 行。`)
    for (const [index, item] of rows.entries()) if (!sourceOf(item)) problems.push(`${collection}[${index}] 缺少 source 证据。`)
  }
  const nonconformityIds = new Set(normalizeArray(facts.nonconformities).map(item => text(item.id, 100)).filter(Boolean))
  for (const item of matrix.filter(item => item.judgement === '不合格')) {
    if (!nonconformityIds.has(text(item.id, 100))) problems.push(`不合格判定 ${text(item.id, 100)} 缺少 nonconformities 明细。`)
  }
  for (const item of normalizeArray(facts.nonconformities)) {
    const matched = matrix.find(row => text(row.id, 100) === text(item.id, 100))
    if (!matched) problems.push(`nonconformities 中的 ${text(item.id, 100) || '未命名记录'} 不在 analysisMatrix。`)
    else if (matched.judgement !== '不合格') problems.push(`nonconformities 中的 ${text(item.id, 100)} 与 analysisMatrix 判定不一致。`)
  }
  for (const [index, item] of normalizeArray(facts.powerPeriods).entries()) {
    const itemStart = Date.parse(item.start)
    const itemEnd = Date.parse(item.end)
    if (Number.isFinite(itemStart) && Number.isFinite(itemEnd) && itemStart > itemEnd) problems.push(`powerPeriods[${index}] 开始时间晚于结束时间。`)
  }
  const validSectionKeys = new Set((spec.sections || []).map(item => item.key))
  const analysisKeys = new Set()
  for (const [index, item] of normalizeArray(facts.sectionAnalyses, 50).entries()) {
    const key = text(item.sectionKey, 20)
    if (!validSectionKeys.has(key)) problems.push(`sectionAnalyses[${index}] sectionKey 无效：${key || '未填写'}`)
    if (key === '6.1') problems.push('sectionAnalyses 不得改写 6.1 固定统计章节。')
    if (analysisKeys.has(key)) problems.push(`sectionAnalyses 存在重复 sectionKey：${key}`)
    analysisKeys.add(key)
    if (![item.summary, item.findings, item.impact, item.recommendations].some(value => text(value))) problems.push(`sectionAnalyses[${index}] 缺少分析内容。`)
  }
  return { ok: problems.length === 0, specId: spec.id, specVersion: spec.version, problems, facts }
}

function judgementSummary(matrix) {
  const groups = new Map(JUDGEMENTS.map(judgement => [judgement, []]))
  for (const item of matrix) groups.get(item.judgement)?.push(item.id)
  const fragments = []
  for (const [judgement, ids] of groups) if (ids.length) fragments.push(`${judgement} ${ids.length} 项（${ids.join('、')}）`)
  return `本批次共 ${matrix.length} 项：${fragments.join('、')}。`
}

function measurementTable(items) {
  return table(
    ['参数', '最小值', '最大值', '平均值', '限值', '单位', '样本数', '判定', '分析说明', '证据来源'],
    items.map(item => [item.name, item.minimum, item.maximum, item.average ?? '', limitsOf(item), item.unit, item.sampleCount ?? '', item.judgement, item.finding || item.conclusion || '', item.source])
  )
}
function specialTestTable(items) {
  return table(
    ['编号', '专项名称', '试验条件', '测试结果', '要求', '结论', '证据来源'],
    items.map(item => [item.id, item.name, item.condition || '', item.result, item.requirement || '', item.conclusion, item.source])
  )
}
function categorizedSection(items, category, kind) {
  const selected = items.filter(item => categoryOf(item) === category)
  if (!selected.length) return '无本批次数据。'
  const title = CATEGORY_TITLES[category]
  const intro = `本节对${title}相关记录进行汇总。表中数值、判定和结论均来自所列证据；对缺失或冲突信息不作推断。`
  return `${intro}\n\n${kind === 'measurement' ? measurementTable(selected) : specialTestTable(selected)}`
}
function analysisParagraph(item) {
  const parts = [
    item.summary && paragraph(item.summary, ''),
    item.findings && `主要发现：${paragraph(item.findings, '')}`,
    item.impact && `影响分析：${paragraph(item.impact, '')}`,
    item.recommendations && `建议：${paragraph(item.recommendations, '')}`,
    sourceOf(item) && `分析依据：${sourceOf(item)}`
  ].filter(Boolean)
  return parts.join('\n\n')
}

function compileTestAnalysis(spec, rawFacts) {
  const validation = validateFacts(spec, rawFacts)
  if (!validation.ok) {
    const error = new Error(`报告事实校验失败：${validation.problems.join('；')}`)
    error.code = 'REPORT_FACTS_INVALID'; error.details = validation
    throw error
  }
  const facts = validation.facts
  const metadata = facts.metadata || {}
  const matrix = normalizeArray(facts.analysisMatrix).map(item => ({
    id: text(item.id, 100), item: text(item.item, 300) || null, measuredValue: item.measuredValue ?? null,
    lowerLimit: item.lowerLimit ?? null, upperLimit: item.upperLimit ?? null, limit: item.limit ?? null,
    unit: text(item.unit, 50) || null, judgement: item.judgement, eventId: text(item.eventId, 100) || null,
    source: sourceOf(item), note: text(item.note, 1_000) || null
  }))
  const refs = normalizeArray(facts.references)
  const nonconformities = normalizeArray(facts.nonconformities)
  const coverage = normalizeArray(facts.coverage)
  const commands = normalizeArray(facts.commands)
  const powerPeriods = normalizeArray(facts.powerPeriods)
  const measurements = normalizeArray(facts.measurements)
  const specialTests = normalizeArray(facts.specialTests)
  const groundEquipment = normalizeArray(facts.groundEquipment)
  const groundSoftware = normalizeArray(facts.groundSoftware)
  const subsystems = normalizeArray(facts.subsystems)
  const supplements = normalizeArray(facts.supplementalTests)
  const softwareRecords = normalizeArray(facts.softwareRecords)
  const qualityControls = normalizeArray(facts.qualityControls)
  const dataQualityIssues = normalizeArray(facts.dataQualityIssues)
  const openIssues = normalizeArray(facts.openIssues)
  const sectionAnalyses = normalizeArray(facts.sectionAnalyses, 50)
  const governance = facts.governance || {}
  const process = facts.process || {}
  const materialScope = text(metadata.scope || facts.materialScope, 2_000) || '材料范围以本报告引用文件与数据来源清单为准。'
  const timeRule = [metadata.timeBasis && `时间基准为 ${text(metadata.timeBasis)}`, metadata.timeTolerance && `允许时间误差为 ${text(metadata.timeTolerance)}`].filter(Boolean).join('，')
  const stageParts = [
    `本批次处于${paragraph(metadata.stage, '阶段未记录')}，测试地点为${paragraph(metadata.location, '地点未记录')}。`,
    `环境条件：${paragraph(metadata.environment, '未见环境条件记录。')}`,
    metadata.executingOrganization ? `执行单位：${text(metadata.executingOrganization)}。` : '',
    evidenceParagraph(governance.organization, ''), evidenceParagraph(governance.qualityControl, ''),
    evidenceParagraph(governance.safetyConfidentiality, ''), evidenceParagraph(governance.documentControl, '')
  ].filter(Boolean).join('\n\n')
  const processParts = [
    process.initialState && `初始状态：${evidenceParagraph(process.initialState, '')}`,
    process.configuration && `测试构型：${evidenceParagraph(process.configuration, '')}`,
    process.sequence && `执行流程：${evidenceParagraph(process.sequence, '')}`,
    process.dataCollection && `数据采集：${evidenceParagraph(process.dataCollection, '')}`,
    process.interruptions && `中断及恢复：${evidenceParagraph(process.interruptions, '')}`,
    !process.initialState && !process.configuration && !process.sequence && evidenceParagraph(process.statusDescription, '未见完整的初始状态与测试流程记录。')
  ].filter(Boolean).join('\n\n')
  const unclassifiedMeasurements = measurements.filter(item => categoryOf(item) === 'unclassified')
  const unclassifiedSpecial = specialTests.filter(item => categoryOf(item) === 'unclassified')
  const sections = {
    '1': `本报告针对测试对象 ${escaped(metadata.testObjectId)}${metadata.testObjectName ? `（${escaped(metadata.testObjectName)}）` : ''}的 ${escaped(metadata.batchId)} 批次测试开展分析。测试时间范围为 ${escaped(metadata.startTime)} 至 ${escaped(metadata.endTime)}。${timeRule ? `${timeRule}。` : ''}\n\n${paragraph(metadata.purpose, '报告目的未记录。')}\n\n报告范围：${materialScope}\n\n本报告仅依据已列明且可追溯的测试材料和查询结果形成结论。缺失、冲突、截断或超出时间窗的数据均按对应状态披露，不作无依据推断。总体判定统计和编号清单见 6.1 节。`,
    '2': table(['序号', '名称', '类型/编号', '版本/对象', '用途', '证据位置'], refs.map((item, index) => [index + 1, item.name, item.type || item.number || '未记录', item.version || item.object || '未记录', item.purpose || '', item.source])),
    '3': stageParts,
    '4': '本章依据测试任务文件、过程记录、状态记录、异常事件和判定矩阵，对测试初始状态、实施过程及产品状态进行说明。叙述性材料仅用于说明过程和可能原因，不替代结构化测试数据的判定。',
    '4.1': processParts,
    '4.2': noData(subsystems) || table(['子系统', '测试构型', '状态', '关键现象及说明', '影响', '证据来源'], subsystems.map(item => [item.name, item.configuration || '', item.status, item.description || '', item.impact || '', item.source])),
    '4.3': softwareRecords.length
      ? table(['软件名称', '版本', '变更状态', '运行状态', '说明', '证据来源'], softwareRecords.map(item => [item.name, item.version, item.changed === false ? '无变更' : (item.change || '有变更'), item.status, item.description || '', item.source]))
      : (facts.software?.changed === false ? '配套软件无变更；未见影响本批次判定的软件异常记录。' : evidenceParagraph(facts.software?.description, '未见配套软件版本与状态记录。')),
    '4.4': noData(nonconformities, '未发现有证据支持的不合格品（项）。') || table(['编号', '测试项目', '实测值', '限值', '触发规则/事件', '影响', '处置措施', '闭环状态', '证据来源'], nonconformities.map(item => [item.id, item.item, item.measuredValue, item.limit || limitsOf(item), [item.rule, item.eventId].filter(Boolean).join('；'), item.impact || '待评估', item.disposition || '待确认', item.closureStatus || item.status || '待跟踪', item.source])),
    '4.5': noData(supplements, '无。') || table(['编号', '补测/复测内容', '原因', '执行时间', '结果', '与原判定关系', '证据来源'], supplements.map(item => [item.id, item.description, item.reason || '', item.executedAt || '', item.result, item.effectOnJudgement || '', item.source])),
    '4.6': facts.qualityAssurance?.applicable === false
      ? '不适用。'
      : (qualityControls.length ? table(['控制要素', '要求', '落实情况', '确认结果', '证据来源'], qualityControls.map(item => [item.item || item.name, item.requirement || '', item.implementation || item.description || '', item.result || item.status || '', item.source])) : evidenceParagraph(facts.qualityAssurance?.description, '未见质量保障要素控制措施落实记录。')),
    '5': '本章以计划、任务书或细则中的应测项目为基准，与实际测试记录、事件记录及指令日志逐项核对。覆盖性结论不等同于测试结果合格判定。',
    '5.1': noData(coverage) || table(['测试编号', '测试项目', '计划状态', '实际执行', '覆盖结论', '偏离原因', '后续安排', '证据来源'], coverage.map(item => [item.id, item.item || '', item.planned, item.executed, item.status, item.reason || '', item.followUp || '', item.source])),
    '5.2': noData(commands, '无指令场景，以测试编号覆盖情况作为替代检查依据。') || table(['指令编号', '用途', '执行状态', '关联测试', '执行时间', '结果', '证据来源'], commands.map(item => [item.id, item.purpose, item.status, item.testId, item.executedAt || '', item.result || '', item.source])),
    '6': '本章统计值由判定矩阵和结构化数据确定性生成。判定矩阵是分类计数与编号清单的单一事实来源；测量数据和专项分析保留原始单位、限值、样本口径及证据位置。',
    '6.1': `${judgementSummary(matrix)}\n\n${noData(powerPeriods, '未见可核验的通电时段记录。') || table(['通电开始', '通电结束', '持续时间', '测试构型', '异常', '证据来源'], powerPeriods.map(item => [item.start, item.end, item.duration, item.configuration || '', item.anomaly || '无记录', item.source]))}\n\n${table(['测试编号', '测试项目', '实测值', '限值', '单位', '判定', '事件/说明', '证据来源'], matrix.map(item => [item.id, item.item || '', item.measuredValue ?? '', limitsOf(item), item.unit || '', item.judgement, [item.eventId, item.note].filter(Boolean).join('；'), item.source]))}${dataQualityIssues.length ? `\n\n数据质量问题：\n\n${table(['编号', '类型', '问题描述', '受影响记录', '影响', '处置', '状态', '证据来源'], dataQualityIssues.map(item => [item.id, item.type, item.description, item.affectedRecords, item.impact, item.disposition, item.status, item.source]))}` : ''}${openIssues.length ? `\n\n待复核与后续事项：\n\n${table(['编号', '事项', '原因', '责任人', '期限', '状态', '证据来源'], openIssues.map(item => [item.id, item.description, item.reason, item.owner, item.dueDate, item.status, item.source]))}` : ''}`,
    '6.2': measurements.length ? `本批次共汇总 ${measurements.length} 项关键测量记录，并按子系统分别比对。${unclassifiedMeasurements.length ? `其中 ${unclassifiedMeasurements.length} 项未提供可识别的子系统分类，汇总如下：\n\n${measurementTable(unclassifiedMeasurements)}` : ''}` : '无本批次数据。',
    '6.2.1': categorizedSection(measurements, 'power', 'measurement'),
    '6.2.2': categorizedSection(measurements, 'information', 'measurement'),
    '6.2.3': categorizedSection(measurements, 'communication', 'measurement'),
    '6.2.4': categorizedSection(measurements, 'control', 'measurement'),
    '6.2.5': categorizedSection(measurements, 'functional', 'measurement'),
    '6.3': specialTests.length ? `本批次共汇总 ${specialTests.length} 项专项测试，并按所属子系统分别说明。${unclassifiedSpecial.length ? `其中 ${unclassifiedSpecial.length} 项未提供可识别的子系统分类，汇总如下：\n\n${specialTestTable(unclassifiedSpecial)}` : ''}` : '无本批次数据。',
    '6.3.1': categorizedSection(specialTests, 'power', 'special'),
    '6.3.2': categorizedSection(specialTests, 'control', 'special'),
    '6.3.3': categorizedSection(specialTests, 'communication', 'special'),
    '6.3.4': categorizedSection(specialTests, 'functional', 'special'),
    '7': '本章仅记录测试过程材料中能够核验的测试设备、计量校准和软件运行信息。设备或软件问题对数据完整性和判定的影响必须单独说明。',
    '7.1': noData(groundEquipment) || table(['设备名称', '型号/资产编号', '校准有效期', '校准状态', '运行状态', '异常及影响', '处置', '证据来源'], groundEquipment.map(item => [item.name, [item.model, item.assetId].filter(Boolean).join('/'), item.calibrationValidUntil, item.calibrationStatus || '未记录', item.status, [item.anomaly, item.impact].filter(Boolean).join('；') || '无记录', item.disposition || '', item.source])),
    '7.2': noData(groundSoftware) || table(['软件名称', '版本', '运行状态', '异常', '数据影响', '处置', '证据来源'], groundSoftware.map(item => [item.name, item.version, item.status, item.anomaly || item.description || '无记录', item.dataImpact || '未见记录', item.disposition || '', item.source]))
  }
  for (const item of sectionAnalyses) {
    const addition = analysisParagraph(item)
    if (addition && sections[item.sectionKey]) sections[item.sectionKey] = `${sections[item.sectionKey]}\n\n综合分析：\n\n${addition}`
  }
  const templateData = {
    fields: {
      report_name: text(metadata.reportName || `${metadata.testObjectId}测试分析报告`, 200), test_object_id: text(metadata.testObjectId, 100), batch_id: text(metadata.batchId, 100),
      test_period: `${text(metadata.startTime, 100)} 至 ${text(metadata.endTime, 100)}`, test_stage: text(metadata.stage || '未记录', 100), report_version: text(metadata.reportVersion || 'V1.0', 40),
      data_version: text(metadata.dataVersion || '未记录', 100), test_location: text(metadata.location || '未记录', 200), executing_organization: text(metadata.executingOrganization || '未记录', 200)
    },
    tables: {
      judgement_summary: JUDGEMENTS.map(judgement => ({ judgement, ids: matrix.filter(item => item.judgement === judgement).map(item => item.id).join('、'), count: matrix.filter(item => item.judgement === judgement).length })).filter(item => item.count),
      reference_register: refs, subsystem_status: subsystems,
      test_summary: matrix.map(item => ({ id: item.id, item: item.item || '', measuredValue: item.measuredValue ?? '', limits: limitsOf(item), unit: item.unit || '', judgement: item.judgement, eventId: item.eventId || '', note: item.note || '', source: item.source })),
      nonconformities, coverage, command_coverage: commands, power_periods: powerPeriods, measurements, special_tests: specialTests,
      ground_equipment: groundEquipment, ground_software: groundSoftware, data_quality: dataQualityIssues, open_issues: openIssues
    }
  }
  return { spec: clone(spec), facts, outline: spec.sections.map(item => ({ title: `${item.key} ${item.title}`, level: item.level, reportKey: item.key })), sections, analysisMatrix: matrix, templateData, validation }
}

function createReportSpecManager({ directory }) {
  let specs = []
  async function load() {
    const entries = await fs.readdir(directory, { withFileTypes: true }).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error))
    specs = []
    for (const entry of entries.filter(item => item.isFile() && item.name.toLowerCase().endsWith('.json')).sort((a, b) => a.name.localeCompare(b.name))) {
      const spec = JSON.parse(await fs.readFile(path.join(directory, entry.name), 'utf8'))
      if (spec?.id && spec?.compiler) specs.push(spec)
    }
  }
  function get(id) { const spec = specs.find(item => item.id === id); return spec ? clone(spec) : null }
  function list() { return specs.map(spec => ({ id: spec.id, version: spec.version, name: spec.name, description: spec.description, templateId: spec.templateId, sections: spec.sections.length, fixedPhrases: spec.fixedPhrases.length, tables: spec.tables.length })) }
  function validate(specId, facts) { const spec = specs.find(item => item.id === specId); if (!spec) throw Object.assign(new Error('报告规范不存在。'), { code: 'REPORT_SPEC_NOT_FOUND' }); const { facts: _facts, ...review } = validateFacts(spec, facts); return review }
  function compile(specId, facts) { const spec = specs.find(item => item.id === specId); if (!spec) throw Object.assign(new Error('报告规范不存在。'), { code: 'REPORT_SPEC_NOT_FOUND' }); if (spec.compiler === 'test_analysis_v1') return compileTestAnalysis(spec, facts); throw Object.assign(new Error('报告规范编译器不可用。'), { code: 'REPORT_SPEC_COMPILER_NOT_FOUND' }) }
  return { compile, get, list, load, validate }
}

module.exports = { JUDGEMENTS, createReportSpecManager }
