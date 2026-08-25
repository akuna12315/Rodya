function createProjectRunQueue() {
  const queues = new Map()

  function enqueue(key, task) {
    const queueKey = key || '__global__'
    const previous = queues.get(queueKey) || Promise.resolve()
    const run = previous.then(task)
    const tail = run.catch(() => {})
    queues.set(queueKey, tail)
    tail.then(() => { if (queues.get(queueKey) === tail) queues.delete(queueKey) })
    return run
  }

  return { enqueue, pendingKeys: () => [...queues.keys()] }
}

module.exports = { createProjectRunQueue }
