#!/usr/bin/env node
const fs = require('node:fs/promises')
const path = require('node:path')
const { answerQuestion, baselineFromRoot, buildGraph, mergeGraphs, validateGraph } = require('./engine.cjs')

function args(argv) { const [command, ...rest] = argv; const options = {}; for (let i = 0; i < rest.length; i += 1) if (rest[i].startsWith('--')) options[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true; return { command, options } }
async function writeJson(file, value) { await fs.mkdir(path.dirname(path.resolve(file)), { recursive: true }); await fs.writeFile(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8') }
async function main() {
  const { command, options } = args(process.argv.slice(2)); const graphFile = options.graph || 'outputs/evidence-graph.json'
  if (command === 'build') { if (!options.data) throw new Error('需要 --data <资料目录>'); const graph = await buildGraph(path.resolve(options.data)); await writeJson(graphFile, graph); console.log(JSON.stringify({ ok: true, graph: path.resolve(graphFile), validation: validateGraph(graph) }, null, 2)); return }
  if (command === 'update') { if (!options.data) throw new Error('需要 --data <增量资料目录>'); const existing = JSON.parse(await fs.readFile(graphFile, 'utf8')); const incoming = await buildGraph(path.resolve(options.data)); const merged = mergeGraphs(existing, incoming); await writeJson(graphFile, merged.graph); console.log(JSON.stringify({ ok: true, ...merged.report, validation: validateGraph(merged.graph) }, null, 2)); return }
  const graph = JSON.parse(await fs.readFile(graphFile, 'utf8'))
  if (command === 'validate') { console.log(JSON.stringify(validateGraph(graph), null, 2)); return }
  if (command === 'answer') { if (!options.question) throw new Error('需要 --question <问题>'); const result = answerQuestion(graph, options.question); if (!options.debug) delete result.subgraph; console.log(JSON.stringify({ ok: true, ...result }, null, 2)); return }
  if (command === 'baseline') { if (!options.data || !options.question) throw new Error('需要 --data 和 --question'); console.log(JSON.stringify({ ok: true, chunks: await baselineFromRoot(path.resolve(options.data), options.question) }, null, 2)); return }
  throw new Error('用法：cli.cjs build|answer|update|validate|baseline [--data DIR] [--graph FILE] [--question TEXT]')
}
main().catch(error => { console.error(JSON.stringify({ ok: false, error: error.message }, null, 2)); process.exitCode = 1 })
