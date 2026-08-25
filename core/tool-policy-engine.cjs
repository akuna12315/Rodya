const path = require('node:path')
const { createToolRegistry } = require('./tool-registry.cjs')

const DECISION_PRIORITY = Object.freeze({ allow: 0, require_approval: 1, deny: 2 })
const RISK_PRIORITY = Object.freeze({ low: 0, medium: 1, high: 2, critical: 3 })
const PROTECTED_PATH_PREFIXES = ['.git', '.dashou']
const SENSITIVE_FILE_NAMES = new Set(['.env', '.env.local', '.env.production', '.env.development', '.npmrc', '.pypirc', 'id_rsa', 'id_ed25519', 'credentials', 'credentials.json', 'service-account.json'])
const SENSITIVE_FILE_EXTENSIONS = new Set(['.pem', '.key', '.p12', '.pfx'])

function normalizeRelativePath(value) { return String(value || '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase() }
function protectedPath(value) {
  const normalized = normalizeRelativePath(value)
  const segments = normalized.split('/').filter(Boolean)
  return PROTECTED_PATH_PREFIXES.some(prefix => segments.includes(prefix))
}
function sensitivePath(value) {
  const normalized = normalizeRelativePath(value)
  const base = path.posix.basename(normalized)
  return base === '.env' || base.startsWith('.env.') || SENSITIVE_FILE_NAMES.has(base) || SENSITIVE_FILE_EXTENSIONS.has(path.posix.extname(base))
}

function higherRisk(left = 'low', right = 'low') {
  return RISK_PRIORITY[right] > RISK_PRIORITY[left] ? right : left
}

function policyResult(decision, risk, reason, rule, extra = {}) {
  return { decision, risk, reason, rule, matchedRules: [rule], ...extra }
}

function commandPolicy(command) {
  const text = String(command || '').trim()
  if (!text) return policyResult('deny', 'high', '命令不能为空。', 'core.command.empty')
  const catastrophic = [
    /(^|[;&|]\s*)rm\b(?=[^\r\n]*(?:-[a-z]*r[a-z]*|--recursive))(?=[^\r\n]*(?:-[a-z]*f[a-z]*|--force))[^\r\n]*\s+(?:--\s+)?(\/|~)(\s|$)/i,
    /\b(format\s+[a-z]:|diskpart\b|mkfs(?:\.|\s)|dd\s+if=.*\s+of=\/dev\/)/i,
    /\b(remove-item|del|rmdir)\b(?=[^\r\n]*(?:[a-z]:\\|\/))(?=[^\r\n]*(?:-recurse|\/s|\/q))/i,
    /\b(shutdown|reboot|restart-computer|stop-computer)\b/i,
    /:\(\)\s*\{\s*:\|:\s*&\s*\}\s*;\s*:/
  ]
  if (catastrophic.some(pattern => pattern.test(text))) return policyResult('deny', 'critical', '命令包含可能破坏系统、磁盘或工作区之外数据的操作。', 'core.command.catastrophic')
  if (/(?:^|[;&|]\s*)\b(?:sqlplus|sqlcl|rman|expdp|impdp)\b/i.test(text)) return policyResult('deny', 'critical', '禁止通过 Shell 数据库客户端绕过 Oracle 只读工具、Schema 白名单和查询审计。', 'core.command.database_client_bypass')
  const credentialRead = /\b(?:cat|type|more|less|head|tail|get-content|gc)\b[^\r\n]*(?:\.env(?:\.[\w.-]+)?|\.npmrc|\.pypirc|id_(?:rsa|ed25519)|credentials(?:\.json)?|service-account\.json|\.(?:pem|key|p12|pfx))\b/i
  if (credentialRead.test(text)) return policyResult('deny', 'critical', '命令试图绕过文件工具读取凭证、私钥或环境密钥。', 'core.command.sensitive_file_read')
  const trustedRuntimeVersionCommands = new Set([
    `${JSON.stringify(process.execPath)} --version`,
    `${JSON.stringify(process.execPath)} -v`,
    ...(/\s/.test(process.execPath) ? [] : [`${process.execPath} --version`, `${process.execPath} -v`])
  ])
  if (trustedRuntimeVersionCommands.has(text)) return policyResult('allow', 'low', '命令只读取当前受信任 Node 运行时的版本。', 'core.command.trusted_runtime_version')
  const approvalRules = [
    { pattern: /\b(rm|rmdir|del|erase|remove-item)\b/i, risk: 'high', reason: '命令包含删除操作。', rule: 'core.command.delete' },
    { pattern: /\bgit\s+(add|reset|clean|push|pull|fetch|clone|commit|checkout|switch|restore|rebase|merge|tag|stash|branch)\b/i, risk: 'high', reason: '命令会修改 Git 状态、工作区、历史或访问远端。', rule: 'core.command.git_mutation' },
    { pattern: /\b(curl|wget|invoke-webrequest|invoke-restmethod|start-bitstransfer|bitsadmin|certutil|irm|iwr|ssh|scp|sftp|ftp|nc|ncat|telnet)\b/i, risk: 'high', reason: '命令包含网络访问或数据传输。', rule: 'core.command.network' },
    { pattern: /\b(npm\s+(install|i|ci|publish)|pnpm\s+(add|install|publish)|yarn\s+(add|install|publish)|(?:uv\s+)?pip\s+install|poetry\s+add|cargo\s+install|apt(?:-get)?\s+install|dnf\s+install|yum\s+install)\b/i, risk: 'medium', reason: '命令会安装依赖或发布软件包。', rule: 'core.command.package_mutation' },
    { pattern: /(?:^|\s)(?:>|>>)(?:\s|[^&|])|\b(set-content|add-content|out-file|tee|sed\s+-i|move-item|copy-item)\b/i, risk: 'high', reason: 'Shell 写入可能覆盖文件或越过项目路径边界。', rule: 'core.command.file_mutation' },
    { pattern: /\b(powershell|pwsh)\b[^\r\n]*\s-(?:encodedcommand|enc|command|c)\b|\b(cmd\s+\/c|bash\s+-c|sh\s+-c|python(?:3)?\s+-c|node\s+-e)\b/i, risk: 'high', reason: '命令通过解释器执行内联代码，静态规则无法完整审查。', rule: 'core.command.inline_interpreter' },
    { pattern: /\b(chmod|chown|icacls|takeown|reg\s+(add|delete)|sc\s+(create|delete|config)|taskkill|kill\s+-9)\b/i, risk: 'high', reason: '命令会修改权限、系统配置、服务或进程状态。', rule: 'core.command.system_mutation' },
    { pattern: /\b(sudo|runas|start-process\b[^\r\n]*-verb\s+runas)\b/i, risk: 'high', reason: '命令请求提升系统权限。', rule: 'core.command.privilege_escalation' },
    { pattern: /(?:&&|\|\||[;|`]|\$\(|\r|\n)/, risk: 'high', reason: '命令包含组合执行、管道或命令替换，必须整体人工复核。', rule: 'core.command.shell_composition' },
    { pattern: /(?:^|\s)(?:\.\.)(?:[\\/]|\s|$)|(?:^|\s)(?:[a-z]:\\|\/)/i, risk: 'high', reason: '命令包含项目外路径或路径逃逸迹象。', rule: 'core.command.external_path' },
    { pattern: /\b(?:env|printenv|set)\s*$|\bget-childitem\s+env:/i, risk: 'high', reason: '命令可能枚举进程环境变量。', rule: 'core.command.environment_enumeration' },
    { pattern: /\b(?:npm|pnpm|yarn)\s+(?:test|run|exec|dlx)\b|\b(?:pytest|tox|nox|gradle|mvn|cargo\s+(?:test|build)|go\s+(?:test|build))\b/i, risk: 'medium', reason: '项目脚本、构建和测试可以执行仓库内定义的任意代码。', rule: 'core.command.project_script' }
  ]
  const matched = approvalRules.filter(rule => rule.pattern.test(text))
  if (matched.length) {
    const risk = matched.reduce((current, rule) => higherRisk(current, rule.risk), 'low')
    return policyResult('require_approval', risk, [...new Set(matched.map(rule => rule.reason))].join('；'), matched[0].rule, { matchedRules: matched.map(rule => rule.rule) })
  }
  return policyResult('require_approval', 'medium', '命令不在自动执行白名单中；在具备 OS 沙箱前必须人工审核。', 'core.command.unclassified')
}

function sanitizedArguments(toolName, args = {}) {
  const output = {}
  for (const [key, value] of Object.entries(args || {}).slice(0, 40)) {
    if (key === 'content') {
      output.contentChars = String(value || '').length
      output.contentBytes = Buffer.byteLength(String(value || ''), 'utf8')
    } else if (/api.?key|authorization|token|secret|password/i.test(key)) output[key] = '[redacted]'
    else if (typeof value === 'string') output[key] = value.slice(0, key === 'command' ? 4000 : 1000)
    else if (typeof value === 'number' || typeof value === 'boolean' || value == null) output[key] = value
    else output[key] = '[structured value omitted]'
  }
  return { toolName, arguments: output }
}

function createToolPolicyEngine({ getRoots, runPolicyHooks, logger, toolRegistry = null }) {
  const registry = toolRegistry || createToolRegistry({ getRoots })
  const counters = { evaluated: 0, allowed: 0, approvalRequired: 0, denied: 0 }

  function coreDecision({ toolName, args = {}, activeRootId }) {
    const tool = registry.get(toolName)
    if (!tool) return { decision: 'deny', risk: 'high', reason: '工具没有注册到 Tool Registry。', rule: 'core.tool.unknown' }
    if (tool.scope === 'active_project' && args.rootId !== activeRootId) return { decision: 'deny', risk: 'high', reason: '工具目标项目与当前活动项目不一致。', rule: 'core.project.scope' }
    if (args.rootId && !getRoots().some(root => root.id === args.rootId)) return { decision: 'deny', risk: 'high', reason: '工具引用了未授权的工作区根目录。', rule: 'core.workspace.unknown_root' }
    if (tool.policy.protectedPathArgument && protectedPath(args[tool.policy.protectedPathArgument])) return { decision: 'deny', risk: 'critical', reason: 'Agent 不允许写入 .git 或 .dashou 控制目录。', rule: 'core.path.protected_control_directory' }
    if (tool.policy.protectedReadPathArgument && protectedPath(args[tool.policy.protectedReadPathArgument])) return { decision: 'deny', risk: 'high', reason: 'Agent 必须通过专用 Git、Skill 或配置工具访问控制目录，不能用普通文件工具直接读取。', rule: 'core.path.protected_control_read' }
    if (tool.policy.sensitivePathArgument && sensitivePath(args[tool.policy.sensitivePathArgument])) return { decision: 'deny', risk: 'critical', reason: 'Agent 不允许读取可能包含凭证、私钥或环境密钥的文件。', rule: 'core.path.sensitive_file' }
    if (tool.policy.defaultDecision === 'dynamic') {
      if (tool.policy.evaluator !== 'shell_command') return { decision: 'deny', risk: 'high', reason: '工具引用了未知的动态策略评估器。', rule: 'core.tool.unknown_evaluator' }
      const dynamic = commandPolicy(args.command)
      return { ...dynamic, risk: higherRisk(tool.policy.baseRisk, dynamic.risk), registeredPolicy: { ...tool.policy } }
    }
    if (tool.policy.kind === 'project_write') return { decision: tool.policy.defaultDecision, risk: tool.policy.risk, reason: tool.policy.reason || '写入操作仍受项目路径边界和工具级检查保护。', rule: 'core.tool.project_write', registeredPolicy: { ...tool.policy } }
    return { decision: tool.policy.defaultDecision, risk: tool.policy.risk, reason: tool.policy.reason || '只读或受限的项目内操作。', rule: 'core.tool.default', registeredPolicy: { ...tool.policy } }
  }

  async function evaluate(input = {}) {
    const core = coreDecision(input)
    let final = { ...core, source: 'core' }
    let hookResult = { decision: 'allow', risk: 'low', reasons: [], executions: [] }
    if (core.decision !== 'deny') {
      hookResult = await runPolicyHooks?.({
        rootId: input.activeRootId,
        runId: input.runId || null,
        taskId: input.taskId || null,
        policyInput: {
          event: 'tool.policy',
          tool: sanitizedArguments(input.toolName, input.args),
          context: { rootId: input.activeRootId, runId: input.runId || null, taskId: input.taskId || null, approvalMode: input.approvalMode || 'manual' }
        }
      }) || hookResult
      if (DECISION_PRIORITY[hookResult.decision] > DECISION_PRIORITY[final.decision]) final = { decision: hookResult.decision, risk: higherRisk(final.risk, hookResult.risk), reason: hookResult.reasons?.join('；') || '安全策略 Hook 要求限制本次调用。', rule: 'hook.tool.policy', source: 'hook' }
      if (RISK_PRIORITY[hookResult.risk] > RISK_PRIORITY[final.risk]) final = { ...final, risk: hookResult.risk, reason: hookResult.reasons?.join('；') || final.reason, rule: hookResult.reasons?.length ? 'hook.tool.policy_risk' : final.rule, source: hookResult.reasons?.length ? 'hook' : final.source }
    }
    if (final.risk === 'critical' && final.decision !== 'deny') final = { ...final, decision: 'deny', reason: `${final.reason || '策略报告严重风险。'}；严重风险不允许由 Agent 执行。`, rule: 'core.risk.critical_denied' }
    else if (final.risk === 'high' && final.decision === 'allow') final = { ...final, decision: 'require_approval', reason: `${final.reason || '策略报告高风险。'}；高风险操作必须由用户复核。`, rule: 'core.risk.high_requires_approval' }
    counters.evaluated++
    if (final.decision === 'deny') counters.denied++
    else if (final.decision === 'require_approval') counters.approvalRequired++
    else counters.allowed++
    const result = { ...final, core, hooks: hookResult.executions || [], evaluatedAt: new Date().toISOString() }
    await logger?.log('policy', `tool.${final.decision}`, { toolName: input.toolName, rootId: input.activeRootId, decision: final.decision, risk: final.risk, reason: final.reason, rule: final.rule, hookCount: result.hooks.length }, { runId: input.runId || null, level: final.decision === 'deny' ? 'warn' : 'info' })
    return result
  }

  function describe() {
    return {
      enabled: true,
      decisions: ['allow', 'require_approval', 'deny'],
      riskLevels: ['low', 'medium', 'high', 'critical'],
      protectedPaths: [...PROTECTED_PATH_PREFIXES],
      sensitiveFiles: [...SENSITIVE_FILE_NAMES, ...SENSITIVE_FILE_EXTENSIONS].sort(),
      tools: registry.describe(),
      projectScopedTools: registry.describe().filter(tool => tool.scope === 'active_project').map(tool => tool.name),
      counters: { ...counters },
      note: '注册策略提供基础风险与副作用，调用参数决定动态风险；高风险至少人工审核，严重风险拒绝。内置规则不可关闭，tool.policy Hook 只能提高限制等级。'
    }
  }

  return { describe, evaluate }
}

module.exports = { commandPolicy, createToolPolicyEngine, protectedPath, sanitizedArguments, sensitivePath }
