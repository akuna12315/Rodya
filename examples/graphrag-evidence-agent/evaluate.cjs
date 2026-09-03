#!/usr/bin/env node
const fs = require('node:fs/promises')
const path = require('node:path')
const { answerQuestion, baselineFromRoot } = require('../../extensions/evidence-graph/engine.cjs')

function options(argv) { const result = {}; for (let index = 0; index < argv.length; index += 1) if (argv[index].startsWith('--')) result[argv[index].slice(2)] = argv[++index]; return result }
async function main() {
  const input = options(process.argv.slice(2)); if (!input.graph || !input.questions || !input.data || !input.output) throw new Error('需要 --graph --questions --data --output')
  const graph = JSON.parse(await fs.readFile(input.graph, 'utf8')); const questions = JSON.parse(await fs.readFile(input.questions, 'utf8')); const rows = []
  for (const question of questions) {
    const answer = answerQuestion(graph, question.question); const baseline = await baselineFromRoot(input.data, question.question)
    rows.push({ question_id: question.question_id, question: question.question, graph_answer: answer.answer, evidence: answer.evidence, graph_retrieval: { nodes: answer.subgraph.nodes.length, edges: answer.subgraph.edges.length }, lexical_baseline: baseline })
  }
  await fs.mkdir(path.dirname(path.resolve(input.output)), { recursive: true }); await fs.writeFile(input.output, `${JSON.stringify({ generated_at: new Date().toISOString(), questions: rows }, null, 2)}\n`, 'utf8')
  console.log(JSON.stringify({ ok: true, output: path.resolve(input.output), questions: rows.length }, null, 2))
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
