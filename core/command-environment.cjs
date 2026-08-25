const SENSITIVE_COMMAND_ENV = /(?:^|_)(?:API_?KEY|TOKEN|SECRET|PASSWORD|PASSWD|AUTHORIZATION|PRIVATE_?KEY|CREDENTIALS?)(?:$|_)/i

function createCommandEnvironment(source = process.env) {
  const env = {}
  for (const [key, value] of Object.entries(source || {})) {
    if (SENSITIVE_COMMAND_ENV.test(key) || /^AWS_(?:ACCESS_KEY_ID|SECRET_ACCESS_KEY|SESSION_TOKEN)$/i.test(key)) continue
    if (/^(?:DASHOU_SESSION_TOKEN|DASHOU_LLM_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GITHUB_TOKEN|NPM_TOKEN)$/i.test(key)) continue
    if (/^(?:BASH_ENV|ENV|NODE_OPTIONS|LD_PRELOAD|LD_LIBRARY_PATH|DYLD_INSERT_LIBRARIES|DYLD_LIBRARY_PATH|PYTHONSTARTUP|RUBYOPT|PERL5OPT|GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+))$/i.test(key)) continue
    env[key] = value
  }
  return { ...env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', LANG: env.LANG || 'C.UTF-8', LC_ALL: env.LC_ALL || 'C.UTF-8' }
}

module.exports = { createCommandEnvironment }
