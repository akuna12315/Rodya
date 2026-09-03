const fs = require('node:fs/promises')
const path = require('node:path')
const { answerQuestion, buildGraph, mergeGraphs, validateGraph } = require('../extensions/evidence-graph/engine.cjs')

function inside(parent, candidate) {
  const relative = path.relative(parent, candidate)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

function createEvidenceGraphManager({ getRoot }) {
  async function rootPath(rootId, { writable = false } = {}) {
    const root = getRoot(rootId)
    if (!root) throw Object.assign(new Error('资源根目录不存在。'), { code: 'ROOT_NOT_FOUND' })
    if (writable && (root.kind !== 'project' || !root.permissions?.includes('write'))) throw Object.assign(new Error('图谱产物只能写入具有写权限的当前项目。'), { code: 'PERMISSION_DENIED' })
    if (!root.permissions?.includes('read')) throw Object.assign(new Error('资源根目录没有读取权限。'), { code: 'PERMISSION_DENIED' })
    const real = await fs.realpath(root.path).catch(() => null)
    if (!real) throw Object.assign(new Error('资源根目录不可访问。'), { code: 'ROOT_NOT_FOUND' })
    return real
  }
  async function outputFile(rootId, relativePath) {
    if (typeof relativePath !== 'string' || !relativePath.trim() || path.isAbsolute(relativePath)) throw Object.assign(new Error('outputPath 必须是项目内相对路径。'), { code: 'INVALID_INPUT' })
    const root = await rootPath(rootId, { writable: true }); const file = path.resolve(root, relativePath)
    if (!inside(root, file)) throw Object.assign(new Error('图谱输出路径超出项目目录。'), { code: 'PATH_OUTSIDE_ROOT' })
    await fs.mkdir(path.dirname(file), { recursive: true })
    const parentReal = await fs.realpath(path.dirname(file)); const existingReal = await fs.realpath(file).catch(() => null)
    if (!inside(root, parentReal) || (existingReal && !inside(root, existingReal))) throw Object.assign(new Error('图谱输出路径通过符号链接超出项目目录。'), { code: 'PATH_OUTSIDE_ROOT' })
    return file
  }
  async function graphFile(rootId, relativePath, { writable = false } = {}) {
    if (typeof relativePath !== 'string' || !relativePath.trim() || path.isAbsolute(relativePath)) throw Object.assign(new Error('graphPath 必须是项目内相对路径。'), { code: 'INVALID_INPUT' })
    const root = await rootPath(rootId, { writable }); const file = path.resolve(root, relativePath); const real = await fs.realpath(file).catch(() => null)
    if (!real || !inside(root, real)) throw Object.assign(new Error('图谱文件不存在或超出项目目录。'), { code: 'NOT_FOUND' }); return real
  }
  const wrap = action => async input => { try { return { ok: true, data: await action(input) } } catch (error) { return { ok: false, error: { code: error.code || 'EVIDENCE_GRAPH_ERROR', message: error.message } } } }
  return {
    build: wrap(async input => {
      const dataRoot = await rootPath(input.dataRootId); const output = await outputFile(input.rootId, input.outputPath || '.rodya/evidence-graph.json')
      const graph = await buildGraph(dataRoot, { dataRootLabel: getRoot(input.dataRootId)?.label }); await fs.writeFile(output, `${JSON.stringify(graph, null, 2)}\n`, 'utf8')
      return { graphPath: input.outputPath || '.rodya/evidence-graph.json', validation: validateGraph(graph) }
    }),
    update: wrap(async input => {
      const dataRoot = await rootPath(input.dataRootId); const file = await graphFile(input.rootId, input.graphPath || '.rodya/evidence-graph.json', { writable: true })
      const existing = JSON.parse(await fs.readFile(file, 'utf8')); const incoming = await buildGraph(dataRoot, { dataRootLabel: getRoot(input.dataRootId)?.label }); const merged = mergeGraphs(existing, incoming)
      await fs.writeFile(file, `${JSON.stringify(merged.graph, null, 2)}\n`, 'utf8'); return { graphPath: input.graphPath || '.rodya/evidence-graph.json', ...merged.report, validation: validateGraph(merged.graph) }
    }),
    query: wrap(async input => { const graphPath = input.graphPath || '.rodya/evidence-graph.json'; const file = await graphFile(input.rootId, graphPath); const graph = JSON.parse(await fs.readFile(file, 'utf8')); const answer = answerQuestion(graph, input.question); return { graphPath, answer: answer.answer, evidence: answer.evidence, invoice: answer.invoice || null, retrieved: { nodes: answer.subgraph.nodes.length, edges: answer.subgraph.edges.length } } }),
    validate: wrap(async input => { const file = await graphFile(input.rootId, input.graphPath || '.rodya/evidence-graph.json'); return validateGraph(JSON.parse(await fs.readFile(file, 'utf8'))) })
  }
}

module.exports = { createEvidenceGraphManager }
