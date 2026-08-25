function deriveProposalTaskStatus(statuses = []) {
  if (!statuses.length) return null
  if (statuses.some(status => status === 'pending')) return 'needs_approval'
  if (statuses.some(status => status === 'running')) return 'in_progress'
  if (statuses.some(status => ['failed', 'timed_out'].includes(status))) return 'failed'
  if (statuses.some(status => status === 'cancelled')) return 'cancelled'
  if (statuses.some(status => ['rejected', 'stopped', 'interrupted'].includes(status))) return 'blocked'
  return 'completed'
}

module.exports = { deriveProposalTaskStatus }
