<template>
  <main
    :class="['codex-shell', { 'workbench-open': workbenchOpen, 'wallpaper-active': wallpaperActive }]"
    :style="shellStyle"
  >
    <WallpaperLayer v-if="wallpaperActive" :config="displayAppearance" :asset-url="activeWallpaperUrl" />
    <aside class="project-sidebar">
      <div class="brand-row">
        <img :src="logoUrl" alt="罗佳 Rodya" />
        <div><strong>Rodya</strong><span>罗佳 · Coding Agent</span></div>
      </div>
      <el-button class="new-project" @click="addDialogOpen = true"
        >＋ 添加目录</el-button
      >
      <div class="sidebar-label">项目</div>
      <div class="project-list">
        <div
          v-for="project in projects"
          :key="project.id"
          class="project-row"
        >
          <button
            :disabled="streaming"
            :class="[
              'project-item',
              { active: selectedProjectId === project.id },
            ]"
            @click="selectProject(project.id)"
          >
            <span class="project-avatar">{{
              project.label.slice(0, 1).toUpperCase()
            }}</span>
            <span class="project-copy"
              ><strong>{{ project.label }}</strong
              ><small>{{
                projectStates[project.id]?.goal?.summary || "新项目"
              }}</small></span
            >
            <span v-if="runningProjectId === project.id" class="running-dot" />
          </button>
          <button
            class="root-remove-button"
            type="button"
            :disabled="streaming"
            :aria-label="`从罗佳移除项目 ${project.label}`"
            title="从罗佳移除（不会删除本地文件）"
            @click.stop="removeWorkspaceRoot(project)"
          >
            移除
          </button>
        </div>
        <el-empty
          v-if="!projects.length"
          description="还没有项目"
          :image-size="52"
        />
      </div>
      <template v-if="resources.length"
        ><div class="sidebar-label resource-label">附加资源</div>
        <div class="resource-list">
          <div v-for="resource in resources" :key="resource.id">
            <span>{{
              resource.kind === "data"
                ? "数据"
                : resource.kind === "docs"
                  ? "文档"
                  : "共享"
            }}</span
            ><strong>{{ resource.label }}</strong
            ><button
              class="root-remove-button"
              type="button"
              :disabled="streaming"
              :aria-label="`从罗佳移除${resource.label}`"
              title="从罗佳移除（不会删除本地文件）"
              @click.stop="removeWorkspaceRoot(resource)"
            >
              移除
            </button>
          </div>
        </div></template
      >
      <div class="sidebar-bottom">
        <button @click="openDiagnostics">运行诊断</button>
        <button @click="openSettings">设置</button>
      </div>
    </aside>

    <section class="conversation-shell">
      <template v-if="selectedProject">
        <header class="conversation-header">
          <div>
            <h1>{{ selectedProject.label }}</h1>
            <p>{{ selectedProject.path }}</p>
          </div>
          <div class="header-meta">
            <el-button size="small" plain @click="openGit">Git</el-button
            ><el-button size="small" plain @click="documentsOpen = true"
              >文档（{{ documents.length }}）</el-button
            ><el-button
              size="small"
              plain
              @click="workbenchOpen ? closeWorkbench() : openWorkbench()"
              >{{ workbenchOpen ? "工作台已打开" : "工作台" }}</el-button
            ><el-button
              v-if="pendingApprovalCount"
              size="small"
              type="primary"
              :loading="approvingAll"
              @click="approveAll"
              >全部同意（{{ pendingApprovalCount }}）</el-button
            ><span>{{ agentSettings.model || "未配置模型" }}</span>
          </div>
        </header>

        <div v-if="activePlanMessage" class="plan-progress-dock">
          <div
            :class="[
              'plan-progress-card',
              `plan-phase-${activePlanMessage.phase || 'executing'}`,
            ]"
          >
            <button
              class="plan-progress-header"
              type="button"
              :aria-expanded="Boolean(activePlanMessage.expanded)"
              @click="activePlanMessage.expanded = !activePlanMessage.expanded"
            >
              <span class="plan-progress-icon">{{
                planPhaseIcon(activePlanMessage)
              }}</span>
              <span class="plan-progress-copy">
                <strong>{{ planProgressTitle(activePlanMessage) }}</strong>
                <small>{{ planProgressSummary(activePlanMessage) }}</small>
              </span>
              <span
                v-if="planProgress(activePlanMessage).total"
                class="plan-progress-count"
              >
                {{ planProgress(activePlanMessage).completed }}/{{ planProgress(activePlanMessage).total }}
              </span>
              <b>{{ activePlanMessage.expanded ? "⌃" : "⌄" }}</b>
            </button>
            <div
              v-if="planProgress(activePlanMessage).total"
              class="plan-progress-track"
              role="progressbar"
              :aria-valuenow="planProgress(activePlanMessage).percent"
              aria-valuemin="0"
              aria-valuemax="100"
            >
              <span
                :style="{
                  width: `${planProgress(activePlanMessage).percent}%`,
                }"
              />
            </div>
            <div
              v-if="activePlanMessage.expanded"
              class="plan-progress-steps"
            >
              <div
                v-for="(step, index) in activePlanMessage.plan?.steps || []"
                :key="step.id || index"
                :class="[
                  'plan-progress-step',
                  `plan-step-${step.status || 'pending'}`,
                ]"
              >
                <span>{{ planStepIcon(step.status) }}</span>
                <div>
                  <strong>{{ index + 1 }}. {{ step.title }}</strong>
                  <small v-if="step.status === 'skipped' && step.reason">{{
                    step.reason
                  }}</small>
                  <small v-else>{{ planStepStatusLabel(step.status) }}</small>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div
          ref="messageScroller"
          class="message-scroller"
          @scroll.passive="handleMessageScroll"
          @wheel.passive="handleHistoryWheel"
        >
          <div v-if="taskState.historyFoldedCount" class="history-folded">
            <span v-if="historyLoading">正在加载更早的消息…</span>
            <span v-else
              >还有 {{ taskState.historyFoldedCount }} 条较早消息，到达顶部后继续向上滚动即可显示。</span
            >
          </div>
          <div v-if="!messages.length && !streaming" class="conversation-empty">
            <img :src="logoUrl" alt="罗佳 Rodya" />
            <h2>从一个任务开始</h2>
            <p>
              描述你想完成的结果。罗佳会自动维护这个项目的目标、任务、上下文和工具反馈。
            </p>
          </div>

          <article
            v-for="message in displayMessages"
            :key="message.id"
            :class="['message-row', `message-${message.role}`]"
          >
            <div v-if="message.role === 'user'" class="user-bubble">
              {{ message.content }}
            </div>
            <div
              v-else-if="message.role === 'assistant'"
              class="assistant-message"
            >
              <div class="assistant-avatar"><img :src="logoUrl" alt="" /></div>
              <MarkdownRenderer :content="message.content || ''" />
            </div>
            <div
              v-else-if="message.role === 'tool_group'"
              :class="[
                'tool-card',
                'tool-group-card',
                `tool-${message.status}`,
              ]"
            >
              <button class="tool-title" @click="toggleToolGroup(message)">
                <span class="tool-icon">{{ toolIcon(message) }}</span
                ><strong
                  >{{ toolLabel(message.name) }} ×
                  {{ message.items.length }}</strong
                ><span>{{ toolGroupSummary(message) }}</span
                ><small>{{ toolGroupDuration(message) }}</small
                ><b>{{ isToolGroupExpanded(message) ? "⌃" : "⌄" }}</b>
              </button>
              <div v-if="isToolGroupExpanded(message)" class="tool-group-items">
                <div
                  v-for="(item, index) in message.items"
                  :key="item.id"
                  class="tool-group-item"
                >
                  <button @click="item.expanded = !item.expanded">
                    <span>{{ index + 1 }}</span
                    ><code>{{ toolItemSummary(item) }}</code
                    ><small>{{ toolStatusLabel(item.status) }}</small
                    ><b>{{ item.expanded ? "⌃" : "⌄" }}</b>
                  </button>
                  <div v-if="item.expanded" class="tool-details">
                    <section v-if="item.arguments">
                      <label>调用参数</label>
                      <pre>{{ pretty(item.arguments) }}</pre>
                    </section>
                    <section v-if="item.result">
                      <label>调用结果</label>
                      <pre>{{ pretty(item.result) }}</pre>
                    </section>
                  </div>
                </div>
              </div>
            </div>
            <div
              v-else-if="message.role === 'tool'"
              :class="['tool-card', `tool-${message.status || 'succeeded'}`]"
            >
              <button
                class="tool-title"
                @click="message.expanded = !message.expanded"
              >
                <span class="tool-icon">{{ toolIcon(message) }}</span
                ><strong>{{ toolLabel(message.name) }}</strong
                ><span>{{
                  message.summary || toolStatusLabel(message.status)
                }}</span
                ><small>{{
                  message.durationMs ? `${message.durationMs} ms` : ""
                }}</small
                ><b>{{ message.expanded ? "⌃" : "⌄" }}</b>
              </button>
              <button
                v-if="canPreviewTool(message)"
                class="tool-workbench-button"
                type="button"
                @click="openToolInWorkbench(message)"
              >
                在工作台打开
              </button>
              <div
                v-if="message.name === 'propose_command' && message.command"
                class="inline-command-result"
              >
                <div class="inline-command-line">
                  <code>{{ message.command }}</code
                  ><span>{{ commandStatusLabel(message.commandStatus) }}</span>
                </div>
                <small
                  v-if="message.commandExecutionMode === 'sandbox'"
                  class="policy-warning"
                  >Bubblewrap 沙箱 · 当前项目与临时目录可写 · 网络已隔离</small
                >
                <small
                  v-if="message.commandPolicy?.decision === 'require_approval'"
                  class="policy-warning"
                  >安全策略强制人工审核：{{
                    message.commandPolicy.reason
                  }}</small
                >
                <small
                  v-else-if="message.commandPolicy?.decision === 'deny'"
                  class="policy-denied"
                  >安全策略已拒绝：{{ message.commandPolicy.reason }}</small
                >
                <div
                  v-if="message.commandStatus === 'pending'"
                  class="inline-command-actions"
                >
                  <el-button
                    size="small"
                    type="primary"
                    @click="approveCommand(message)"
                    >运行</el-button
                  ><el-button size="small" @click="rejectCommand(message)"
                    >拒绝</el-button
                  >
                </div>
                <div
                  v-else-if="message.commandStatus === 'running'"
                  class="inline-command-actions"
                >
                  <el-button
                    size="small"
                    type="danger"
                    plain
                    @click="stopCommand(message)"
                    >停止</el-button
                  >
                </div>
                <pre v-if="message.commandOutput">{{
                  message.commandOutput
                }}</pre>
                <small
                  v-if="message.commandEncodingWarning"
                  class="encoding-warning"
                  >这条旧输出已经包含不可恢复的替换字符，请重新运行命令获取正确中文。</small
                >
                <small
                  v-if="
                    message.commandStatus &&
                    !['pending', 'running'].includes(message.commandStatus)
                  "
                  >退出码：{{ message.commandExitCode ?? "—" }}</small
                >
              </div>
              <div v-if="message.toolApproval" class="inline-tool-approval">
                <div>
                  <strong>高风险工具需要批准</strong
                  ><small>{{
                    message.toolApproval.policy?.reason || message.name
                  }}</small
                  ><code
                    >风险：{{
                      message.toolApproval.policy?.risk || "未知"
                    }}</code
                  >
                </div>
                <div
                  v-if="message.toolApproval.status === 'pending'"
                  class="inline-command-actions"
                >
                  <el-button
                    size="small"
                    type="primary"
                    @click="approveTool(message)"
                    >批准并继续</el-button
                  ><el-button size="small" @click="rejectTool(message)"
                    >拒绝</el-button
                  >
                </div>
                <small v-else>{{
                  message.toolApproval.status === "approved"
                    ? "已批准"
                    : message.toolApproval.status === "rejected"
                      ? "已拒绝"
                      : "已取消"
                }}</small>
              </div>
              <div
                v-if="
                  message.name === 'request_user_input' && message.interaction
                "
                class="inline-user-question"
              >
                <strong>{{ message.interaction.question }}</strong>
                <p v-if="message.interaction.context">
                  {{ message.interaction.context }}
                </p>
                <div
                  v-if="message.interaction.status === 'pending'"
                  class="question-options"
                >
                  <button
                    v-for="option in message.interaction.options || []"
                    :key="option.value"
                    class="question-option"
                    :disabled="streaming"
                    @click="respondInteraction(message, option.value)"
                  >
                    <strong>{{ option.label }}</strong
                    ><small v-if="option.description">{{
                      option.description
                    }}</small>
                  </button>
                </div>
                <div
                  v-if="
                    message.interaction.status === 'pending' &&
                    message.interaction.allowFreeText !== false
                  "
                  class="question-free-text"
                >
                  <el-input
                    v-model="interactionDrafts[message.interaction.id]"
                    type="textarea"
                    :rows="2"
                    placeholder="补充你的意见"
                    :disabled="streaming"
                  /><el-button
                    type="primary"
                    size="small"
                    :disabled="
                      streaming ||
                      !interactionDrafts[message.interaction.id]?.trim()
                    "
                    @click="
                      respondInteraction(
                        message,
                        interactionDrafts[message.interaction.id],
                      )
                    "
                    >提交并继续</el-button
                  >
                </div>
                <div
                  v-else-if="message.interaction.status === 'answered'"
                  class="question-answer"
                >
                  <span>你的回答</span>
                  <p>{{ message.interaction.answer }}</p>
                </div>
                <small v-else-if="message.interaction.status === 'cancelled'"
                  >该问题已随目标切换取消。</small
                >
              </div>
              <div v-if="message.expanded" class="tool-details">
                <section v-if="message.arguments">
                  <label>调用参数</label>
                  <pre>{{ pretty(message.arguments) }}</pre>
                </section>
                <section v-if="message.result">
                  <label>调用结果</label>
                  <pre>{{ pretty(message.result) }}</pre>
                </section>
              </div>
            </div>
            <div
              v-else
              :class="[
                'system-message',
                {
                  'system-checkpoint': message.status === 'checkpoint',
                  'system-role': message.status === 'role',
                },
              ]"
            >
              {{ message.content }}
            </div>
          </article>

          <div v-if="streaming && !hasStreamingAssistant" class="thinking-row">
            <span /><span /><span /> 罗佳正在处理
          </div>

          <article
            v-for="change in projectChanges"
            :key="change.id"
            class="inline-approval"
          >
            <div>
              <span class="approval-icon">Δ</span>
              <div>
                <strong>文件修改待审批</strong><small>{{ change.path }}</small>
              </div>
            </div>
            <div>
              <el-button size="small" @click="openChange(change)"
                >查看 Diff</el-button
              ><el-button
                size="small"
                type="primary"
                @click="approveChange(change)"
                >批准</el-button
              ><el-button size="small" @click="rejectChange(change)"
                >拒绝</el-button
              >
            </div>
          </article>
        </div>

        <footer class="composer-wrap">
          <div class="composer">
            <el-input
              v-model="draft"
              type="textarea"
              resize="none"
              :autosize="{ minRows: 2, maxRows: 8 }"
              placeholder="描述任务，Enter 发送，Ctrl/Shift + Enter 换行"
              :disabled="streaming"
              @keydown="handleComposerKeydown"
            />
            <div class="composer-footer">
              <div>
                <el-select
                  :model-value="agentSettings.approvalMode || 'manual'"
                  size="small"
                  class="approval-mode-select"
                  :disabled="streaming"
                  @change="updateApprovalMode"
                  ><el-option label="全部由用户审核" value="manual" /><el-option
                    label="自动模式"
                    value="auto" /><el-option
                    label="沙箱模式（Bubblewrap）"
                    value="sandbox"
                    :disabled="!agentSettings.sandbox?.available" /></el-select
                ><el-checkbox v-model="forceNewGoal">强制新目标</el-checkbox
                ><span v-if="lastDecision"
                  >{{ decisionLabel(lastDecision.action) }} ·
                  {{ Math.round(lastDecision.confidence * 100) }}%</span
                >
              </div>
              <button
                type="button"
                :class="['composer-action', { stop: streaming }]"
                :disabled="!streaming && !draft.trim()"
                :aria-label="streaming ? '停止当前任务' : '发送消息'"
                :title="streaming ? '停止当前任务' : '发送消息'"
                @click="streaming ? stopAgent() : sendMessage()"
              >
                <svg v-if="streaming" viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="7" y="7" width="10" height="10" rx="2" />
                </svg>
                <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M12 19V5M7 10l5-5 5 5" />
                </svg>
              </button>
            </div>
          </div>
          <p>当前项目内的文件由 Agent 直接读写；终端命令按当前审核模式执行。</p>
        </footer>
      </template>
      <div v-else class="no-project">
        <img :src="logoUrl" alt="罗佳 Rodya" />
        <h2>添加一个项目开始工作</h2>
        <el-button type="primary" @click="addDialogOpen = true"
          >添加项目目录</el-button
        >
      </div>
    </section>

    <WorkbenchPanel
      v-if="selectedProject && workbenchOpen"
      :roots="roots"
      :project-root-id="selectedProjectId"
      :width="workbenchWidth"
      :artifact="workbenchArtifact"
      :request="api"
      @close="closeWorkbench"
      @resize-start="beginWorkbenchResize"
    />

    <el-dialog v-model="addDialogOpen" title="添加工作区目录" width="500px">
      <el-form label-position="top"
        ><el-form-item label="目录"
          ><el-input
            v-model="newProject.path"
            placeholder="D:\workspace\my-project 或 /home/user/project" /></el-form-item
        ><el-form-item label="用途"
          ><el-radio-group v-model="newProject.kind"
            ><el-radio-button value="project">项目</el-radio-button
            ><el-radio-button value="data">数据</el-radio-button
            ><el-radio-button value="docs">文档</el-radio-button
            ><el-radio-button value="shared"
              >共享</el-radio-button
            ></el-radio-group
          ></el-form-item
        ><el-form-item label="显示名称（可选）"
          ><el-input v-model="newProject.label" /></el-form-item
      ></el-form>
      <template #footer
        ><el-button @click="addDialogOpen = false">取消</el-button
        ><el-button type="primary" :loading="addingProject" @click="addProject"
          >添加</el-button
        ></template
      >
    </el-dialog>

    <el-dialog
      v-model="settingsDialogOpen"
      class="settings-dialog"
      title="Agent 设置"
      width="min(960px, 96vw)"
      draggable
    >
      <el-form label-position="top">
        <div class="settings-layout">
          <nav class="settings-nav" aria-label="设置分类">
            <button type="button" :class="{ active: settingsSection === 'model' }" :aria-current="settingsSection === 'model' ? 'page' : undefined" @click="settingsSection = 'model'">
              <strong>模型与运行</strong><small>模型、预算、审核与记忆</small>
            </button>
            <button type="button" :class="{ active: settingsSection === 'data' }" :aria-current="settingsSection === 'data' ? 'page' : undefined" @click="settingsSection = 'data'">
              <strong>数据与服务</strong><small>Oracle 和业务 Connector</small>
            </button>
            <button type="button" :class="{ active: settingsSection === 'extensions' }" :aria-current="settingsSection === 'extensions' ? 'page' : undefined" @click="settingsSection = 'extensions'">
              <strong>扩展能力</strong><small>Skills 和 Hooks</small>
            </button>
            <button type="button" :class="{ active: settingsSection === 'appearance' }" :aria-current="settingsSection === 'appearance' ? 'page' : undefined" @click="settingsSection = 'appearance'">
              <strong>外观与壁纸</strong><small>壁纸、滤镜与界面材质</small>
            </button>
          </nav>
          <div class="settings-pages">
            <section v-show="settingsSection === 'model'" class="settings-page">
              <header class="settings-page-header"><h3>模型与运行</h3><p>配置模型连接、Agent 运行边界和本地记忆。</p></header>
              <el-divider content-position="left">大模型接入</el-divider
        ><el-form-item label="接入方式"
          ><el-radio-group v-model="settingsDraft.authMode"
            ><el-radio-button value="api_key">API Key</el-radio-button
            ><el-radio-button value="intranet"
              >内网服务（免密）</el-radio-button
            ></el-radio-group
          ><span class="setting-help"
            >两种方式均使用 OpenAI 兼容的 chat/completions
            协议；内网方式只发送服务地址和模型名，不发送 Authorization
            请求头。</span
          ></el-form-item
        ><el-form-item label="模型服务地址"
          ><el-input
            v-model="settingsDraft.baseUrl"
            placeholder="例如：http://192.168.1.20:8000/v1"
          /><span class="setting-help"
            >支持 http:// 内网接口与 https:// 接口。请求由本地 Node
            核心转发，不会让浏览器直接访问 HTTP；可填写根路径，也可直接填写完整的
            /chat/completions 地址。</span
          ></el-form-item
        ><el-form-item label="模型名称"
          ><el-input
            v-model="settingsDraft.model"
            placeholder="例如：Qwen3-Coder-30B-A3B-Instruct" /></el-form-item
        ><el-form-item
          v-if="settingsDraft.authMode === 'api_key'"
          label="API Key"
          ><el-input
            v-model="settingsDraft.apiKey"
            type="password"
            show-password
            :placeholder="
              agentSettings.hasApiKey
                ? '已保存 Key；留空保持不变'
                : '请输入 API Key'
            " /></el-form-item
        ><el-alert
          v-else
          type="info"
          :closable="false"
          show-icon
          title="内网免密模式不会发送 API Key 或 Authorization 头；请确保该地址仅在可信内网中开放。"
        /><el-divider content-position="left">运行预算</el-divider>
        <div class="budget-grid">
          <el-form-item label="模型上下文上限（tokens）">
            <el-input-number v-model="settingsDraft.maxContextTokens" :min="16000" :max="2000000" :step="1000" />
            <span class="setting-help">默认 256000。按服务端实际容量填写，内核会为工具描述和输出预留空间；增大此值不会扩大模型本身容量。</span>
          </el-form-item>
          <el-form-item label="模型请求超时（秒）">
            <el-input-number v-model="settingsDraft.modelTimeoutSeconds" :min="30" :max="3600" :step="30" />
            <span class="setting-help">默认 600 秒，供慢速本地模型使用。适用于 Compiler、Planner、Reviewer 和 Agent 请求；Planner 超时后会以简化计划继续。</span>
          </el-form-item>
          <el-form-item label="软检查点间隔（工具轮）"
            ><el-input-number
              v-model="settingsDraft.maxToolRounds"
              :min="1"
              :max="50" /></el-form-item
          ><el-form-item label="保险总上限"
            ><el-input-number
              v-model="settingsDraft.maxTotalRounds"
              :min="settingsDraft.maxToolRounds"
              :max="500" /></el-form-item
          ><el-form-item label="连续无进展轮数"
            ><el-input-number
              v-model="settingsDraft.maxNoProgressRounds"
              :min="1"
              :max="20" /></el-form-item
          ><el-form-item label="连续重复调用轮数"
            ><el-input-number
              v-model="settingsDraft.maxRepeatedToolRounds"
              :min="2"
              :max="10" /></el-form-item
          ><el-form-item label="最长运行时间（分钟）"
            ><el-input-number
              v-model="settingsDraft.maxRunMinutes"
              :min="1"
              :max="240"
          /></el-form-item>
        </div>
        <el-form-item label="审核模式"
          ><el-radio-group v-model="settingsDraft.approvalMode"
            ><el-radio-button value="manual">全部由用户审核</el-radio-button
            ><el-radio-button value="auto">自动模式</el-radio-button
            ><el-radio-button
              value="sandbox"
              :disabled="!agentSettings.sandbox?.available"
              >沙箱模式</el-radio-button
            ></el-radio-group
          ><span class="setting-help"
            >沙箱模式使用
            Bubblewrap，仅允许写入当前项目和临时目录，并默认隔离网络。{{
              agentSettings.sandbox?.available
                ? ""
                : `当前不可用：${agentSettings.sandbox?.reason || "未检测到 Bubblewrap"}`
            }}</span
          ></el-form-item>
              <el-divider content-position="left">长期记忆</el-divider>
              <el-form-item label="启用本地长期记忆">
                <el-switch v-model="settingsDraft.memoryEnabled" />
                <span class="setting-help">纯本地关键词检索，不需要额外模型或 Python 服务。</span>
              </el-form-item>
            </section>
            <section v-show="settingsSection === 'data'" class="settings-page">
              <header class="settings-page-header"><h3>数据与服务</h3><p>管理只读数据库和经过约束的业务服务连接。</p></header>
              <el-divider content-position="left">Oracle 只读数据库</el-divider>
        <div class="settings-section-title">
          <span>数据库连接（{{ oracleDraft.connections.length }}）</span>
          <el-button size="small" @click="addOracleConnection"
            >添加连接</el-button
          >
        </div>
        <span class="setting-help oracle-help">
          每个库使用独立连接 ID 和 Schema 白名单。多库场景下 Agent
          必须明确指定目标库，不会默认猜测。
        </span>
        <div class="oracle-connections">
          <section
            v-for="(connection, index) in oracleDraft.connections"
            :key="connection.id"
            class="oracle-connection"
          >
            <header>
              <strong>{{
                connection.label || connection.id || `连接 ${index + 1}`
              }}</strong>
              <span>
                <el-switch v-model="connection.enabled" active-text="启用" />
                <el-button
                  type="danger"
                  link
                  @click="removeOracleConnection(index)"
                  >删除</el-button
                >
              </span>
            </header>
            <div class="budget-grid">
              <el-form-item label="连接 ID"
                ><el-input
                  v-model="connection.id"
                  :disabled="connection.configured"
                  placeholder="例如：measurement_prod"
              /></el-form-item>
              <el-form-item label="显示名称"
                ><el-input
                  v-model="connection.label"
                  placeholder="例如：测试结果库"
              /></el-form-item>
              <el-form-item label="主机"
                ><el-input v-model="connection.host" placeholder="127.0.0.1"
              /></el-form-item>
              <el-form-item label="端口"
                ><el-input-number
                  v-model="connection.port"
                  :min="1"
                  :max="65535"
              /></el-form-item>
              <el-form-item label="Service Name"
                ><el-input v-model="connection.serviceName" placeholder="ORCL"
              /></el-form-item>
              <el-form-item label="只读用户名"
                ><el-input v-model="connection.user"
              /></el-form-item>
            </div>
            <el-form-item label="允许的 Schema">
              <el-select
                v-model="connection.allowedSchemas"
                multiple
                filterable
                allow-create
                default-first-option
                placeholder="输入 Schema 后按回车"
              >
                <el-option
                  v-for="schema in connection.allowedSchemas"
                  :key="schema"
                  :label="schema"
                  :value="schema"
                />
              </el-select>
              <span class="setting-help"
                >此连接只能访问这些
                Schema；数据库账号本身也应只授予查询权限。</span
              >
            </el-form-item>
            <el-form-item label="密码"
              ><el-input
                v-model="connection.password"
                type="password"
                show-password
                placeholder="留空保留当前密码"
            /></el-form-item>
            <div class="viz-row">
              <el-button
                :loading="testingOracle === connection.id"
                @click="testOracle(connection.id)"
                >测试该连接</el-button
              >
              <span class="setting-help">{{
                connection.configured
                  ? "已配置；查询仍按审核策略执行。"
                  : "尚未配置完整连接。"
              }}</span>
            </div>
          </section>
          <el-empty
            v-if="!oracleDraft.connections.length"
            description="尚未添加 Oracle 连接"
            :image-size="64"
          />
        </div>
        <el-divider content-position="left">业务服务 Connector</el-divider>
        <span class="setting-help oracle-help">
          Connector 只把清单中声明的有界只读接口注册给 Agent，不允许模型提交任意 URL、HTTP 方法或持续数据流。
        </span>
        <div class="oracle-connections">
          <section
            v-for="connection in connectorDraft.connections"
            :key="connection.id"
            class="oracle-connection"
          >
            <header>
              <div><strong>{{ connection.label }}</strong><small>{{ connection.description }}</small></div>
              <el-switch v-model="connection.enabled" active-text="启用" />
            </header>
            <el-form-item label="服务地址">
              <el-input v-model="connection.baseUrl" placeholder="例如：http://127.0.0.1:8000" />
            </el-form-item>
            <el-form-item label="访问令牌">
              <el-input
                v-model="connection.accessToken"
                type="password"
                show-password
                :placeholder="connection.hasAccessToken ? '已保存令牌；留空保持不变' : '粘贴登录接口返回的 accessToken'"
              />
            </el-form-item>
            <el-form-item v-if="insecureConnectorHttp(connection.baseUrl)" label="不安全内网 HTTP">
              <el-switch v-model="connection.allowInsecureHttp" active-text="我确认该网络可信，允许明文传输令牌" />
              <span class="setting-help">生产环境应使用 HTTPS；更换服务主机后必须重新输入令牌。</span>
            </el-form-item>
            <div class="viz-row">
              <el-button :loading="testingConnector === connection.id" @click="testConnector(connection.id)">测试连接</el-button>
              <span class="setting-help">{{ connection.configured ? `已配置 ${connection.toolCount} 个只读工具。` : "尚未配置完整连接。" }}</span>
            </div>
          </section>
          <el-empty v-if="!connectorDraft.connections.length" description="没有内置 Connector" :image-size="64" />
        </div>
            </section>
            <section v-show="settingsSection === 'extensions'" class="settings-page">
              <header class="settings-page-header"><h3>扩展能力</h3><p>安装专业工作流，并配置生命周期自动化。</p></header>
              <div class="settings-section-title">
          <span>Skills</span
          ><el-button size="small" plain @click="openSkillInstaller"
            >安装 Skill</el-button
          >
        </div>
        <div class="settings-list">
          <div v-for="skill in visibleSkills" :key="skill.id">
            <span
              ><strong>{{ skill.name }}</strong
              ><small>{{ skill.description }}</small
              ><em
                >{{ skill.scope === "project" ? "当前项目" : "全局"
                }}{{ skill.managed ? " · 罗佳安装" : " · 手工目录" }}</em
              ></span
            ><span class="skill-actions"
              ><el-button
                v-if="skill.managed"
                size="small"
                type="danger"
                text
                @click="uninstallSkill(skill)"
                >卸载</el-button
              ><el-switch
                :model-value="skill.enabled"
                @change="(enabled) => setSkillEnabled(skill, enabled)"
            /></span>
          </div>
          <el-empty
            v-if="!visibleSkills.length"
            description="还没有可用的 Skill"
            :image-size="42"
          />
        </div>
        <div class="settings-section-title">
          <span>Hooks</span
          ><el-button size="small" plain @click="openHookDialog"
            >添加 Hook</el-button
          >
        </div>
        <div class="settings-list">
          <div v-for="hook in hooks" :key="hook.id">
            <span
              ><strong>{{ hook.label }}</strong
              ><small>{{ hook.event }} · {{ hook.command }}</small
              ><em
                >{{ hook.scope === "project" ? "当前项目" : "全局"
                }}{{
                  hook.blocking ? " · 失败时阻止操作" : " · 仅记录失败"
                }}</em
              ></span
            ><span class="skill-actions"
              ><el-button
                size="small"
                type="danger"
                text
                @click="removeHook(hook)"
                >删除</el-button
              ><el-switch
                :model-value="hook.enabled"
                @change="(enabled) => setHookEnabled(hook, enabled)"
            /></span>
          </div>
          <el-empty
            v-if="!hooks.length"
            description="还没有 Hook"
            :image-size="42"
          />
        </div>
            </section>
            <section v-show="settingsSection === 'appearance'" class="settings-page">
              <header class="settings-page-header"><h3>外观与壁纸</h3><p>让当前项目拥有清晰、舒适且独立的视觉风格。</p></header>
              <AppearanceSettings
          :config="appearanceDraft"
          :assets="appearanceAssets"
          :scope="appearanceScope"
          :inherit-global="appearanceInheritGlobal"
          :project-root-id="selectedProjectId || ''"
          @update:config="appearanceDraft = $event"
          @update:scope="changeAppearanceScope"
          @update:inherit-global="appearanceInheritGlobal = $event"
          @upload="uploadWallpaper"
          @delete="deleteWallpaper"
          @reset="resetAppearanceDraft"
              />
            </section>
          </div>
        </div>
      </el-form
      ><template #footer
        ><el-button @click="settingsDialogOpen = false">取消</el-button
        ><el-button
          type="primary"
          :loading="savingSettings"
          @click="saveSettings"
          >保存</el-button
        ></template
      >
    </el-dialog>

    <el-dialog v-model="skillInstallOpen" title="安装 Skill" width="580px">
      <p class="dialog-hint">
        选择包含 <code>SKILL.md</code> 的目录，或直接填写
        <code>SKILL.md</code> 的绝对路径。罗佳会复制并管理这个
        Skill；不会直接运行安装包中的脚本。
      </p>
      <el-form label-position="top"
        ><el-form-item label="来源路径"
          ><el-input
            v-model="skillInstallDraft.sourcePath"
            placeholder="D:\skills\technical-report 或 D:\skills\technical-report\SKILL.md" /></el-form-item
        ><el-form-item label="安装目录名称（可选）"
          ><el-input
            v-model="skillInstallDraft.folderName"
            placeholder="默认使用来源目录名称" /></el-form-item
        ><el-form-item label="作用域"
          ><el-radio-group v-model="skillInstallDraft.scope"
            ><el-radio-button value="project" :disabled="!selectedProjectId"
              >当前项目</el-radio-button
            ><el-radio-button value="global"
              >所有项目</el-radio-button
            ></el-radio-group
          ></el-form-item
        ><el-form-item label="安装后立即启用"
          ><el-switch v-model="skillInstallDraft.enable" /></el-form-item
      ></el-form>
      <el-alert
        type="info"
        :closable="false"
        show-icon
        title="限制：最多 200 个文件、总计 5 MB；符号链接、单文件超过 1 MB 或 SKILL.md 超过 64 KB 会被拒绝。"
      />
      <template #footer
        ><el-button @click="skillInstallOpen = false">取消</el-button
        ><el-button
          type="primary"
          :loading="skillInstalling"
          @click="installSkill"
          >安装并注册</el-button
        ></template
      >
    </el-dialog>

    <el-dialog v-model="hookDialogOpen" title="添加 Hook" width="620px">
      <p class="dialog-hint">
        Hook
        会在选定生命周期自动执行命令。命令以项目目录为工作目录，并继承当前用户权限；只添加你信任的命令。
      </p>
      <el-form label-position="top"
        ><el-form-item label="名称"
          ><el-input
            v-model="hookDraft.label"
            placeholder="例如：写入后运行格式化"
        /></el-form-item>
        <div class="template-form-row">
          <el-form-item label="生命周期"
            ><el-select v-model="hookDraft.event" style="width: 100%"
              ><el-option
                v-for="event in hookEvents"
                :key="event"
                :label="event"
                :value="event" /></el-select></el-form-item
          ><el-form-item label="作用域"
            ><el-radio-group v-model="hookDraft.scope"
              ><el-radio-button value="project" :disabled="!selectedProjectId"
                >当前项目</el-radio-button
              ><el-radio-button value="global"
                >所有项目</el-radio-button
              ></el-radio-group
            ></el-form-item
          >
        </div>
        <el-form-item label="命令"
          ><el-input
            v-model="hookDraft.command"
            type="textarea"
            :rows="3"
            placeholder="npm run lint"
        /></el-form-item>
        <div class="template-form-row">
          <el-form-item label="超时（毫秒）"
            ><el-input-number
              v-model="hookDraft.timeoutMs"
              :min="1000"
              :max="300000"
              :step="1000" /></el-form-item
          ><el-form-item label="失败处理"
            ><el-switch
              v-model="hookDraft.blocking"
              active-text="阻止前置操作"
              inactive-text="记录后继续"
          /></el-form-item></div
      ></el-form>
      <el-alert
        v-if="hookDraft.event === 'tool.policy'"
        type="warning"
        :closable="false"
        show-icon
        title="安全策略 Hook 从 stdin 接收脱敏 JSON，并需在 stdout 最后一行返回 decision=allow、deny、require_approval 或 abstain。阻塞型 Hook 异常时会强制人工审核。"
      />
      <template #footer
        ><el-button @click="hookDialogOpen = false">取消</el-button
        ><el-button type="primary" :loading="hookSaving" @click="addHook"
          >添加</el-button
        ></template
      >
    </el-dialog>

    <el-dialog
      v-model="gitDialogOpen"
      title="Git 工作流"
      width="900px"
      top="6vh"
    >
      <div v-loading="gitLoading">
        <el-empty
          v-if="!gitState.initialized"
          description="当前项目还不是 Git 仓库"
          ><el-button type="primary" @click="initializeGit"
            >初始化 Git 仓库</el-button
          ></el-empty
        >
        <template v-else>
          <div class="git-toolbar">
            <span
              >分支：<strong>{{ gitState.branch }}</strong></span
            ><span>{{ gitState.changes?.length || 0 }} 个工作区变更</span>
            <div>
              <el-button size="small" @click="loadGit">刷新</el-button
              ><el-button size="small" @click="loadGitDiff">查看 Diff</el-button
              ><el-button
                size="small"
                type="primary"
                plain
                @click="createGitCheckpoint"
                >创建检查点</el-button
              ><el-button size="small" type="success" plain @click="commitGit"
                >提交</el-button
              >
            </div>
          </div>
          <el-table
            :data="gitState.changes || []"
            height="230"
            size="small"
            stripe
            ><el-table-column label="状态" width="90"
              ><template #default="scope"
                ><code
                  >{{ scope.row.index }}{{ scope.row.worktree }}</code
                ></template
              ></el-table-column
            ><el-table-column prop="path" label="文件"
          /></el-table>
          <el-divider content-position="left">罗佳检查点</el-divider>
          <div class="checkpoint-list">
            <article
              v-for="checkpoint in gitState.checkpoints || []"
              :key="checkpoint.id"
            >
              <div>
                <strong>{{ checkpoint.label }}</strong
                ><small
                  >{{ formatTime(checkpoint.createdAt) }} ·
                  {{ checkpoint.commit.slice(0, 8) }}</small
                >
              </div>
              <el-button
                size="small"
                type="warning"
                plain
                @click="restoreGitCheckpoint(checkpoint)"
                >恢复</el-button
              >
            </article>
            <el-empty
              v-if="!gitState.checkpoints?.length"
              description="还没有检查点"
              :image-size="42"
            />
          </div>
          <el-divider content-position="left">Diff</el-divider>
          <pre class="git-diff">{{
            gitDiff || "点击“查看 Diff”读取当前未暂存变更。"
          }}</pre>
        </template>
      </div>
      <template #footer
        ><el-button @click="gitDialogOpen = false">关闭</el-button></template
      >
    </el-dialog>

    <el-dialog
      v-model="diagnosticsOpen"
      title="运行诊断"
      width="1100px"
      top="5vh"
      @open="loadDiagnostics"
    >
      <div v-loading="diagnosticsLoading">
        <div class="diagnostic-cards">
          <article>
            <span>项目目标</span
            ><strong>{{ diagnostics.taskState?.goal?.summary || "无" }}</strong>
          </article>
          <article>
            <span>模型</span
            ><strong>{{ diagnostics.model?.model || "未配置" }}</strong>
          </article>
          <article>
            <span>Memory</span
            ><strong>{{
              diagnostics.memory?.enabled
                ? `${diagnostics.memory.count} 条`
                : "关闭"
            }}</strong>
          </article>
          <article>
            <span>Skill</span
            ><strong
              >{{
                (diagnostics.skills || []).filter((s) => s.enabled).length
              }}
              个启用</strong
            >
          </article>
          <article>
            <span>安全策略</span
            ><strong
              >{{ diagnostics.toolPolicy?.counters?.denied || 0 }} 拒绝 ·
              {{ diagnostics.toolPolicy?.counters?.approvalRequired || 0 }}
              送审</strong
            >
          </article>
        </div>
        <el-table
          :data="diagnostics.recentLogs || []"
          height="440"
          size="small"
          stripe
          ><el-table-column label="时间" width="175"
            ><template #default="scope">{{
              formatTime(scope.row.timestamp)
            }}</template></el-table-column
          ><el-table-column
            prop="category"
            label="类别"
            width="90"
          /><el-table-column
            prop="type"
            label="事件"
            width="160"
          /><el-table-column label="详情"
            ><template #default="scope">
              <pre class="diagnostic-json">{{ pretty(scope.row.data) }}</pre>
            </template></el-table-column
          ></el-table
        >
      </div>
    </el-dialog>

    <el-dialog v-model="documentsOpen" title="项目文档" width="980px" top="6vh">
      <el-empty
        v-if="!documents.length"
        description="还没有由 Agent 管理的文档"
      />
      <div v-else class="document-workbench">
        <aside class="document-list">
          <button
            v-for="documentItem in documents"
            :key="documentItem.id"
            :class="{ active: activeDocument?.id === documentItem.id }"
            @click="selectDocument(documentItem)"
          >
            <strong>{{ documentItem.title }}</strong
            ><span>{{ documentItem.path }}</span
            ><small
              >{{ completedSectionCount(documentItem) }}/{{
                documentItem.sections.length
              }}
              节 ·
              {{
                documentItem.status === "finalized" ? "已定稿" : "草稿"
              }}</small
            >
          </button>
        </aside>
        <section v-if="activeDocument" class="document-detail">
          <header>
            <div>
              <h3>{{ activeDocument.title }}</h3>
              <p>
                {{ activeDocument.path }} · 修订
                {{ activeDocument.revision || 1 }} ·
                {{ activeDocument.writingProfile?.label || "技术报告" }}
              </p>
            </div>
            <span class="document-status-tags"
              ><el-tag v-if="activeDocument.reportSpec" effect="plain"
                >{{ activeDocument.reportSpec.id }} v{{
                  activeDocument.reportSpec.version
                }}</el-tag
              ><el-tag
                :type="
                  activeDocument.status === 'finalized' ? 'success' : 'warning'
                "
                effect="plain"
                >{{
                  activeDocument.status === "finalized" ? "已定稿" : "草稿"
                }}</el-tag
              ></span
            >
          </header>
          <p v-if="activeDocument.brief" class="document-brief">
            {{ activeDocument.brief }}
          </p>
          <div class="document-progress">
            <span
              >正文 {{ activeDocument.contentChars }} /
              {{ activeDocument.targetChars }} 字符</span
            ><el-progress
              :percentage="documentProgress(activeDocument)"
              :stroke-width="7"
            />
          </div>
          <div v-if="activeDocument.reportSpec" class="report-spec-review">
            <strong
              >规范审核：{{
                activeDocument.reportReview?.ok ? "通过" : "未通过"
              }}</strong
            ><span
              >判定矩阵 {{ activeDocument.analysisMatrixSummary?.rowCount || 0 }}
              行 · {{ analysisSummaryText(activeDocument) }}</span
            ><small
              >章节、固定表述和关键表格由 ReportSpec 管理；修改数据后需要重新套用规范。</small
            >
          </div>
          <div class="document-sections">
            <button
              v-for="(section, index) in activeDocument.sections"
              :key="section.id"
              :class="{ active: activeSection?.id === section.id }"
              @click="previewDocumentSection(activeDocument, section)"
            >
              <span>{{ index + 1 }}</span
              ><strong>{{ section.title }}</strong
              ><small>{{
                section.status === "completed"
                  ? `${section.contentChars} 字符`
                  : "待撰写"
              }}</small>
            </button>
          </div>
          <div
            v-if="activeSection"
            v-loading="documentPreviewLoading"
            class="document-preview"
          >
            <div>
              <strong>{{ activeSection.title }}</strong
              ><el-button
                v-if="!activeDocument.reportSpec"
                text
                size="small"
                @click="
                  prepareDocumentAction('revise', activeDocument, activeSection)
                "
                >修改本节</el-button
              >
            </div>
            <MarkdownRenderer
              :content="activeSection.content || '> 本节尚未撰写。'"
            />
          </div>
          <div class="document-actions">
            <el-button
              @click="prepareDocumentAction('continue', activeDocument)"
              >{{
                activeDocument.reportSpec
                  ? "更新报告数据"
                  : activeDocument.status === "finalized"
                    ? "继续修订"
                    : "继续撰写"
              }}</el-button
            ><el-button
              v-if="!activeDocument.reportSpec"
              @click="prepareDocumentAction('outline', activeDocument)"
              >调整大纲</el-button
            ><el-button
              v-if="activeDocument.status === 'finalized'"
              type="success"
              plain
              @click="openWordExport(activeDocument)"
              >导出 Word</el-button
            ><el-button
              v-else
              type="primary"
              @click="prepareDocumentAction('finalize', activeDocument)"
              >检查并定稿</el-button
            >
          </div>
        </section>
      </div>
      <template #footer
        ><el-button @click="templateDialogOpen = true">Word 模板</el-button
        ><el-button @click="documentsOpen = false">关闭</el-button
        ><el-button type="primary" @click="startDocumentDraft"
          >新建文档</el-button
        ></template
      >
    </el-dialog>

    <el-dialog
      v-model="templateDialogOpen"
      title="Word 模板"
      width="760px"
      top="8vh"
      @open="loadDocumentTemplates"
    >
      <p class="dialog-hint">
        模板是普通 .docx 文件，不依赖 Microsoft Word。正文插入位置必须包含
        <code v-pre>{{ content }}</code
        >，还可使用标题、子标题、作者和日期槽位。
      </p>
      <div class="template-list">
        <article v-for="template in documentTemplates" :key="template.id">
          <div>
            <strong>{{ template.label }}</strong
            ><el-tag v-if="template.builtIn" size="small" effect="plain"
              >内置</el-tag
            ><el-tag size="small" effect="plain">{{
              template.scope === "project" ? "当前项目" : "全局"
            }}</el-tag>
            <p>{{ template.description || template.originalName }}</p>
            <small>槽位：{{ templatePlaceholders(template) }}</small>
          </div>
          <span
            ><el-button
              v-if="defaultDocumentTemplate?.id !== template.id"
              size="small"
              @click="setDefaultTemplate(template)"
              >设为默认</el-button
            ><el-tag v-else type="success" effect="plain">默认</el-tag
            ><el-button
              v-if="!template.builtIn"
              size="small"
              type="danger"
              text
              @click="removeTemplate(template)"
              >删除</el-button
            ></span
          >
        </article>
      </div>
      <el-divider content-position="left">添加自己的模板</el-divider>
      <el-form label-position="top"
        ><el-form-item label="模板文件路径"
          ><el-input
            v-model="newTemplate.sourcePath"
            placeholder="D:\templates\report.docx"
        /></el-form-item>
        <div class="template-form-row">
          <el-form-item label="显示名称"
            ><el-input
              v-model="newTemplate.label"
              placeholder="例如：公司技术方案" /></el-form-item
          ><el-form-item label="可用范围"
            ><el-radio-group v-model="newTemplate.scope"
              ><el-radio-button value="project">当前项目</el-radio-button
              ><el-radio-button value="global"
                >所有项目</el-radio-button
              ></el-radio-group
            ></el-form-item
          >
        </div>
        <el-form-item label="说明（可选）"
          ><el-input v-model="newTemplate.description" /></el-form-item
      ></el-form>
      <template #footer
        ><el-button @click="templateDialogOpen = false">关闭</el-button
        ><el-button
          type="primary"
          :loading="templateAdding"
          @click="addDocumentTemplate"
          >添加模板</el-button
        ></template
      >
    </el-dialog>

    <el-dialog v-model="wordExportDialogOpen" title="导出 Word" width="560px">
      <el-form label-position="top"
        ><el-form-item label="Word 模板"
          ><el-select v-model="wordExportDraft.templateId" style="width: 100%"
            ><el-option
              v-for="template in documentTemplates"
              :key="template.id"
              :label="`${template.label}${defaultDocumentTemplate?.id === template.id ? '（默认）' : ''}`"
              :value="template.id" /></el-select></el-form-item
        ><el-form-item label="项目内输出路径"
          ><el-input
            v-model="wordExportDraft.path"
            placeholder="docs/report.docx"
        /></el-form-item>
        <div class="template-form-row">
          <el-form-item label="作者"
            ><el-input
              v-model="wordExportDraft.author"
              placeholder="罗佳" /></el-form-item
          ><el-form-item label="日期"
            ><el-input v-model="wordExportDraft.date" placeholder="YYYY-MM-DD"
          /></el-form-item>
        </div>
        <p class="dialog-hint">
          只导出已定稿文档；同名文件会被覆盖，模板源文件不会被修改。
        </p></el-form
      >
      <template #footer
        ><el-button @click="wordExportDialogOpen = false">取消</el-button
        ><el-button type="primary" :loading="wordExporting" @click="exportWord"
          >导出</el-button
        ></template
      >
    </el-dialog>

    <el-dialog
      v-model="changeDialogOpen"
      :title="activeChange ? `审阅 ${activeChange.path}` : '审阅修改'"
      width="1000px"
      top="5vh"
      ><div v-if="activeChange" class="diff-grid">
        <section>
          <h3>当前内容</h3>
          <pre>{{ activeChange.beforeContent || "(新文件)" }}</pre>
        </section>
        <section>
          <h3>建议内容</h3>
          <pre>{{ activeChange.afterContent }}</pre>
        </section>
      </div>
      <template #footer
        ><el-button @click="changeDialogOpen = false">关闭</el-button
        ><el-button
          v-if="activeChange"
          type="danger"
          plain
          @click="rejectChange(activeChange)"
          >拒绝</el-button
        ><el-button
          v-if="activeChange"
          type="primary"
          @click="approveChange(activeChange)"
          >批准写入</el-button
        ></template
      ></el-dialog
    >
  </main>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import logoUrl from "../logo.png";
import defaultWallpaperUrl from "./assets/rodya-winter-default.png";
import MarkdownRenderer from "./components/MarkdownRenderer.vue";
import WorkbenchPanel from "./components/WorkbenchPanel.vue";
import WallpaperLayer from "./components/WallpaperLayer.vue";
import AppearanceSettings from "./components/AppearanceSettings.vue";

const roots = ref([]),
  selectedProjectId = ref(null),
  projectStates = ref({}),
  taskState = ref({ goal: null, plan: [], history: [] });
const messages = ref([]),
  draft = ref(""),
  streaming = ref(false),
  runningProjectId = ref(null),
  forceNewGoal = ref(false),
  lastDecision = ref(null);
const workbenchOpen = ref(localStorage.getItem("dashou-workbench-open") === "true"),
  workbenchWidth = ref(Math.max(320, Math.min(720, Number(localStorage.getItem("dashou-workbench-width")) || 440))),
  workbenchArtifact = ref(null);
const addDialogOpen = ref(false),
  addingProject = ref(false),
  newProject = ref({ path: "", label: "", kind: "project" });
const settingsDialogOpen = ref(false),
  savingSettings = ref(false),
  settingsSection = ref("model"),
  skills = ref([]);
const skillInstallOpen = ref(false),
  skillInstalling = ref(false),
  skillInstallDraft = ref({
    sourcePath: "",
    folderName: "",
    scope: "project",
    enable: true,
  });
const hooks = ref([]),
  hookEvents = ref([]),
  hookDialogOpen = ref(false),
  hookSaving = ref(false);
const hookDraft = ref({
  label: "",
  event: "file.after_write",
  command: "",
  scope: "project",
  blocking: false,
  timeoutMs: 60_000,
});
const gitDialogOpen = ref(false),
  gitLoading = ref(false),
  gitState = ref({ initialized: false, changes: [], checkpoints: [] }),
  gitDiff = ref("");
const agentSettings = ref({}),
  settingsDraft = ref({
    authMode: "api_key",
    apiKey: "",
    baseUrl: "",
    model: "",
    maxToolRounds: 20,
    maxContextTokens: 256000,
    modelTimeoutSeconds: 600,
    maxTotalRounds: 200,
    maxNoProgressRounds: 5,
    maxRepeatedToolRounds: 3,
    maxRunMinutes: 30,
    approvalMode: "manual",
    memoryEnabled: true,
  });
const oracleSettings = ref({}),
  oracleDraft = ref({
    version: 2,
    connections: [],
  }),
  testingOracle = ref("");
const connectorSettings = ref({}),
  connectorDraft = ref({ version: 1, connections: [] }),
  testingConnector = ref("");
const BUILTIN_WALLPAPER_ID = "builtin:rodya-winter";
const DEFAULT_APPEARANCE = {
  type: "image", assetId: BUILTIN_WALLPAPER_ID, fit: "cover", position: "center",
  filter: { blur: 0, brightness: 100, contrast: 100, saturation: 100 },
  overlay: { color: "#101814", opacity: 0, vignette: 0 },
  surface: { sidebarOpacity: 72, chatOpacity: 58, workbenchOpacity: 70, glassBlur: 4 },
  performance: { pauseWhenHidden: true, reducedMotion: true },
};
const appearanceState = ref({ version: 2, global: DEFAULT_APPEARANCE, project: null, effective: DEFAULT_APPEARANCE, assets: [] }),
  appearanceDraft = ref(JSON.parse(JSON.stringify(DEFAULT_APPEARANCE))),
  appearanceScope = ref("global"),
  appearanceInheritGlobal = ref(false),
  uploadingWallpaper = ref(false);
const changes = ref([]),
  commands = ref([]),
  toolApprovals = ref([]),
  activeChange = ref(null),
  changeDialogOpen = ref(false),
  approvingAll = ref(false);
const diagnosticsOpen = ref(false),
  diagnosticsLoading = ref(false),
  diagnostics = ref({ recentLogs: [], skills: [] });
const documentsOpen = ref(false),
  documents = ref([]),
  activeDocument = ref(null),
  activeSection = ref(null),
  documentPreviewLoading = ref(false);
const documentTemplates = ref([]),
  defaultDocumentTemplate = ref(null),
  templateDialogOpen = ref(false),
  templateAdding = ref(false);
const newTemplate = ref({
  sourcePath: "",
  label: "",
  description: "",
  scope: "project",
});
const wordExportDialogOpen = ref(false),
  wordExporting = ref(false),
  wordExportDraft = ref({
    documentId: "",
    templateId: "",
    path: "",
    author: "",
    date: "",
  });
const interactionDrafts = ref({});
const expandedToolGroups = ref({});
const messageScroller = ref(null);
const userNearBottom = ref(true);
const historyLoading = ref(false);
const historyBudgets = ref({});
let commandPollTimer = null;
let streamAbortController = null;
let workbenchResize = null;
const VISIBLE_HISTORY_CHARS = 32_000;
const MAX_VISIBLE_HISTORY_CHARS = 2_000_000;

const session =
  new URLSearchParams(location.search).get("session") ||
  sessionStorage.getItem("dashou-session") ||
  "";
if (session) {
  sessionStorage.setItem("dashou-session", session);
  history.replaceState({}, document.title, location.pathname);
}
const projects = computed(() =>
  roots.value.filter((root) => root.kind === "project"),
);
const resources = computed(() =>
  roots.value.filter((root) => root.kind !== "project"),
);
const selectedProject = computed(
  () =>
    projects.value.find((project) => project.id === selectedProjectId.value) ||
    null,
);
const displayAppearance = computed(() => {
  if (!settingsDialogOpen.value) return appearanceState.value.effective || DEFAULT_APPEARANCE;
  if (appearanceScope.value === "project" && appearanceInheritGlobal.value) return appearanceState.value.global || DEFAULT_APPEARANCE;
  return appearanceDraft.value || DEFAULT_APPEARANCE;
});
const appearanceAssets = computed(() => [
  {
    id: BUILTIN_WALLPAPER_ID,
    name: "Rodya · 冬日彼得堡",
    type: "image",
    mime: "image/png",
    size: 2_090_034,
    builtIn: true,
    url: defaultWallpaperUrl,
  },
  ...(appearanceState.value.assets || []).map(asset => ({
    ...asset,
    url: `/api/v1/appearance/wallpapers/${encodeURIComponent(asset.id)}?session=${encodeURIComponent(session)}`,
  })),
]);
const activeWallpaperAsset = computed(() => appearanceAssets.value.find(asset => asset.id === displayAppearance.value.assetId));
const activeWallpaperUrl = computed(() => activeWallpaperAsset.value?.url || "");
const wallpaperActive = computed(() => ["image", "video"].includes(displayAppearance.value.type) && Boolean(activeWallpaperAsset.value));
function whiteSurface(opacity) { return `rgba(255, 255, 255, ${Math.max(0.35, Math.min(Number(opacity || 100) / 100, 1))})`; }
const shellStyle = computed(() => ({
  "--workbench-width": `${workbenchWidth.value}px`,
  "--sidebar-bg": whiteSurface(displayAppearance.value.surface?.sidebarOpacity),
  "--chat-bg": whiteSurface(displayAppearance.value.surface?.chatOpacity),
  "--workbench-bg": whiteSurface(displayAppearance.value.surface?.workbenchOpacity),
  "--glass-blur": `${displayAppearance.value.surface?.glassBlur || 0}px`,
}));
const projectChanges = computed(() =>
  changes.value.filter(
    (change) =>
      change.rootId === selectedProjectId.value && change.status === "pending",
  ),
);
const pendingCommandApprovals = computed(() =>
  commands.value.filter(
    (command) =>
      command.rootId === selectedProjectId.value &&
      command.status === "pending",
  ),
);
const pendingToolApprovals = computed(() =>
  toolApprovals.value.filter(
    (approval) =>
      approval.rootId === selectedProjectId.value &&
      approval.status === "pending",
  ),
);
const pendingApprovalCount = computed(
  () =>
    projectChanges.value.length +
    pendingCommandApprovals.value.length +
    pendingToolApprovals.value.length,
);
const hasStreamingAssistant = computed(() =>
  messages.value.some(
    (message) => message.role === "assistant" && message.streaming,
  ),
);
const visibleSkills = computed(() =>
  skills.value.filter(
    (skill) =>
      skill.scope === "global" || skill.rootId === selectedProjectId.value,
  ),
);
const COLLAPSIBLE_TOOLS = new Set([
  "list_files",
  "read_file",
  "search_text",
  "write_file",
  "use_skill",
  "get_command_results",
  "git_status",
  "git_diff",
  "git_checkpoint",
  "get_document",
  "list_document_templates",
  "create_document",
  "write_document_section",
  "update_document_outline",
  "reopen_document",
  "finalize_document",
  "export_document_word",
]);
const activePlanMessage = computed(() => {
  let latestPlan = null;
  for (let index = messages.value.length - 1; index >= 0; index--) {
    const message = messages.value[index];
    if (message.role === "user") return latestPlan;
    if (!latestPlan && message.role === "plan") latestPlan = message;
  }
  return latestPlan;
});
const displayMessages = computed(() => {
  const output = [];
  for (let index = 0; index < messages.value.length;) {
    const current = messages.value[index];
    if (current.role === "plan") {
      index++;
      continue;
    }
    if (
      current.role !== "tool" ||
      !COLLAPSIBLE_TOOLS.has(current.name) ||
      current.toolApproval?.status === "pending"
    ) {
      output.push(current);
      index++;
      continue;
    }
    const items = [current];
    let cursor = index + 1;
    while (
      cursor < messages.value.length &&
      messages.value[cursor].role === "tool" &&
      messages.value[cursor].name === current.name &&
      COLLAPSIBLE_TOOLS.has(messages.value[cursor].name) &&
      messages.value[cursor].toolApproval?.status !== "pending"
    )
      items.push(messages.value[cursor++]);
    if (items.length === 1) output.push(current);
    else
      output.push({
        id: `tool-group-${current.id}`,
        role: "tool_group",
        name: current.name,
        items,
        status: items.some((item) => item.status === "running")
          ? "running"
          : items.some((item) => item.status === "failed")
            ? "failed"
            : "succeeded",
      });
    index = cursor;
  }
  return output;
});

async function api(path, { method = "GET", body } = {}) {
  const response = await fetch(path, {
    method,
    headers: {
      "X-Dashou-Session": session,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const payload = await response.json().catch(() => null);
  if (!payload?.ok)
    throw new Error(payload?.error?.message || "本地服务请求失败");
  return payload.data;
}
function openWorkbench() {
  workbenchOpen.value = true;
  localStorage.setItem("dashou-workbench-open", "true");
}
function closeWorkbench() {
  workbenchOpen.value = false;
  localStorage.setItem("dashou-workbench-open", "false");
}
function canPreviewTool(message) {
  const result = message?.result;
  return Boolean(
    result?.ok &&
      result.data !== undefined &&
      (result.meta?.connectorId || message.name?.startsWith("oracle_") || message.name?.startsWith("evidence_graph_")),
  );
}
function openToolInWorkbench(message) {
  if (!canPreviewTool(message)) return;
  workbenchArtifact.value = {
    id: message.id,
    title: `${toolLabel(message.name)}结果`,
    source: resultSource(message),
    toolName: message.name,
    data: message.result.data,
    meta: message.result.meta || {},
    createdAt: message.at || new Date().toISOString(),
  };
  openWorkbench();
}
function resultSource(message) {
  if (message.result?.meta?.connectorId)
    return `后端服务 · ${message.result.meta.connectorId} · ${message.name}`;
  if (message.name?.startsWith("evidence_graph_")) return `证据图 · ${message.name}`;
  return `只读数据库 · ${message.name}`;
}
function moveWorkbenchResize(event) {
  if (!workbenchResize) return;
  const maximum = Math.max(320, Math.min(720, window.innerWidth - 560));
  workbenchWidth.value = Math.max(
    320,
    Math.min(maximum, workbenchResize.width + workbenchResize.x - event.clientX),
  );
}
function endWorkbenchResize() {
  if (!workbenchResize) return;
  workbenchResize = null;
  localStorage.setItem("dashou-workbench-width", String(Math.round(workbenchWidth.value)));
  window.removeEventListener("pointermove", moveWorkbenchResize);
  window.removeEventListener("pointerup", endWorkbenchResize);
}
function beginWorkbenchResize(event) {
  workbenchResize = { x: event.clientX, width: workbenchWidth.value };
  window.addEventListener("pointermove", moveWorkbenchResize);
  window.addEventListener("pointerup", endWorkbenchResize, { once: true });
}
function pretty(value) {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}
function formatTime(value) {
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}
function decisionLabel(action) {
  return (
    { new_goal: "新目标", continue_goal: "延续目标", note_only: "记录偏好" }[
      action
    ] || action
  );
}
function toolLabel(name) {
  return (
    {
      list_files: "列出文件",
      read_file: "读取文件",
      write_file: "写入文件",
      search_text: "搜索代码",
      use_skill: "加载 Skill",
      propose_file_change: "旧版文件修改提案",
      propose_command: "提出命令",
      get_command_results: "读取命令结果",
      git_status: "读取 Git 状态",
      git_diff: "读取 Git Diff",
      git_checkpoint: "创建 Git 检查点",
      create_document: "创建文档计划",
      write_document_section: "撰写文档章节",
      update_document_outline: "调整文档大纲",
      reopen_document: "重新打开文档",
      get_document: "读取文档进度",
      finalize_document: "文档定稿",
      set_analysis_matrix: "提交判定矩阵",
      list_report_specs: "读取报告规范",
      validate_report_facts: "校验报告事实",
      apply_report_spec: "套用报告规范",
      update_plan_step: "更新执行步骤",
      list_document_templates: "读取 Word 模板",
      export_document_word: "导出 Word",
      request_user_input: "需要你的确认",
    }[name] || name
  );
}
function toolStatusLabel(status) {
  return (
    { running: "执行中…", succeeded: "执行成功", failed: "执行失败" }[status] ||
    status
  );
}
function planProgress(message) {
  const steps = message?.plan?.steps || [];
  const completed = steps.filter((step) =>
    ["completed", "skipped"].includes(step.status),
  ).length;
  return {
    completed,
    total: steps.length,
    percent: steps.length ? Math.round((completed / steps.length) * 100) : 0,
  };
}
function planPhaseFromPlan(plan, fallback = "executing") {
  const steps = plan?.steps || [];
  if (!steps.length) return fallback;
  if (steps.some((step) => step.status === "blocked")) return "blocked";
  if (steps.every((step) => ["completed", "skipped"].includes(step.status)))
    return "complete";
  return fallback;
}
function planProgressTitle(message) {
  return (
    {
      planning: "正在制定计划",
      executing: "正在执行计划",
      reviewing: "正在检查结果",
      revising: "正在根据审核修订",
      waiting_user: "计划等待你的确认",
      complete: "计划已完成",
      blocked: "计划已暂停",
    }[message?.phase] || "执行计划"
  );
}
function planProgressSummary(message) {
  if (message?.phase === "planning") return "Planner 正在拆分任务和验收条件";
  const steps = message?.plan?.steps || [];
  const current =
    steps.find((step) => step.status === "in_progress") ||
    steps.find((step) => step.status === "pending");
  if (current) return `当前：${current.title}`;
  if (message?.phase === "reviewing") return "Reviewer 正在核对计划与真实工具证据";
  if (message?.phase === "blocked") return "存在未完成或被阻塞的步骤";
  if (steps.length) return "所有步骤均已处理";
  return message?.summary || "准备执行";
}
function planPhaseIcon(message) {
  return (
    {
      planning: "◌",
      executing: "→",
      reviewing: "◇",
      revising: "↻",
      waiting_user: "?",
      complete: "✓",
      blocked: "!",
    }[message?.phase] || "→"
  );
}
function planStepIcon(status) {
  return (
    {
      completed: "✓",
      in_progress: "→",
      skipped: "↷",
      blocked: "!",
      pending: "·",
    }[status] || "·"
  );
}
function planStepStatusLabel(status) {
  return (
    {
      completed: "已完成",
      in_progress: "执行中",
      skipped: "已跳过",
      blocked: "已阻塞",
      pending: "等待执行",
    }[status] || "等待执行"
  );
}
function toolIcon(message) {
  return message.status === "running"
    ? "◌"
    : message.status === "failed"
      ? "×"
      : message.name === "use_skill"
        ? "✦"
        : "✓";
}
function commandStatusLabel(status) {
  return (
    {
      pending: "等待批准",
      running: "运行中",
      succeeded: "执行成功",
      failed: "执行失败",
      stopped: "已停止",
      timed_out: "超时",
      rejected: "已拒绝",
      cancelled: "已取消",
      interrupted: "已中断",
    }[status] || status
  );
}
function normalizedToolArguments(message) {
  if (!message?.arguments) return {};
  if (typeof message.arguments === "object") return message.arguments;
  try {
    return JSON.parse(message.arguments);
  } catch {
    return {};
  }
}
function toolItemSummary(message) {
  const args = normalizedToolArguments(message);
  const data = message.result?.data || message.result;
  return String(
    args.path ||
      data?.path ||
      args.query ||
      args.skillId ||
      args.documentId ||
      args.label ||
      message.summary ||
      toolStatusLabel(message.status) ||
      "调用完成",
  );
}
function analysisSummaryText(documentItem) {
  const counts = documentItem?.analysisMatrixSummary?.counts || {};
  const values = Object.entries(counts)
    .filter(([, count]) => Number(count) > 0)
    .map(([label, count]) => label + " " + count);
  return values.join(" · ") || "暂无分类统计";
}
function toolGroupSummary(group) {
  const values = [...new Set(group.items.map(toolItemSummary).filter(Boolean))];
  const preview = values.slice(0, 3).join("、");
  return preview
    ? `${preview}${values.length > 3 ? ` 等 ${values.length} 项` : ""}`
    : `${group.items.length} 次调用`;
}
function toolGroupDuration(group) {
  const total = group.items.reduce(
    (sum, item) => sum + (Number(item.durationMs) || 0),
    0,
  );
  return total ? `${total} ms` : "";
}
function isToolGroupExpanded(group) {
  return Boolean(expandedToolGroups.value[group.id]);
}
function toggleToolGroup(group) {
  expandedToolGroups.value[group.id] = !expandedToolGroups.value[group.id];
}
function handleMessageScroll() {
  const element = messageScroller.value;
  if (element)
    userNearBottom.value =
      element.scrollHeight - element.scrollTop - element.clientHeight < 96;
}
function handleHistoryWheel(event) {
  const element = messageScroller.value;
  if (
    event.deltaY < 0 &&
    element?.scrollTop <= 1 &&
    Number(taskState.value.historyFoldedCount || 0) > 0
  )
    loadOlderHistory();
}
async function scrollBottom(force = false) {
  if (!force && !userNearBottom.value) return;
  await nextTick();
  if (messageScroller.value)
    messageScroller.value.scrollTop = messageScroller.value.scrollHeight;
}

function stateMessages(historyItems = [], projectState = null) {
  return historyItems.map((item) => {
    const task = projectState?.plan?.find((entry) => entry.id === item.taskId);
    const orchestration = task?.orchestration;
    const plannerPlan =
      item.role === "system" &&
      item.orchestrationRole === "planner" &&
      (orchestration?.plan?.steps?.length || item.data?.steps?.length)
        ? orchestration?.plan || item.data
        : null;
    return {
      ...item,
    ...(plannerPlan
      ? {
          role: "plan",
          plan: plannerPlan,
          phase: orchestration?.phase || planPhaseFromPlan(plannerPlan),
        }
      : {}),
    expanded: false,
    ...(item.name === "propose_command" && item.result
      ? {
          commandId: item.commandId || item.result.id,
          command: item.result.command,
          commandStatus: item.result.status,
          commandOutput: item.result.output || "",
          commandExitCode: item.result.exitCode,
          commandPolicy: item.result.policy || null,
          commandExecutionMode: item.result.executionMode || "host",
          commandSandbox: item.result.sandbox || null,
          commandEncodingWarning: String(item.result.output || "").includes(
            "�",
          ),
        }
      : {}),
    ...(item.name === "request_user_input" && item.result
      ? { interaction: item.result }
      : {}),
    };
  });
}
function syncInteractionMessages(state) {
  for (const interaction of state?.interactions || []) {
    const message = messages.value.find(
      (item) =>
        item.role === "tool" &&
        item.name === "request_user_input" &&
        (item.interaction?.id === interaction.id ||
          item.interactionId === interaction.id),
    );
    if (message) {
      message.interaction = interaction;
      message.summary =
        interaction.status === "pending"
          ? "等待你的回答"
          : interaction.status === "answered"
            ? "已回答，任务继续执行"
            : "已取消";
    }
  }
}
function commandRecord(message) {
  return (
    commands.value.find(
      (command) => command.id === (message.commandId || message.id),
    ) || null
  );
}
function syncToolApprovalMessages() {
  for (const approval of toolApprovals.value) {
    const message = messages.value.find(
      (item) => item.id === approval.toolCallId,
    );
    if (message) message.toolApproval = approval;
  }
}
function syncCommandMessages() {
  for (const command of commands.value.filter(
    (item) => item.rootId === selectedProjectId.value,
  )) {
    let message = messages.value.find(
      (item) =>
        item.role === "tool" &&
        item.name === "propose_command" &&
        item.commandId === command.id,
    );
    if (!message && ["pending", "running"].includes(command.status)) {
      message = {
        id: `command-${command.id}`,
        role: "tool",
        name: "propose_command",
        status: "running",
        expanded: false,
        arguments: { rootId: command.rootId, command: command.command },
        commandId: command.id,
      };
      messages.value.push(message);
    }
    if (!message) continue;
    const terminalFailure = [
      "failed",
      "timed_out",
      "stopped",
      "rejected",
      "cancelled",
      "interrupted",
    ].includes(command.status);
    Object.assign(message, {
      command: command.command,
      commandStatus: command.status,
      commandOutput: command.output || "",
      commandExitCode: command.exitCode,
      commandPolicy: command.policy || null,
      commandExecutionMode: command.executionMode || "host",
      commandSandbox: command.sandbox || null,
      commandEncodingWarning: String(command.output || "").includes("�"),
      summary:
        command.status === "pending"
          ? "等待你批准后继续"
          : commandStatusLabel(command.status),
      ...(terminalFailure
        ? { status: "failed" }
        : command.status === "succeeded"
          ? { status: "succeeded" }
          : {}),
    });
  }
}
async function loadOlderHistory() {
  const rootId = selectedProjectId.value;
  if (
    !rootId ||
    streaming.value ||
    historyLoading.value ||
    !Number(taskState.value.historyFoldedCount || 0)
  )
    return;
  const currentBudget = Number(
    historyBudgets.value[rootId] ||
      taskState.value.historyCharBudget ||
      VISIBLE_HISTORY_CHARS,
  );
  const nextBudget = Math.min(
    Math.max(VISIBLE_HISTORY_CHARS, currentBudget * 2),
    MAX_VISIBLE_HISTORY_CHARS,
  );
  if (nextBudget <= currentBudget) return;
  const element = messageScroller.value;
  const previousHeight = element?.scrollHeight || 0;
  const previousTop = element?.scrollTop || 0;
  const expandedState = new Map(
    messages.value.map((message) => [message.id, Boolean(message.expanded)]),
  );
  historyLoading.value = true;
  try {
    const state = await api(
      `/api/v1/task-state?rootId=${encodeURIComponent(rootId)}&historyChars=${nextBudget}`,
    );
    if (selectedProjectId.value !== rootId) return;
    const restoredMessages = stateMessages(state.history, state);
    for (const message of restoredMessages)
      if (expandedState.has(message.id))
        message.expanded = expandedState.get(message.id);
    taskState.value = state;
    projectStates.value[rootId] = state;
    messages.value = restoredMessages;
    historyBudgets.value[rootId] = Number(
      state.historyCharBudget || nextBudget,
    );
    syncInteractionMessages(state);
    syncToolApprovalMessages();
    syncCommandMessages();
    userNearBottom.value = false;
    await nextTick();
    if (messageScroller.value)
      messageScroller.value.scrollTop =
        previousTop + messageScroller.value.scrollHeight - previousHeight;
  } catch (error) {
    ElMessage.error(error.message || "加载更早消息失败");
  } finally {
    historyLoading.value = false;
  }
}
async function loadRoots() {
  roots.value = await api("/api/v1/workspace/roots");
  await Promise.all(
    projects.value.map(async (project) => {
      projectStates.value[project.id] = await api(
        `/api/v1/task-state?rootId=${encodeURIComponent(project.id)}&historyChars=${VISIBLE_HISTORY_CHARS}`,
      );
    }),
  );
  const saved = sessionStorage.getItem("dashou-project");
  const initial =
    projects.value.find((p) => p.id === saved)?.id || projects.value[0]?.id;
  if (initial) await selectProject(initial);
}
async function selectProject(id) {
  if (selectedProjectId.value && selectedProjectId.value !== id)
    workbenchArtifact.value = null;
  selectedProjectId.value = id;
  expandedToolGroups.value = {};
  sessionStorage.setItem("dashou-project", id);
  const historyBudget = Number(
    historyBudgets.value[id] || VISIBLE_HISTORY_CHARS,
  );
  const state = await api(
    `/api/v1/task-state?rootId=${encodeURIComponent(id)}&historyChars=${historyBudget}`,
  );
  taskState.value = state;
  projectStates.value[id] = state;
  messages.value = stateMessages(state.history, state);
  historyBudgets.value[id] = Number(
    state.historyCharBudget || historyBudget,
  );
  syncInteractionMessages(state);
  userNearBottom.value = true;
  await Promise.all([
    loadChanges(),
    loadCommands(),
    loadToolApprovals(),
    loadDocuments(),
    loadDocumentTemplates(),
    loadAppearance(id, false),
  ]);
  scrollBottom(true);
}
async function addProject() {
  if (!newProject.value.path.trim()) return ElMessage.warning("请输入目录");
  addingProject.value = true;
  try {
    const root = await api("/api/v1/workspace/roots", {
      method: "POST",
      body: newProject.value,
    });
    roots.value.push(root);
    newProject.value = { path: "", label: "", kind: "project" };
    addDialogOpen.value = false;
    if (root.kind === "project") await selectProject(root.id);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    addingProject.value = false;
  }
}

async function removeWorkspaceRoot(root) {
  if (streaming.value)
    return ElMessage.warning("Agent 正在运行，请等待当前回复结束后再移除");
  const kindLabel =
    root.kind === "project"
      ? "项目"
      : root.kind === "data"
        ? "数据目录"
        : root.kind === "docs"
          ? "文档目录"
          : "共享目录";
  const description =
    root.kind === "project"
      ? `从罗佳移除项目“${root.label}”及其对话入口？项目将不再显示在侧栏中。`
      : `从罗佳移除${kindLabel}“${root.label}”？该目录将不再作为 Agent 的附加资源。`;
  try {
    await ElMessageBox.confirm(
      `${description}\n\n此操作只解除罗佳中的关联，不会删除或修改本地目录及其中的任何文件。`,
      "仅从罗佳移除",
      {
        type: "warning",
        confirmButtonText: "仅从罗佳移除",
        cancelButtonText: "取消",
        distinguishCancelAndClose: true,
      },
    );
    await api(
      `/api/v1/workspace/roots?rootId=${encodeURIComponent(root.id)}`,
      { method: "DELETE" },
    );

    const removingSelectedProject = selectedProjectId.value === root.id;
    roots.value = roots.value.filter((item) => item.id !== root.id);
    delete projectStates.value[root.id];

    if (removingSelectedProject) {
      sessionStorage.removeItem("dashou-project");
      const nextProject = projects.value[0];
      if (nextProject) {
        await selectProject(nextProject.id);
      } else {
        selectedProjectId.value = null;
        taskState.value = { goal: null, plan: [], history: [] };
        messages.value = [];
        changes.value = [];
        commands.value = [];
        toolApprovals.value = [];
        documents.value = [];
        activeDocument.value = null;
        documentTemplates.value = [];
        defaultDocumentTemplate.value = null;
      }
    }
    ElMessage.success(`${kindLabel}已从罗佳移除，本地文件未受影响`);
  } catch (error) {
    if (error !== "cancel" && error !== "close")
      ElMessage.error(error?.message || "移除失败");
  }
}

function finishStreamingAssistant(streamState) {
  const assistant =
    streamState.assistantId &&
    messages.value.find((item) => item.id === streamState.assistantId);
  if (assistant) assistant.streaming = false;
}

function updatePlanProgress(streamState, { runId, plan, phase, summary } = {}) {
  const key = `${runId || streamState.runKey}-plan-progress`;
  let message = messages.value.find((item) => item.id === key);
  if (!message) {
    message = {
      id: key,
      role: "plan",
      runId: runId || streamState.runKey,
      plan: plan || null,
      phase: phase || planPhaseFromPlan(plan),
      summary: summary || "",
      expanded: false,
    };
    messages.value.push(message);
  } else {
    if (plan) message.plan = plan;
    if (phase) message.phase = phase;
    if (summary) message.summary = summary;
  }
  if (message.plan && (!phase || phase === "executing"))
    message.phase = planPhaseFromPlan(message.plan, message.phase || "executing");
  return message;
}

function handleStreamEvent(event, streamState) {
  if (event.type === "context") {
    taskState.value = event.taskState;
    projectStates.value[selectedProjectId.value] = event.taskState;
    lastDecision.value = event.decision;
    syncInteractionMessages(event.taskState);
    return;
  }
  if (event.type === "assistant_delta") {
    let assistant =
      streamState.assistantId &&
      messages.value.find((item) => item.id === streamState.assistantId);
    if (!assistant) {
      assistant = {
        id: crypto.randomUUID(),
        role: "assistant",
        content: "",
        streaming: true,
      };
      messages.value.push(assistant);
      streamState.assistantId = assistant.id;
    }
    assistant.content += event.delta;
  } else if (["plan_reminder", "protocol_retry"].includes(event.type)) {
    const index = messages.value.findIndex(
      (item) => item.id === streamState.assistantId && item.streaming,
    );
    if (index >= 0) messages.value.splice(index, 1);
    streamState.assistantId = null;
  } else if (event.type === "tool_started") {
    finishStreamingAssistant(streamState);
    messages.value.push({
      id: event.tool.id,
      role: "tool",
      name: event.tool.name,
      arguments: event.tool.arguments,
      status: "running",
      expanded: false,
    });
    streamState.assistantId = null;
  } else if (event.type === "tool_finished") {
    const tool = messages.value.find((item) => item.id === event.tool.id);
    if (tool) {
      const command =
        event.tool.name === "propose_command" ? event.tool.result?.data : null;
      const terminalFailure =
        command &&
        [
          "failed",
          "timed_out",
          "stopped",
          "rejected",
          "cancelled",
          "interrupted",
        ].includes(command.status);
      const interaction =
        event.tool.name === "request_user_input"
          ? event.tool.result?.data
          : null;
      Object.assign(tool, {
        status:
          terminalFailure || !event.tool.result?.ok ? "failed" : "succeeded",
        result: event.tool.result,
        durationMs: event.tool.durationMs,
        summary: interaction
          ? "等待你的回答"
          : command
            ? commandStatusLabel(command.status)
            : event.tool.result?.ok
              ? "完成"
              : event.tool.result?.error?.message,
        ...(command
          ? {
              commandId: command.id,
              command: command.command,
              commandStatus: command.status,
              commandOutput: command.output || "",
              commandExitCode: command.exitCode,
              commandPolicy: command.policy || null,
              commandExecutionMode: command.executionMode || "host",
              commandSandbox: command.sandbox || null,
              commandEncodingWarning: String(command.output || "").includes(
                "�",
              ),
            }
          : {}),
        ...(interaction ? { interaction } : {}),
      });
      if (event.tool.result?.ok && event.tool.result?.meta?.connectorId)
        openToolInWorkbench(tool);
    }
    if (event.tool.name === "propose_command") loadCommands();
    if (
      [
        "create_document",
        "write_document_section",
        "update_document_outline",
        "reopen_document",
        "finalize_document",
        "export_document_word",
      ].includes(event.tool.name)
    )
      loadDocuments();
    streamState.assistantId = null;
  } else if (
    event.type === "approval_required" &&
    event.approval?.kind === "command"
  ) {
    const command = event.approval.command;
    commands.value = [
      command,
      ...commands.value.filter((item) => item.id !== command.id),
    ];
    const tool = [...messages.value]
      .reverse()
      .find(
        (item) =>
          item.role === "tool" &&
          item.name === "propose_command" &&
          item.status === "running",
      );
    if (tool)
      Object.assign(tool, {
        commandId: command.id,
        command: command.command,
        commandStatus: command.status,
        commandOutput: command.output || "",
        commandPolicy: command.policy || null,
        commandExecutionMode: command.executionMode || "host",
        commandSandbox: command.sandbox || null,
        summary: command.requiresApproval
          ? "安全策略要求你批准后继续"
          : "等待你批准后继续",
      });
  } else if (
    event.type === "approval_required" &&
    event.approval?.kind === "tool"
  ) {
    const approval = event.approval.toolApproval;
    toolApprovals.value = [
      approval,
      ...toolApprovals.value.filter((item) => item.id !== approval.id),
    ];
    const tool = messages.value.find((item) => item.id === approval.toolCallId);
    if (tool)
      Object.assign(tool, {
        toolApproval: approval,
        summary: `等待批准：${approval.policy?.reason || approval.toolName}`,
      });
  } else if (event.type === "command_auto_started") {
    const command = event.command;
    commands.value = [
      command,
      ...commands.value.filter((item) => item.id !== command.id),
    ];
    const tool = [...messages.value]
      .reverse()
      .find(
        (item) =>
          item.role === "tool" &&
          item.name === "propose_command" &&
          item.status === "running",
      );
    if (tool)
      Object.assign(tool, {
        commandId: command.id,
        command: command.command,
        commandStatus: command.status,
        commandOutput: command.output || "",
        commandPolicy: command.policy || null,
        commandExecutionMode: command.executionMode || "host",
        commandSandbox: command.sandbox || null,
        summary:
          command.executionMode === "sandbox" ? "正在沙箱中执行" : "自动执行中",
      });
  } else if (event.type === "checkpoint") {
    messages.value.push({
      id: crypto.randomUUID(),
      role: "system",
      status: "checkpoint",
      content: `已完成 ${event.checkpoint.completedToolRounds} 个工具轮，Agent 正在检查进度并继续任务。`,
    });
  } else if (event.type === "plan_updated") {
    updatePlanProgress(streamState, {
      runId: event.runId,
      plan: event.plan,
      phase: "executing",
    });
  } else if (event.type === "role_status") {
    if (event.role === "planner") {
      if (event.status === "degraded") ElMessage.warning(event.reason === "REQUEST_TIMEOUT" ? "Planner 请求超时，已切换到简化计划继续执行。可在设置中增加模型请求超时。" : "Planner 输出格式异常，已切换到简化计划继续执行。");
      updatePlanProgress(streamState, {
        runId: event.runId,
        plan: event.data?.steps?.length ? event.data : null,
        phase:
          event.status === "started"
            ? "planning"
            : event.status === "failed"
              ? "blocked"
              : "executing",
        summary: event.data?.summary || "",
      });
      finishStreamingAssistant(streamState);
      streamState.assistantId = null;
      scrollBottom();
      return;
    }
    if (event.role === "executor" && event.status === "started")
      updatePlanProgress(streamState, { runId: event.runId, phase: "executing" });
    if (event.role === "reviewer" && event.status === "started")
      updatePlanProgress(streamState, { runId: event.runId, phase: "reviewing" });
    if (event.role === "reviewer" && event.status === "completed" && event.data?.decision === "pass")
      updatePlanProgress(streamState, { runId: event.runId, phase: "complete" });
    if (event.role === "orchestrator" && event.status === "revising")
      updatePlanProgress(streamState, { runId: event.runId, phase: "revising" });
    const roleNames = {
      planner: "Planner",
      executor: "Executor",
      reviewer: "Reviewer",
      orchestrator: "Orchestrator",
    };
    const role = roleNames[event.role] || event.role;
    const key = `${event.runId || streamState.runKey}-role-${event.role}-${event.revision || 0}`;
    let roleMessage = messages.value.find((item) => item.id === key);
    const planSteps =
      event.role === "planner" && event.data?.steps?.length
        ? `\n${event.data.steps.map((step, index) => `${index + 1}. ${step.title}`).join("\n")}`
        : "";
    const findings =
      event.role === "reviewer" && event.data?.findings?.length
        ? `\n${event.data.findings
            .slice(0, 4)
            .map((item) => `- [${item.severity}] ${item.title || item.detail}`)
            .join("\n")}`
        : "";
    const content =
      event.status === "started"
        ? `${role} 正在工作…`
        : event.status === "direct"
          ? "任务复杂度较低，已跳过 Planner 和 Reviewer，直接执行。"
        : event.status === "reused"
          ? `${role} 继续使用已确认的计划。`
          : event.status === "revising"
            ? `${role} 根据审核结果安排返工。`
            : event.status === "failed"
              ? `${role} 运行失败：${event.data?.summary || "审核服务暂时不可用，执行结果已保留。"}${findings}`
              : `${role} 已完成${event.data?.summary ? `：${event.data.summary}` : "。"}${planSteps}${findings}`;
    if (roleMessage) roleMessage.content = content;
    else
      messages.value.push({ id: key, role: "system", status: "role", content });
    finishStreamingAssistant(streamState);
    streamState.assistantId = null;
  } else if (event.type === "done") {
    finishStreamingAssistant(streamState);
    streamState.assistantId = null;
    taskState.value = event.taskState;
    projectStates.value[selectedProjectId.value] = event.taskState;
    lastDecision.value = event.contextDecision;
    messages.value = stateMessages(event.taskState.history, event.taskState);
    syncInteractionMessages(event.taskState);
    syncToolApprovalMessages();
    syncCommandMessages();
  } else if (event.type === "error") throw new Error(event.message);
  scrollBottom();
}

function handleComposerKeydown(event) {
  if (
    event.key !== "Enter" ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.ctrlKey ||
    event.shiftKey
  )
    return;
  event.preventDefault();
  sendMessage();
}
function sendMessage() {
  const text = draft.value.trim();
  if (!text) return;
  draft.value = "";
  return runAgent(text);
}
async function respondInteraction(message, answer) {
  const text = String(answer || "").trim();
  if (!text || message.interaction?.status !== "pending") return;
  await runAgent(text, message.interaction.id);
}
async function runAgent(text, interactionId = null) {
  if (!text || streaming.value || !selectedProjectId.value) return;
  messages.value.push({
    id: crypto.randomUUID(),
    role: "user",
    content: text,
    at: new Date().toISOString(),
    ...(interactionId ? { interactionId } : {}),
  });
  streaming.value = true;
  runningProjectId.value = selectedProjectId.value;
  userNearBottom.value = true;
  scrollBottom(true);
  const projectAtStart = selectedProjectId.value,
    streamState = { assistantId: null, runKey: crypto.randomUUID() };
  streamAbortController = new AbortController();
  try {
    const response = await fetch("/api/v1/agent/stream", {
      method: "POST",
      headers: {
        "X-Dashou-Session": session,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        message: text,
        activeRootId: projectAtStart,
        resetGoal: interactionId ? false : forceNewGoal.value,
        historyChars: Number(
          historyBudgets.value[projectAtStart] || VISIBLE_HISTORY_CHARS,
        ),
        ...(interactionId ? { interactionId } : {}),
      }),
      signal: streamAbortController.signal,
    });
    if (!response.ok || !response.body)
      throw new Error(`流式请求失败 (${response.status})`);
    const reader = response.body.getReader(),
      decoder = new TextDecoder();
    let buffer = "";
    const processEventBlock = (block) => {
      const data = block
        .split(/\r?\n/)
        .find((line) => line.startsWith("data: "));
      if (data) handleStreamEvent(JSON.parse(data.slice(6)), streamState);
    };
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() || "";
      for (const block of blocks) processEventBlock(block);
      if (done) {
        if (buffer.trim()) processEventBlock(buffer);
        break;
      }
    }
    forceNewGoal.value = false;
    await Promise.all([loadChanges(), loadCommands(), loadToolApprovals()]);
  } catch (error) {
    const stopped = error.name === "AbortError";
    messages.value.push({
      id: crypto.randomUUID(),
      role: "system",
      content: stopped ? "运行已由用户停止。" : `运行失败：${error.message}`,
      status: stopped ? "stopped" : "failed",
    });
    if (!stopped) ElMessage.error(error.message);
  } finally {
    streamAbortController = null;
    messages.value.forEach((message) => {
      if (message.streaming) message.streaming = false;
    });
    streaming.value = false;
    runningProjectId.value = null;
    scrollBottom();
  }
}

function stopAgent() {
  streamAbortController?.abort();
}

async function loadSettings() {
  agentSettings.value = await api("/api/v1/agent/settings");
  settingsDraft.value = {
    authMode: agentSettings.value.authMode || "api_key",
    apiKey: "",
    baseUrl: agentSettings.value.baseUrl,
    model: agentSettings.value.model,
    maxToolRounds: agentSettings.value.maxToolRounds || 20,
    maxContextTokens: agentSettings.value.maxContextTokens || 256000,
    modelTimeoutSeconds: agentSettings.value.modelTimeoutSeconds || 600,
    maxTotalRounds: agentSettings.value.maxTotalRounds || 200,
    maxNoProgressRounds: agentSettings.value.maxNoProgressRounds || 5,
    maxRepeatedToolRounds: agentSettings.value.maxRepeatedToolRounds || 3,
    maxRunMinutes: agentSettings.value.maxRunMinutes || 30,
    approvalMode: agentSettings.value.approvalMode || "manual",
    memoryEnabled: agentSettings.value.memoryEnabled !== false,
  };
  oracleSettings.value = await api("/api/v1/database/oracle/settings");
  oracleDraft.value = {
    version: 2,
    connections: (oracleSettings.value.connections || []).map((connection) => ({
      ...connection,
      password: "",
      allowedSchemas: connection.allowedSchemas || [],
    })),
  };
  connectorSettings.value = await api("/api/v1/connectors/settings");
  connectorDraft.value = {
    version: 1,
    connections: (connectorSettings.value.connections || []).map((connection) => ({
      ...connection,
      accessToken: "",
    })),
  };
  skills.value = await api("/api/v1/skills");
  const hookData = await api(
    `/api/v1/hooks?rootId=${encodeURIComponent(selectedProjectId.value || "")}`,
  );
  hooks.value = hookData.hooks || [];
  hookEvents.value = hookData.events || [];
}
function cloneAppearance(value) {
  return JSON.parse(JSON.stringify(value || DEFAULT_APPEARANCE));
}
async function loadAppearance(rootId = selectedProjectId.value || "", resetDraft = false) {
  appearanceState.value = await api(`/api/v1/appearance?rootId=${encodeURIComponent(rootId)}`);
  if (resetDraft) {
    appearanceScope.value = rootId ? "project" : "global";
    appearanceInheritGlobal.value = Boolean(rootId && !appearanceState.value.project);
    appearanceDraft.value = cloneAppearance(appearanceState.value.project || appearanceState.value.global);
  }
}
function changeAppearanceScope(scope) {
  appearanceScope.value = scope;
  if (scope === "project") {
    appearanceInheritGlobal.value = !appearanceState.value.project;
    appearanceDraft.value = cloneAppearance(appearanceState.value.project || appearanceState.value.global);
  } else {
    appearanceInheritGlobal.value = false;
    appearanceDraft.value = cloneAppearance(appearanceState.value.global);
  }
}
function resetAppearanceDraft() {
  appearanceDraft.value = {
    ...cloneAppearance(DEFAULT_APPEARANCE),
    type: appearanceDraft.value.type,
    assetId: appearanceDraft.value.assetId,
  };
}
async function uploadWallpaper(file) {
  if (uploadingWallpaper.value) return;
  if (file.size > 100 * 1024 * 1024) return ElMessage.warning("壁纸文件必须小于 100 MB");
  uploadingWallpaper.value = true;
  try {
    const extension = file.name.split(".").pop()?.toLowerCase();
    const inferredMime = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", mp4: "video/mp4", webm: "video/webm" }[extension];
    const mime = file.type || inferredMime;
    if (!mime) throw new Error("无法识别壁纸格式");
    const response = await fetch("/api/v1/appearance/wallpapers", {
      method: "POST",
      headers: {
        "X-Dashou-Session": session,
        "X-Wallpaper-Name": encodeURIComponent(file.name),
        "Content-Type": mime,
      },
      body: file,
    });
    const payload = await response.json().catch(() => null);
    if (!payload?.ok) throw new Error(payload?.error?.message || "壁纸导入失败");
    await loadAppearance(selectedProjectId.value || "", false);
    appearanceDraft.value = { ...appearanceDraft.value, type: payload.data.type, assetId: payload.data.id };
    ElMessage.success("壁纸已导入");
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    uploadingWallpaper.value = false;
  }
}
async function deleteWallpaper(asset) {
  try {
    await ElMessageBox.confirm(`删除罗佳中的壁纸“${asset.name}”？不会删除原始文件。`, "删除壁纸", { type: "warning" });
    appearanceState.value = await api(`/api/v1/appearance/wallpapers?id=${encodeURIComponent(asset.id)}&rootId=${encodeURIComponent(selectedProjectId.value || "")}`, { method: "DELETE" });
    if (appearanceDraft.value.assetId === asset.id) appearanceDraft.value = { ...appearanceDraft.value, type: "default", assetId: "" };
  } catch (error) {
    if (error !== "cancel" && error !== "close") ElMessage.error(error.message || "删除壁纸失败");
  }
}
async function openSettings() {
  try {
    await loadSettings();
    await loadAppearance(selectedProjectId.value || "", true);
    settingsDialogOpen.value = true;
  } catch (error) {
    ElMessage.error(error.message);
  }
}
function openSkillInstaller() {
  skillInstallDraft.value.scope = selectedProjectId.value
    ? "project"
    : "global";
  skillInstallOpen.value = true;
}
async function saveSettings() {
  savingSettings.value = true;
  try {
    const failures = [];
    async function saveGroup(label, request, applyResult, clearSecrets) {
      try {
        applyResult(await request());
        clearSecrets?.();
      } catch (error) {
        failures.push(`${label}：${error.message || "保存失败"}`);
      }
    }
    await saveGroup(
      "模型与运行",
      () => api("/api/v1/agent/settings", { method: "PUT", body: settingsDraft.value }),
      (result) => { agentSettings.value = result; },
      () => { settingsDraft.value.apiKey = ""; },
    );
    await saveGroup(
      "数据库",
      () => api("/api/v1/database/oracle/settings", { method: "PUT", body: oracleDraft.value }),
      (result) => { oracleSettings.value = result; },
      () => oracleDraft.value.connections.forEach((connection) => { connection.password = ""; }),
    );
    await saveGroup(
      "业务服务",
      () => api("/api/v1/connectors/settings", { method: "PUT", body: connectorDraft.value }),
      (result) => { connectorSettings.value = result; },
      () => connectorDraft.value.connections.forEach((connection) => { connection.accessToken = ""; }),
    );
    await saveGroup(
      "外观与壁纸",
      () => api("/api/v1/appearance", {
        method: "PUT",
        body: {
          scope: appearanceScope.value,
          rootId: selectedProjectId.value || "",
          inheritGlobal: appearanceScope.value === "project" && appearanceInheritGlobal.value,
          config: appearanceDraft.value,
        },
      }),
      (result) => { appearanceState.value = result; },
    );
    if (failures.length) {
      ElMessage.error({
        message: `部分设置未保存：${failures.join("；")}`,
        duration: 7000,
        showClose: true,
      });
      return;
    }
    settingsDialogOpen.value = false;
    ElMessage.success("设置已保存");
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    savingSettings.value = false;
  }
}
function addOracleConnection() {
  const sequence = oracleDraft.value.connections.length + 1;
  oracleDraft.value.connections.push({
    id: `oracle_${sequence}`,
    label: `Oracle 连接 ${sequence}`,
    enabled: true,
    host: "",
    port: 1521,
    serviceName: "",
    user: "",
    password: "",
    allowedSchemas: [],
    configured: false,
  });
}
function removeOracleConnection(index) {
  oracleDraft.value.connections.splice(index, 1);
}
async function testOracle(connectionId) {
  testingOracle.value = connectionId;
  try {
    oracleSettings.value = await api("/api/v1/database/oracle/settings", {
      method: "PUT",
      body: oracleDraft.value,
    });
    oracleDraft.value.connections.forEach((connection) => {
      connection.configured = Boolean(
        oracleSettings.value.connections?.find(
          (item) => item.id === connection.id,
        )?.configured,
      );
    });
    const data = await api("/api/v1/database/oracle/test", {
      method: "POST",
      body: { connectionId },
    });
    const connection = oracleDraft.value.connections.find(
      (item) => item.id === connectionId,
    );
    if (connection) connection.password = "";
    ElMessage.success(
      `${data.connection?.label || connectionId} 连接成功：${data.DB_NAME || "数据库可用"}`,
    );
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    testingOracle.value = "";
  }
}
async function testConnector(connectionId) {
  testingConnector.value = connectionId;
  try {
    connectorSettings.value = await api("/api/v1/connectors/settings", {
      method: "PUT",
      body: connectorDraft.value,
    });
    connectorDraft.value.connections.forEach((connection) => {
      const saved = connectorSettings.value.connections?.find((item) => item.id === connection.id);
      connection.configured = Boolean(saved?.configured);
      connection.hasAccessToken = Boolean(saved?.hasAccessToken);
      connection.accessToken = "";
    });
    const data = await api("/api/v1/connectors/test", { method: "POST", body: { id: connectionId } });
    ElMessage.success(`${data.label || connectionId} 连接成功`);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    testingConnector.value = "";
  }
}
function insecureConnectorHttp(value) {
  try {
    const url = new URL(String(value || ""));
    const host = url.hostname.toLowerCase();
    return url.protocol === "http:" && host !== "localhost" && host !== "::1" && !host.startsWith("127.");
  } catch {
    return false;
  }
}
async function updateApprovalMode(approvalMode) {
  const previous = agentSettings.value.approvalMode || "manual";
  agentSettings.value = { ...agentSettings.value, approvalMode };
  try {
    agentSettings.value = await api("/api/v1/agent/settings", {
      method: "PUT",
      body: { approvalMode },
    });
    settingsDraft.value.approvalMode = approvalMode;
    ElMessage.success(
      {
        manual: "已切换为全部由用户审核",
        auto: "已切换为自动模式",
        sandbox: "已切换为 Bubblewrap 沙箱模式",
      }[approvalMode],
    );
  } catch (error) {
    agentSettings.value = { ...agentSettings.value, approvalMode: previous };
    ElMessage.error(error.message);
  }
}
async function setSkillEnabled(skill, enabled) {
  try {
    const updated = await api("/api/v1/skills/enabled", {
      method: "PUT",
      body: { id: skill.id, enabled },
    });
    skills.value = skills.value.map((item) =>
      item.id === skill.id ? updated : item,
    );
  } catch (error) {
    ElMessage.error(error.message);
  }
}
async function installSkill() {
  if (!skillInstallDraft.value.sourcePath.trim())
    return ElMessage.warning("请输入 Skill 来源路径");
  skillInstalling.value = true;
  try {
    const installed = await api("/api/v1/skills/install", {
      method: "POST",
      body: { ...skillInstallDraft.value, rootId: selectedProjectId.value },
    });
    skills.value = await api("/api/v1/skills");
    skillInstallDraft.value = {
      sourcePath: "",
      folderName: "",
      scope: selectedProjectId.value ? "project" : "global",
      enable: true,
    };
    skillInstallOpen.value = false;
    ElMessage.success(
      `Skill“${installed.name}”已安装${installed.enabled ? "并启用" : ""}`,
    );
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    skillInstalling.value = false;
  }
}
async function uninstallSkill(skill) {
  try {
    await ElMessageBox.confirm(
      `卸载 Skill“${skill.name}”？这会删除罗佳管理的安装副本。`,
      "卸载 Skill",
      { type: "warning", confirmButtonText: "卸载" },
    );
    await api(`/api/v1/skills/install?id=${encodeURIComponent(skill.id)}`, {
      method: "DELETE",
    });
    skills.value = await api("/api/v1/skills");
    ElMessage.success("Skill 已卸载");
  } catch (error) {
    if (error !== "cancel") ElMessage.error(error.message);
  }
}
function openHookDialog() {
  hookDraft.value.scope = selectedProjectId.value ? "project" : "global";
  hookDialogOpen.value = true;
}
async function addHook() {
  if (!hookDraft.value.command.trim())
    return ElMessage.warning("请输入 Hook 命令");
  hookSaving.value = true;
  try {
    await api("/api/v1/hooks", {
      method: "POST",
      body: { ...hookDraft.value, rootId: selectedProjectId.value },
    });
    const data = await api(
      `/api/v1/hooks?rootId=${encodeURIComponent(selectedProjectId.value)}`,
    );
    hooks.value = data.hooks || [];
    hookDialogOpen.value = false;
    hookDraft.value = {
      label: "",
      event: "file.after_write",
      command: "",
      scope: "project",
      blocking: false,
      timeoutMs: 60_000,
    };
    ElMessage.success("Hook 已添加");
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    hookSaving.value = false;
  }
}
async function setHookEnabled(hook, enabled) {
  try {
    const updated = await api("/api/v1/hooks", {
      method: "PUT",
      body: { id: hook.id, enabled },
    });
    hooks.value = hooks.value.map((item) =>
      item.id === hook.id ? updated : item,
    );
  } catch (error) {
    ElMessage.error(error.message);
  }
}
async function removeHook(hook) {
  try {
    await ElMessageBox.confirm(`删除 Hook“${hook.label}”？`, "删除 Hook", {
      type: "warning",
    });
    await api(`/api/v1/hooks?id=${encodeURIComponent(hook.id)}`, {
      method: "DELETE",
    });
    hooks.value = hooks.value.filter((item) => item.id !== hook.id);
    ElMessage.success("Hook 已删除");
  } catch (error) {
    if (error !== "cancel") ElMessage.error(error.message);
  }
}
async function openGit() {
  gitDialogOpen.value = true;
  gitDiff.value = "";
  await loadGit();
}
async function loadGit() {
  if (!selectedProjectId.value) return;
  gitLoading.value = true;
  try {
    gitState.value = await api(
      `/api/v1/git/status?rootId=${encodeURIComponent(selectedProjectId.value)}`,
    );
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    gitLoading.value = false;
  }
}
async function initializeGit() {
  try {
    gitState.value = await api("/api/v1/git/init", {
      method: "POST",
      body: { rootId: selectedProjectId.value },
    });
    ElMessage.success("Git 仓库已初始化");
  } catch (error) {
    ElMessage.error(error.message);
  }
}
async function loadGitDiff() {
  try {
    const data = await api(
      `/api/v1/git/diff?rootId=${encodeURIComponent(selectedProjectId.value)}`,
    );
    gitDiff.value =
      data.diff || "(没有未暂存 Diff；未跟踪文件不会出现在普通 Diff 中。)";
  } catch (error) {
    ElMessage.error(error.message);
  }
}
async function createGitCheckpoint() {
  try {
    const { value } = await ElMessageBox.prompt(
      "检查点名称",
      "创建 Git 检查点",
      {
        inputValue: `工作区检查点 ${new Date().toLocaleString("zh-CN")}`,
        inputValidator: (value) => Boolean(value.trim()) || "请输入名称",
      },
    );
    await api("/api/v1/git/checkpoints", {
      method: "POST",
      body: { rootId: selectedProjectId.value, label: value },
    });
    await loadGit();
    ElMessage.success("检查点已创建，工作区内容没有改变");
  } catch (error) {
    if (error !== "cancel") ElMessage.error(error.message);
  }
}
async function restoreGitCheckpoint(checkpoint) {
  try {
    await ElMessageBox.confirm(
      `恢复到“${checkpoint.label}”？罗佳会先自动保存当前状态，且不会删除额外的未跟踪文件。`,
      "恢复 Git 检查点",
      { type: "warning", confirmButtonText: "恢复" },
    );
    const data = await api("/api/v1/git/checkpoints/restore", {
      method: "POST",
      body: { rootId: selectedProjectId.value, id: checkpoint.id },
    });
    await loadGit();
    await loadGitDiff();
    ElMessage.success(data.note || "检查点已恢复");
  } catch (error) {
    if (error !== "cancel") ElMessage.error(error.message);
  }
}
async function commitGit() {
  try {
    const { value } = await ElMessageBox.prompt(
      "本次提交说明",
      "创建 Git 提交",
      {
        inputPlaceholder: "例如：实现 Hook 与 Git 工作流",
        inputValidator: (value) => Boolean(value.trim()) || "请输入提交说明",
      },
    );
    await ElMessageBox.confirm(
      "将暂存并提交当前项目中的全部变更，是否继续？",
      "确认提交",
      { type: "warning" },
    );
    const data = await api("/api/v1/git/commit", {
      method: "POST",
      body: { rootId: selectedProjectId.value, message: value },
    });
    await loadGit();
    gitDiff.value = "";
    ElMessage.success(`已提交 ${data.commit.slice(0, 8)}`);
  } catch (error) {
    if (error !== "cancel") ElMessage.error(error.message);
  }
}
async function loadChanges() {
  changes.value = await api("/api/v1/changes");
}
async function loadCommands() {
  commands.value = await api("/api/v1/commands");
  syncCommandMessages();
}
async function loadToolApprovals() {
  toolApprovals.value = await api(
    `/api/v1/tool-approvals?rootId=${encodeURIComponent(selectedProjectId.value || "")}`,
  );
  syncToolApprovalMessages();
}
function completedSectionCount(documentItem) {
  return documentItem.sections.filter(
    (section) => section.status === "completed",
  ).length;
}
function documentProgress(documentItem) {
  return Math.min(
    100,
    Math.round(
      ((Number(documentItem.contentChars) || 0) /
        Math.max(1, Number(documentItem.targetChars) || 1)) *
        100,
    ),
  );
}
function templatePlaceholders(template) {
  return (
    template.inspection?.placeholders
      ?.map((item) => `{{${item}}}`)
      .join("、") || "未识别"
  );
}
function selectDocument(documentItem) {
  activeDocument.value = documentItem;
  activeSection.value = null;
}
async function loadDocuments() {
  documents.value = selectedProjectId.value
    ? await api(
        `/api/v1/documents?rootId=${encodeURIComponent(selectedProjectId.value)}`,
      )
    : [];
  const selected =
    documents.value.find((item) => item.id === activeDocument.value?.id) ||
    documents.value[0] ||
    null;
  activeDocument.value = selected;
  if (activeSection.value && selected)
    activeSection.value =
      selected.sections.find(
        (section) => section.id === activeSection.value.id,
      ) || null;
}
async function previewDocumentSection(documentItem, section) {
  activeSection.value = { ...section };
  documentPreviewLoading.value = true;
  try {
    const detail = await api(
      `/api/v1/documents?rootId=${encodeURIComponent(selectedProjectId.value)}&documentId=${encodeURIComponent(documentItem.id)}&sectionId=${encodeURIComponent(section.id)}`,
    );
    activeSection.value = detail.sections[0] || { ...section };
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    documentPreviewLoading.value = false;
  }
}
function prepareDocumentAction(action, documentItem, section = null) {
  const identity = `文档标题：${documentItem.title}\n文档 ID：${documentItem.id}\n文件路径：${documentItem.path}`;
  const prompts = {
    continue: documentItem.reportSpec
      ? `请更新下面的规范化测试报告。先使用 get_document 读取 ReportSpec 和审核状态；如已定稿，先使用 reopen_document。重新读取发生变化的证据，调用 validate_report_facts 校验完整事实，再调用 apply_report_spec 整体重新生成；不要使用 write_document_section 或 update_document_outline 绕过规范。\n\n${identity}\n规范：${documentItem.reportSpec.id} v${documentItem.reportSpec.version}\n\n需要更新的内容：\n`
      : `请继续处理下面的项目文档。先使用 get_document 读取当前进度，${documentItem.status === "finalized" ? "使用 reopen_document 重新打开为新修订，" : ""}然后从未完成章节继续逐节撰写；遇到关键结构问题先询问我。\n\n${identity}\n\n补充要求：\n`,
    outline: `请调整下面文档的大纲。先使用 get_document 获取现有 sectionId，使用 update_document_outline 保留不需要改动的已有章节内容；在实际修改前先把建议大纲发给我确认。\n\n${identity}\n\n我的调整意见：\n`,
    revise: `请修改下面文档的指定章节。先读取该章节；如果文档已经定稿，先使用 reopen_document 创建新修订。修改后检查与前后章节的一致性。\n\n${identity}\n章节：${section?.title || ""}\n章节 ID：${section?.id || ""}\n\n修改要求：\n`,
    finalize: `请检查并定稿下面的文档。先读取文档进度，补齐未完成内容，然后检查事实、前后一致性和写作风格；只有检查通过后才能调用 finalize_document。\n\n${identity}\n`,
  };
  draft.value = prompts[action];
  documentsOpen.value = false;
}
function startDocumentDraft() {
  documentsOpen.value = false;
  draft.value =
    "请根据以下材料撰写一份正式的中文技术报告，控制在 10 页以内。Markdown 只作为内部源格式，正文请从一开始就采用技术报告体例，以完整论述段落为主，避免写成 README、聊天回答或列表提纲。请先整理 Brief 和大纲，关键结构需要我确认后再逐章撰写：\n\n";
}
async function loadDocumentTemplates() {
  if (!selectedProjectId.value) return;
  try {
    const data = await api(
      `/api/v1/document-templates?rootId=${encodeURIComponent(selectedProjectId.value)}`,
    );
    documentTemplates.value = data.templates || [];
    defaultDocumentTemplate.value = data.defaultTemplate || null;
  } catch (error) {
    ElMessage.error(error.message);
  }
}
async function addDocumentTemplate() {
  if (!newTemplate.value.sourcePath.trim())
    return ElMessage.warning("请输入模板文件路径");
  templateAdding.value = true;
  try {
    await api("/api/v1/document-templates", {
      method: "POST",
      body: { ...newTemplate.value, rootId: selectedProjectId.value },
    });
    newTemplate.value = {
      sourcePath: "",
      label: "",
      description: "",
      scope: "project",
    };
    await loadDocumentTemplates();
    ElMessage.success("Word 模板已添加");
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    templateAdding.value = false;
  }
}
async function setDefaultTemplate(template) {
  try {
    await api("/api/v1/document-templates/default", {
      method: "PUT",
      body: { rootId: selectedProjectId.value, templateId: template.id },
    });
    await loadDocumentTemplates();
    ElMessage.success(`已将“${template.label}”设为当前项目默认模板`);
  } catch (error) {
    ElMessage.error(error.message);
  }
}
async function removeTemplate(template) {
  try {
    await ElMessageBox.confirm(
      `删除模板“${template.label}”？已导出的 Word 文件不会受影响。`,
      "删除 Word 模板",
      { type: "warning" },
    );
    await api(
      `/api/v1/document-templates?id=${encodeURIComponent(template.id)}`,
      { method: "DELETE" },
    );
    await loadDocumentTemplates();
  } catch (error) {
    if (error !== "cancel") ElMessage.error(error.message);
  }
}
async function openWordExport(documentItem) {
  await loadDocumentTemplates();
  const outputPath = String(documentItem.path || "report.md").replace(
    /\.md$/i,
    ".docx",
  );
  wordExportDraft.value = {
    documentId: documentItem.id,
    templateId:
      defaultDocumentTemplate.value?.id || documentTemplates.value[0]?.id || "",
    path: outputPath,
    author: "",
    date: new Date().toISOString().slice(0, 10),
  };
  wordExportDialogOpen.value = true;
}
async function exportWord() {
  if (!wordExportDraft.value.templateId || !wordExportDraft.value.path.trim())
    return ElMessage.warning("请选择模板并填写输出路径");
  wordExporting.value = true;
  try {
    const data = await api("/api/v1/documents/export-word", {
      method: "POST",
      body: { ...wordExportDraft.value, rootId: selectedProjectId.value },
    });
    wordExportDialogOpen.value = false;
    ElMessage.success(`Word 已导出：${data.path}`);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    wordExporting.value = false;
  }
}
function openChange(change) {
  activeChange.value = change;
  changeDialogOpen.value = true;
}
async function approveChange(change) {
  try {
    await ElMessageBox.confirm(`写入 ${change.path}？`, "批准文件修改", {
      type: "warning",
    });
    await api("/api/v1/changes/approve", {
      method: "POST",
      body: { id: change.id },
    });
    changeDialogOpen.value = false;
    await loadChanges();
  } catch (error) {
    if (error !== "cancel") ElMessage.error(error.message);
  }
}
async function rejectChange(change) {
  try {
    await api("/api/v1/changes/reject", {
      method: "POST",
      body: { id: change.id },
    });
    changeDialogOpen.value = false;
    await loadChanges();
  } catch (error) {
    ElMessage.error(error.message);
  }
}
async function approveCommand(message) {
  const command = commandRecord(message);
  if (!command) return ElMessage.error("找不到命令记录");
  try {
    await ElMessageBox.confirm(command.command, "运行命令？", {
      type: "warning",
    });
    await api("/api/v1/commands/approve", {
      method: "POST",
      body: { id: command.id },
    });
    await loadCommands();
  } catch (error) {
    if (error !== "cancel") ElMessage.error(error.message);
  }
}
async function approveTool(message) {
  const approval = message.toolApproval;
  if (!approval) return ElMessage.error("找不到工具审批");
  try {
    await ElMessageBox.confirm(
      `${toolLabel(approval.toolName)}\n${approval.policy?.reason || ""}`,
      "批准高风险工具？",
      { type: "warning" },
    );
    const updated = await api("/api/v1/tool-approvals/approve", {
      method: "POST",
      body: { id: approval.id },
    });
    message.toolApproval = updated;
    toolApprovals.value = toolApprovals.value.map((item) =>
      item.id === updated.id ? updated : item,
    );
  } catch (error) {
    if (error !== "cancel") ElMessage.error(error.message);
  }
}
async function rejectTool(message) {
  const approval = message.toolApproval;
  if (!approval) return ElMessage.error("找不到工具审批");
  try {
    const updated = await api("/api/v1/tool-approvals/reject", {
      method: "POST",
      body: { id: approval.id },
    });
    message.toolApproval = updated;
    toolApprovals.value = toolApprovals.value.map((item) =>
      item.id === updated.id ? updated : item,
    );
  } catch (error) {
    ElMessage.error(error.message);
  }
}
async function approveAll() {
  try {
    await ElMessageBox.confirm(
      `将应用 ${projectChanges.value.length} 个旧文件提案、启动 ${pendingCommandApprovals.value.length} 条命令，并批准 ${pendingToolApprovals.value.length} 个高风险工具。`,
      "全部同意当前项目的待确认项？",
      { type: "warning", confirmButtonText: "全部同意" },
    );
  } catch (error) {
    return;
  }
  approvingAll.value = true;
  const failures = [];
  try {
    for (const change of [...projectChanges.value]) {
      try {
        await api("/api/v1/changes/approve", {
          method: "POST",
          body: { id: change.id },
        });
      } catch (error) {
        failures.push(`${change.path}: ${error.message}`);
      }
    }
    for (const command of [...pendingCommandApprovals.value]) {
      try {
        await api("/api/v1/commands/approve", {
          method: "POST",
          body: { id: command.id },
        });
      } catch (error) {
        failures.push(`${command.command}: ${error.message}`);
      }
    }
    for (const approval of [...pendingToolApprovals.value]) {
      try {
        await api("/api/v1/tool-approvals/approve", {
          method: "POST",
          body: { id: approval.id },
        });
      } catch (error) {
        failures.push(`${approval.toolName}: ${error.message}`);
      }
    }
    await Promise.all([loadChanges(), loadCommands(), loadToolApprovals()]);
    if (failures.length)
      ElMessage.warning(`已处理其余项目，${failures.length} 项失败。`);
    else ElMessage.success("当前项目的待确认项已全部同意。");
  } finally {
    approvingAll.value = false;
  }
}
async function rejectCommand(message) {
  const command = commandRecord(message);
  if (!command) return ElMessage.error("找不到命令记录");
  await api("/api/v1/commands/reject", {
    method: "POST",
    body: { id: command.id },
  });
  await loadCommands();
}
async function stopCommand(message) {
  const command = commandRecord(message);
  if (!command) return ElMessage.error("找不到命令记录");
  await api("/api/v1/commands/stop", {
    method: "POST",
    body: { id: command.id },
  });
  await loadCommands();
}
async function openDiagnostics() {
  diagnosticsOpen.value = true;
}
async function loadDiagnostics() {
  diagnosticsLoading.value = true;
  try {
    diagnostics.value = await api(
      `/api/v1/runtime/diagnostics?rootId=${encodeURIComponent(selectedProjectId.value || "")}`,
    );
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    diagnosticsLoading.value = false;
  }
}

onMounted(async () => {
  try {
    await Promise.all([
      loadRoots(),
      loadSettings(),
      loadChanges(),
      loadCommands(),
    ]);
    await loadAppearance(selectedProjectId.value || "", false);
    commandPollTimer = setInterval(() => {
      if (commands.value.some((command) => command.status === "running"))
        loadCommands();
    }, 1000);
  } catch (error) {
    ElMessage.error(error.message);
  }
});
onUnmounted(() => {
  if (commandPollTimer) clearInterval(commandPollTimer);
  endWorkbenchResize();
});
</script>

<style>
* {
  box-sizing: border-box;
}
html,
body,
#app {
  width: 100%;
  height: 100%;
  margin: 0;
  font-family: Inter, "Microsoft YaHei", system-ui, sans-serif;
  color: #202124;
  background: #fff;
}
button {
  font: inherit;
}
.codex-shell {
  position: relative;
  display: grid;
  grid-template-columns: 270px minmax(0, 1fr);
  width: 100%;
  height: 100vh;
  overflow: hidden;
  isolation: isolate;
}
.codex-shell.workbench-open {
  grid-template-columns: 270px minmax(420px, 1fr) var(--workbench-width);
}
.project-sidebar {
  position: relative;
  z-index: 1;
  display: flex;
  min-width: 0;
  flex-direction: column;
  padding: 16px 12px 12px;
  border-right: 1px solid #e6e6e6;
  background: var(--sidebar-bg, #f7f7f5);
}
.brand-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 8px 18px;
}
.brand-row img {
  width: 34px;
  height: 34px;
  object-fit: contain;
}
.brand-row strong,
.brand-row span {
  display: block;
}
.brand-row strong {
  font-size: 16px;
}
.brand-row span {
  margin-top: 2px;
  color: #858585;
  font-size: 11px;
}
.new-project {
  width: 100%;
  justify-content: flex-start;
  border-color: #ddd;
  background: #fff;
  color: #333;
}
.sidebar-label {
  margin: 20px 8px 8px;
  color: #8a8a86;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
}
.project-list {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.project-row {
  display: flex;
  align-items: center;
  gap: 2px;
}
.project-item {
  display: flex;
  min-width: 0;
  flex: 1;
  align-items: center;
  gap: 9px;
  padding: 9px 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  cursor: pointer;
  text-align: left;
}
.project-item:hover {
  background: #ececea;
}
.project-item.active {
  background: #e4e4e1;
}
.project-item:disabled {
  cursor: default;
  opacity: 0.72;
}
.project-avatar {
  display: grid;
  width: 30px;
  height: 30px;
  flex: 0 0 auto;
  place-items: center;
  border: 1px solid #d8d8d4;
  border-radius: 7px;
  background: #fff;
  color: #555;
  font-size: 12px;
  font-weight: 700;
}
.project-copy {
  min-width: 0;
  flex: 1;
}
.project-copy strong,
.project-copy small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.project-copy strong {
  font-size: 13px;
}
.project-copy small {
  margin-top: 3px;
  color: #888;
  font-size: 10px;
}
.running-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #4d8f68;
  box-shadow: 0 0 0 3px #dceadf;
}
.sidebar-bottom {
  display: grid;
  gap: 3px;
  padding-top: 10px;
  border-top: 1px solid #e1e1de;
}
.sidebar-bottom button {
  padding: 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #666;
  cursor: pointer;
  text-align: left;
}
.sidebar-bottom button:hover {
  background: #e8e8e5;
}
.resource-label {
  margin-top: 10px;
}
.resource-list {
  max-height: 110px;
  overflow: auto;
  padding-bottom: 8px;
}
.resource-list > div {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 5px 8px;
}
.resource-list span {
  padding: 2px 4px;
  border-radius: 4px;
  background: #e5e5e1;
  color: #777;
  font-size: 9px;
}
.resource-list strong {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  color: #666;
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.root-remove-button {
  flex: 0 0 auto;
  padding: 4px 6px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: #8b8b87;
  cursor: pointer;
  font-size: 10px;
  line-height: 1;
}
.root-remove-button:hover {
  background: #f4dddd;
  color: #a33d3d;
}
.root-remove-button:focus-visible {
  outline: 2px solid #b75b5b;
  outline-offset: 1px;
}
.root-remove-button:disabled {
  cursor: default;
  opacity: 0.45;
}
.conversation-shell {
  position: relative;
  z-index: 1;
  display: flex;
  min-width: 0;
  height: 100vh;
  flex-direction: column;
  background: var(--chat-bg, #fff);
}
.conversation-header {
  display: flex;
  height: 66px;
  flex: 0 0 auto;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  padding: 0 28px;
  border-bottom: 1px solid #ececec;
}
.conversation-header h1 {
  margin: 0;
  font-size: 15px;
}
.conversation-header p {
  max-width: 520px;
  margin: 4px 0 0;
  overflow: hidden;
  color: #929292;
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.header-meta {
  display: flex;
  align-items: center;
  gap: 10px;
}
.header-meta > span {
  color: #999;
  font-size: 11px;
}
.message-scroller {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-color: rgba(79, 88, 83, 0.42) transparent;
  scrollbar-width: thin;
}
.message-scroller::-webkit-scrollbar {
  width: 10px;
}
.message-scroller::-webkit-scrollbar-track,
.message-scroller::-webkit-scrollbar-corner {
  background: transparent;
}
.message-scroller::-webkit-scrollbar-thumb {
  min-height: 44px;
  border: 3px solid transparent;
  border-radius: 999px;
  background: rgba(79, 88, 83, 0.42);
  background-clip: padding-box;
}
.message-scroller::-webkit-scrollbar-thumb:hover {
  background: rgba(57, 66, 61, 0.64);
  background-clip: padding-box;
}
.message-scroller::-webkit-scrollbar-button {
  display: none;
  width: 0;
  height: 0;
}
.message-scroller > * {
  width: min(860px, calc(100% - 48px));
  margin-right: auto;
  margin-left: auto;
}
.conversation-empty {
  padding-top: 16vh;
  text-align: center;
}
.conversation-empty img,
.no-project img {
  width: 64px;
  height: 64px;
  object-fit: contain;
}
.conversation-empty h2,
.no-project h2 {
  margin: 18px 0 8px;
  font-size: 22px;
}
.conversation-empty p {
  max-width: 500px;
  margin: auto;
  color: #777;
  line-height: 1.7;
}
.message-row {
  padding: 16px 0;
}
.message-user {
  display: flex;
  justify-content: flex-end;
}
.user-bubble {
  max-width: 74%;
  padding: 11px 15px;
  border-radius: 18px 18px 4px 18px;
  background: #f0f0ed;
  font-size: 14px;
  line-height: 1.65;
  white-space: pre-wrap;
}
.assistant-message {
  display: grid;
  grid-template-columns: 30px minmax(0, 1fr);
  gap: 12px;
}
.assistant-avatar {
  width: 30px;
  height: 30px;
  overflow: hidden;
  border: 1px solid #e8e8e8;
  border-radius: 8px;
}
.assistant-avatar img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.markdown-body {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  color: #292929;
  font-size: 14px;
  line-height: 1.75;
}
.markdown-body > :first-child {
  margin-top: 2px;
}
.markdown-body > :last-child {
  margin-bottom: 0;
}
.markdown-body p,
.markdown-body ul,
.markdown-body ol,
.markdown-body blockquote {
  margin: 0.55em 0;
}
.markdown-body h1,
.markdown-body h2,
.markdown-body h3,
.markdown-body h4,
.markdown-body h5,
.markdown-body h6 {
  margin: 1em 0 0.45em;
  line-height: 1.35;
}
.markdown-body h1 {
  font-size: 1.5em;
}
.markdown-body h2 {
  font-size: 1.3em;
}
.markdown-body h3 {
  font-size: 1.15em;
}
.markdown-body blockquote {
  padding-left: 12px;
  border-left: 3px solid #d8d8d5;
  color: #666;
}
.markdown-body hr {
  margin: 1em 0;
  border: 0;
  border-top: 1px solid #ddd;
}
.markdown-body img {
  max-width: 100%;
  height: auto;
  border-radius: 6px;
}
.markdown-body pre {
  max-width: 100%;
  padding: 14px;
  overflow: auto;
  border-radius: 8px;
  background: #181818;
  color: #eee;
  font:
    12px/1.6 ui-monospace,
    SFMono-Regular,
    Menlo,
    monospace;
}
.markdown-body code:not(pre code) {
  padding: 2px 5px;
  border-radius: 4px;
  background: #f0f0ed;
  font-size: 12px;
}
.markdown-body table {
  display: block;
  width: 100%;
  max-width: 100%;
  overflow-x: auto;
  border-collapse: collapse;
}
.markdown-body th,
.markdown-body td {
  padding: 7px;
  border: 1px solid #ddd;
  text-align: left;
  white-space: nowrap;
}
.history-folded {
  margin-top: 14px;
  padding: 8px 12px;
  border-radius: 7px;
  background: #f3f3f0;
  color: #888;
  font-size: 11px;
  text-align: center;
}
.message-tool,
.message-tool_group {
  padding-top: 3px;
  padding-bottom: 3px;
}
.tool-card {
  margin: 0 42px;
  overflow: hidden;
  border: 1px solid #e6e6e3;
  border-radius: 7px;
  background: #fbfbf9;
}
.tool-title {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border: 0;
  background: transparent;
  cursor: pointer;
  text-align: left;
}
.tool-title strong {
  font-size: 11px;
}
.tool-title span:not(.tool-icon) {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  color: #858585;
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tool-title small {
  color: #aaa;
  font-size: 9px;
}
.tool-title b {
  color: #999;
}
.tool-workbench-button {
  margin: 0 10px 8px 36px;
  padding: 4px 8px;
  border: 1px solid #d7dfd8;
  border-radius: 5px;
  background: #f4f8f5;
  color: #42644c;
  cursor: pointer;
  font-size: 9px;
}
.tool-icon {
  display: grid;
  width: 18px;
  height: 18px;
  place-items: center;
  border-radius: 50%;
  background: #e2eee5;
  color: #35704b;
  font-size: 10px;
}
.tool-running .tool-icon {
  background: #ece9dd;
  color: #876f22;
  animation: pulse 1s infinite;
}
.tool-failed .tool-icon {
  background: #f5dddd;
  color: #a23f3f;
}
.tool-details {
  display: grid;
  gap: 8px;
  padding: 0 10px 9px 36px;
}
.tool-details label {
  display: block;
  margin-bottom: 4px;
  color: #888;
  font-size: 10px;
}
.tool-details pre,
.diagnostic-json {
  max-height: 220px;
  margin: 0;
  padding: 9px;
  overflow: auto;
  border-radius: 6px;
  background: #efefec;
  color: #555;
  font:
    11px/1.5 ui-monospace,
    monospace;
  white-space: pre-wrap;
  word-break: break-word;
}
.tool-group-card {
  background: #f8f8f5;
}
.tool-group-items {
  padding: 0 9px 8px 35px;
}
.tool-group-item {
  border-top: 1px solid #e8e8e4;
}
.tool-group-item > button {
  display: grid;
  width: 100%;
  grid-template-columns: 18px minmax(0, 1fr) auto 14px;
  align-items: center;
  gap: 7px;
  padding: 6px 2px;
  border: 0;
  background: transparent;
  color: #777;
  cursor: pointer;
  text-align: left;
}
.tool-group-item > button span {
  color: #aaa;
  font-size: 9px;
}
.tool-group-item > button code {
  overflow: hidden;
  color: #555;
  font:
    10px ui-monospace,
    monospace;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tool-group-item > button small {
  color: #999;
  font-size: 9px;
}
.tool-group-item > button b {
  color: #aaa;
  font-size: 10px;
}
.tool-group-item .tool-details {
  padding: 0 0 8px 25px;
}
.plan-progress-dock {
  z-index: 2;
  flex: 0 0 auto;
  padding: 9px 24px;
  border-bottom: 1px solid #eef0f1;
  background: rgba(255, 255, 255, 0.96);
}
.plan-progress-card {
  width: min(860px, 100%);
  margin: 0 auto;
  overflow: hidden;
  border: 1px solid #e1e4e6;
  border-radius: 8px;
  background: #fafbfb;
}
.plan-progress-header {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 9px;
  padding: 9px 11px 8px;
  border: 0;
  background: transparent;
  color: #4c5963;
  cursor: pointer;
  text-align: left;
}
.plan-progress-icon {
  display: grid;
  width: 20px;
  height: 20px;
  flex: 0 0 auto;
  place-items: center;
  border-radius: 50%;
  background: #e7edf1;
  color: #526c7e;
  font-size: 11px;
  font-weight: 700;
}
.plan-progress-copy {
  min-width: 0;
  flex: 1;
}
.plan-progress-copy strong,
.plan-progress-copy small {
  display: block;
}
.plan-progress-copy strong {
  font-size: 11px;
  font-weight: 600;
}
.plan-progress-copy small {
  margin-top: 2px;
  overflow: hidden;
  color: #8a9298;
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.plan-progress-count {
  color: #7b858d;
  font: 10px ui-monospace, monospace;
}
.plan-progress-header b {
  color: #9aa1a6;
  font-size: 10px;
}
.plan-progress-track {
  height: 2px;
  background: #ecefee;
}
.plan-progress-track > span {
  display: block;
  height: 100%;
  border-radius: 2px;
  background: #718b7b;
  transition: width 180ms ease;
}
.plan-progress-steps {
  display: grid;
  gap: 1px;
  padding: 7px 11px 9px 39px;
  border-top: 1px solid #edf0f1;
}
.plan-progress-step {
  display: grid;
  grid-template-columns: 15px minmax(0, 1fr);
  gap: 5px;
  align-items: start;
  padding: 3px 0;
  color: #7f888f;
}
.plan-progress-step > span {
  font-size: 10px;
  line-height: 16px;
  text-align: center;
}
.plan-progress-step strong,
.plan-progress-step small {
  display: block;
}
.plan-progress-step strong {
  color: #5d656b;
  font-size: 10px;
  font-weight: 500;
  line-height: 16px;
}
.plan-progress-step small {
  color: #a0a6aa;
  font-size: 9px;
}
.plan-step-completed strong,
.plan-step-skipped strong {
  color: #92999d;
}
.plan-step-in_progress > span,
.plan-step-in_progress strong {
  color: #3f6952;
}
.plan-step-blocked > span,
.plan-step-blocked strong,
.plan-phase-blocked .plan-progress-icon {
  color: #9a4c4c;
}
.plan-phase-planning .plan-progress-icon,
.plan-phase-executing .plan-progress-icon,
.plan-phase-reviewing .plan-progress-icon,
.plan-phase-revising .plan-progress-icon {
  animation: pulse 1.2s infinite;
}
.plan-phase-complete .plan-progress-icon {
  background: #e2eee5;
  color: #35704b;
}
.system-message {
  margin-left: 42px;
  padding: 9px 12px;
  border-left: 3px solid #d16464;
  color: #9a3f3f;
  font-size: 12px;
}
.thinking-row {
  padding: 12px 42px;
  color: #888;
  font-size: 12px;
}
.thinking-row span {
  display: inline-block;
  width: 4px;
  height: 4px;
  margin-right: 3px;
  border-radius: 50%;
  background: #888;
  animation: pulse 1s infinite;
}
.system-message.system-checkpoint {
  border-left-color: #9a9a92;
  color: #777;
}
.system-message.system-role {
  border-left-color: #6f8294;
  color: #5d6f80;
  white-space: pre-wrap;
}
.inline-approval {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-top: 10px;
  padding: 12px 14px;
  border: 1px solid #e3d9b8;
  border-radius: 9px;
  background: #fffdf6;
}
.inline-approval > div {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 10px;
}
.inline-approval strong,
.inline-approval small {
  display: block;
}
.inline-approval strong {
  font-size: 12px;
}
.inline-approval small {
  max-width: 520px;
  margin-top: 4px;
  overflow: hidden;
  color: #777;
  font:
    11px ui-monospace,
    monospace;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.approval-icon {
  color: #8f7127;
  font-family: ui-monospace, monospace;
}
.inline-command-result {
  position: relative;
  padding: 0 11px 11px 39px;
}
.inline-command-line {
  display: flex;
  align-items: center;
  gap: 10px;
}
.inline-command-line code {
  min-width: 0;
  flex: 1;
  padding: 8px 10px;
  overflow: auto;
  border-radius: 6px;
  background: #232323;
  color: #e7e7e7;
  font:
    11px/1.5 ui-monospace,
    monospace;
  white-space: pre-wrap;
}
.inline-command-line span,
.inline-command-result > small {
  flex: 0 0 auto;
  color: #888;
  font-size: 10px;
}
.inline-command-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
  margin-top: 8px;
}
.inline-command-result pre {
  max-height: 220px;
  margin: 8px 0 0;
  padding: 9px 10px;
  overflow: auto;
  border-radius: 6px;
  background: #191919;
  color: #e8e8e8;
  font:
    11px/1.5 ui-monospace,
    monospace;
  white-space: pre-wrap;
  word-break: break-word;
}
.inline-command-result > small {
  display: block;
  margin-top: 6px;
  text-align: right;
}
.inline-command-result > .encoding-warning,
.inline-command-result > .policy-warning,
.inline-command-result > .policy-denied {
  color: #b46a32;
  text-align: left;
}
.inline-command-result > .policy-denied {
  color: #a23f3f;
}
.inline-tool-approval {
  margin: 0 11px 11px 39px;
  padding: 11px 12px;
  border: 1px solid #e3d9b8;
  border-radius: 8px;
  background: #fffdf6;
}
.inline-tool-approval strong,
.inline-tool-approval small,
.inline-tool-approval code {
  display: block;
}
.inline-tool-approval strong {
  font-size: 12px;
}
.inline-tool-approval small {
  margin-top: 4px;
  color: #777;
  font-size: 10px;
  line-height: 1.5;
}
.inline-tool-approval code {
  margin-top: 5px;
  color: #9a7124;
  font-size: 10px;
}
.inline-user-question {
  margin: 0 11px 11px 39px;
  padding: 12px;
  border: 1px solid #ddd8c7;
  border-radius: 8px;
  background: #fffdf6;
}
.inline-user-question > strong {
  display: block;
  font-size: 13px;
  line-height: 1.55;
}
.inline-user-question > p {
  margin: 6px 0 0;
  color: #777;
  font-size: 11px;
  line-height: 1.6;
}
.question-options {
  display: grid;
  gap: 7px;
  margin-top: 10px;
}
.question-option {
  display: block;
  padding: 8px 10px;
  border: 1px solid #d7d4c8;
  border-radius: 7px;
  background: #fff;
  color: #444;
  cursor: pointer;
  text-align: left;
}
.question-option:hover {
  border-color: #999481;
  background: #faf8ef;
}
.question-option:disabled {
  cursor: default;
  opacity: 0.55;
}
.question-option strong,
.question-option small {
  display: block;
}
.question-option strong {
  font-size: 12px;
}
.question-option small {
  margin-top: 3px;
  color: #888;
  font-size: 10px;
}
.question-free-text {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: end;
  gap: 8px;
  margin-top: 10px;
}
.question-answer {
  margin-top: 9px;
  padding: 8px 10px;
  border-radius: 6px;
  background: #f0f3ed;
}
.question-answer span {
  color: #71806b;
  font-size: 10px;
}
.question-answer p {
  margin: 3px 0 0;
  color: #465141;
  font-size: 12px;
  white-space: pre-wrap;
}
.composer-wrap {
  flex: 0 0 auto;
  padding: 14px 24px 12px;
  background: linear-gradient(transparent, #fff 18%);
}
.wallpaper-active .project-sidebar,
.wallpaper-active .conversation-shell,
.wallpaper-active .workbench-panel {
  backdrop-filter: blur(var(--glass-blur));
  -webkit-backdrop-filter: blur(var(--glass-blur));
}
.wallpaper-active .workbench-panel { z-index: 1; background: var(--workbench-bg) !important; }
.wallpaper-active .workbench-header,
.wallpaper-active .workbench-tabs,
.wallpaper-active .workbench-controls { background: rgba(255,255,255,.46) !important; }
.wallpaper-active .workbench-preview,
.wallpaper-active .artifact-workbench { background: rgba(255,255,255,.56) !important; }
.wallpaper-active .conversation-header { background: rgba(255,255,255,.18); }
.wallpaper-active .message-scroller {
  scrollbar-color: rgba(42, 51, 47, 0.5) transparent;
}
.wallpaper-active .message-scroller::-webkit-scrollbar-thumb {
  background: rgba(42, 51, 47, 0.5);
  background-clip: padding-box;
}
.wallpaper-active .message-scroller::-webkit-scrollbar-thumb:hover {
  background: rgba(30, 37, 34, 0.72);
  background-clip: padding-box;
}
.wallpaper-active .composer-wrap { background: linear-gradient(transparent, var(--chat-bg) 24%); }
.wallpaper-active .composer { border-color: rgba(255,255,255,.5); background: rgba(255,255,255,.48); backdrop-filter: blur(12px); box-shadow: 0 10px 34px rgba(30,40,36,.15); }
.wallpaper-active .composer .el-textarea__inner { background: transparent !important; }
.wallpaper-active .user-bubble { background: rgba(244,244,240,.76); backdrop-filter: blur(8px); }
.wallpaper-active .tool-card { background: rgba(251,251,249,.72); backdrop-filter: blur(8px); }
.wallpaper-active .project-item:hover { background: rgba(236,236,234,.64); }
.wallpaper-active .project-item.active { background: rgba(228,228,225,.72); }
.wallpaper-active .project-avatar { border-color: rgba(255,255,255,.5); background: rgba(255,255,255,.42); }
.wallpaper-active .new-project {
  border-color: rgba(255,255,255,.46);
  background: rgba(255,255,255,.24);
  color: #34433b;
  box-shadow: inset 0 1px 0 rgba(255,255,255,.4), 0 5px 18px rgba(42,54,47,.06);
  backdrop-filter: blur(10px);
}
.wallpaper-active .new-project:hover { border-color: rgba(255,255,255,.7); background: rgba(255,255,255,.36); }
.wallpaper-active .header-meta .el-button {
  border-color: rgba(255,255,255,.48) !important;
  background: rgba(255,255,255,.24) !important;
  color: #3f5048 !important;
  box-shadow: inset 0 1px 0 rgba(255,255,255,.35), 0 4px 14px rgba(42,54,47,.06);
  backdrop-filter: blur(10px);
}
.wallpaper-active .header-meta .el-button:hover { background: rgba(255,255,255,.4) !important; color: #263a30 !important; }
.wallpaper-active .plan-progress-dock { padding-top: 8px; padding-bottom: 8px; border-bottom: 0; background: transparent; }
.wallpaper-active .plan-progress-card {
  border-color: rgba(255,255,255,.46);
  background: rgba(255,255,255,.3);
  box-shadow: inset 0 1px 0 rgba(255,255,255,.42), 0 8px 26px rgba(38,48,43,.1);
  backdrop-filter: blur(13px);
}
.wallpaper-active .plan-progress-icon { background: rgba(226,236,231,.58); }
.wallpaper-active .plan-progress-track { background: rgba(255,255,255,.28); }
.wallpaper-active .plan-progress-steps { border-top-color: rgba(255,255,255,.32); }
.wallpaper-active .markdown-body code:not(pre code) {
  padding: 0 2px;
  border-bottom: 1px solid rgba(48,77,105,.42);
  border-radius: 0;
  background: transparent;
  color: #304d69;
  font-weight: 650;
  text-shadow: 0 1px 0 rgba(255,255,255,.45);
}
.wallpaper-active .history-folded { background: rgba(255,255,255,.28); color: #4f6359; backdrop-filter: blur(8px); }
.composer {
  width: min(860px, 100%);
  margin: auto;
  padding: 10px 12px 8px;
  border: 1px solid #d8d8d5;
  border-radius: 14px;
  background: #fff;
  box-shadow: 0 8px 30px #00000010;
}
.composer .el-textarea__inner {
  padding: 4px;
  border: 0;
  box-shadow: none;
  font-size: 14px;
  line-height: 1.6;
}
.composer-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-top: 5px;
}
.composer-footer > div {
  display: flex;
  align-items: center;
  gap: 12px;
}
.composer-footer span {
  color: #999;
  font-size: 10px;
}
.composer-action {
  display: grid;
  width: 42px;
  height: 42px;
  flex: 0 0 auto;
  padding: 0;
  place-items: center;
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 13px;
  background: #303833;
  color: #fff;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.14),
    0 5px 16px rgba(28, 36, 31, 0.2);
  cursor: pointer;
  transition: transform 140ms ease, background 140ms ease, box-shadow 140ms ease, opacity 140ms ease;
}
.composer-action svg {
  width: 19px;
  height: 19px;
  overflow: visible;
}
.composer-action path {
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 1.8;
}
.composer-action rect { fill: currentColor; }
.composer-action:hover:not(:disabled) {
  transform: translateY(-1px);
  background: #202723;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.16),
    0 7px 20px rgba(28, 36, 31, 0.26);
}
.composer-action:active:not(:disabled) {
  transform: translateY(0) scale(0.96);
}
.composer-action:focus-visible {
  outline: 2px solid rgba(71, 94, 80, 0.5);
  outline-offset: 3px;
}
.composer-action:disabled {
  border-color: rgba(73, 81, 76, 0.08);
  background: rgba(74, 84, 78, 0.16);
  color: rgba(66, 75, 69, 0.42);
  box-shadow: none;
  cursor: default;
}
.composer-action.stop {
  background: #5b474b;
  color: #fff8f5;
}
.composer-action.stop:hover:not(:disabled) {
  background: #473538;
}
.wallpaper-active .composer-action {
  border-color: rgba(255, 255, 255, 0.32);
  backdrop-filter: blur(8px);
}
.composer-wrap > p {
  margin: 7px 0 0;
  color: #aaa;
  font-size: 10px;
  text-align: center;
}
.no-project {
  display: grid;
  height: 100%;
  place-content: center;
  justify-items: center;
  color: #555;
}
.approval-mode-select {
  width: 150px;
}
.approval-mode-select .el-select__wrapper {
  min-height: 28px;
  box-shadow: none;
  background: #f2f2ef;
}
.budget-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0 14px;
}
.budget-grid .el-input-number {
  width: 100%;
}
.settings-section-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 18px 0 8px;
}
.settings-section-title > span {
  color: #606266;
  font-size: 13px;
  font-weight: 600;
}
.oracle-help {
  display: block;
  margin-bottom: 10px;
}
.oracle-connections {
  display: grid;
  gap: 12px;
}
.oracle-connection {
  padding: 12px;
  border: 1px solid #e5e7eb;
  border-radius: 10px;
  background: #fafafa;
}
.oracle-connection > header,
.oracle-connection > header > span {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.oracle-connection > header {
  margin-bottom: 10px;
}
.oracle-connection > header > div {
  min-width: 0;
}
.oracle-connection > header > div strong,
.oracle-connection > header > div small {
  display: block;
}
.oracle-connection > header > div small {
  margin-top: 3px;
  color: #888;
  font-size: 10px;
  line-height: 1.45;
}
.settings-list {
  max-height: 240px;
  overflow: auto;
  border: 1px solid #e5e5e5;
  border-radius: 8px;
}
.settings-list > div {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px;
  border-top: 1px solid #eee;
}
.settings-list > div:first-child {
  border-top: 0;
}
.settings-list > div > span:first-child {
  min-width: 0;
}
.settings-list strong,
.settings-list small,
.settings-list em {
  display: block;
}
.settings-list strong {
  font-size: 12px;
}
.settings-list small {
  margin-top: 3px;
  overflow: hidden;
  color: #888;
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.settings-list em {
  margin-top: 4px;
  color: #aaa;
  font-size: 9px;
  font-style: normal;
}
.skill-actions {
  display: flex;
  align-items: center;
  flex: 0 0 auto;
  gap: 5px;
}
.diagnostic-cards {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 14px;
}
.diagnostic-cards article {
  padding: 12px;
  border: 1px solid #e5e5e5;
  border-radius: 8px;
}
.diagnostic-cards span,
.diagnostic-cards strong {
  display: block;
}
.diagnostic-cards span {
  color: #888;
  font-size: 10px;
}
.diagnostic-cards strong {
  margin-top: 5px;
  overflow: hidden;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.diff-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.diff-grid h3 {
  font-size: 12px;
}
.diff-grid pre {
  height: 60vh;
  margin: 0;
  padding: 12px;
  overflow: auto;
  background: #191919;
  color: #eee;
  font:
    11px/1.55 ui-monospace,
    monospace;
  white-space: pre-wrap;
  word-break: break-word;
}
.settings-dialog .el-dialog__body {
  height: min(72vh, 720px);
  padding: 0;
  overflow: hidden;
}
.settings-dialog .el-dialog__header {
  cursor: grab;
  user-select: none;
}
.settings-dialog.is-dragging .el-dialog__header {
  cursor: grabbing;
}
.settings-dialog .el-dialog__body > .el-form {
  height: 100%;
  min-height: 0;
}
.settings-dialog .el-dialog__footer {
  padding-top: 14px;
  border-top: 1px solid #ececea;
}
.settings-layout {
  display: grid;
  height: 100%;
  min-height: 0;
  grid-template-columns: 190px minmax(0, 1fr);
}
.settings-nav {
  display: flex;
  min-height: 0;
  flex-direction: column;
  gap: 5px;
  padding: 16px 12px;
  border-right: 1px solid #e7e7e4;
  background: #f7f7f5;
}
.settings-nav button {
  width: 100%;
  padding: 11px 12px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: #666;
  cursor: pointer;
  text-align: left;
}
.settings-nav button:hover { background: #eceeeb; }
.settings-nav button:focus-visible {
  outline: 2px solid #64806d;
  outline-offset: 2px;
}
.settings-nav button.active {
  background: #e2e8e3;
  color: #314b3b;
  box-shadow: inset 3px 0 #64806d;
}
.settings-nav strong,
.settings-nav small { display: block; }
.settings-nav strong { font-size: 12px; }
.settings-nav small { margin-top: 3px; color: #979b97; font-size: 9px; font-weight: 400; line-height: 1.35; }
.settings-pages {
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: #fff;
}
.settings-page {
  height: 100%;
  min-height: 0;
  padding: 20px 24px 30px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-color: #8e9991 #eef0ed;
  scrollbar-gutter: stable;
  scrollbar-width: thin;
}
.settings-page::-webkit-scrollbar { width: 10px; }
.settings-page::-webkit-scrollbar-track {
  border-radius: 999px;
  background: #eef0ed;
}
.settings-page::-webkit-scrollbar-thumb {
  min-height: 44px;
  border: 2px solid #eef0ed;
  border-radius: 999px;
  background: #8e9991;
}
.settings-page::-webkit-scrollbar-thumb:hover { background: #68766d; }
.settings-page-header {
  margin: 0 0 18px;
  padding-bottom: 14px;
  border-bottom: 1px solid #ececea;
}
.settings-page-header h3 { margin: 0; color: #2f3732; font-size: 16px; }
.settings-page-header p { margin: 5px 0 0; color: #929690; font-size: 10px; }
.settings-page > .el-divider:first-of-type { margin-top: 8px; }
@media (max-width: 700px) {
  .settings-dialog .el-dialog__body { height: min(76vh, 720px); }
  .settings-layout { grid-template-columns: 1fr; grid-template-rows: auto minmax(0, 1fr); }
  .settings-nav { flex-direction: row; padding: 8px; overflow-x: auto; border-right: 0; border-bottom: 1px solid #e7e7e4; }
  .settings-nav button { min-width: 116px; padding: 8px 10px; }
  .settings-nav button.active { box-shadow: inset 0 -3px #64806d; }
  .settings-nav small { display: none; }
  .settings-page { padding: 16px; }
}
.setting-help {
  margin-left: 10px;
  color: #888;
  font-size: 11px;
  line-height: 1.5;
}
.git-toolbar {
  display: flex;
  align-items: center;
  gap: 18px;
  margin-bottom: 12px;
  color: #777;
  font-size: 12px;
}
.git-toolbar > div {
  display: flex;
  margin-left: auto;
  gap: 6px;
}
.checkpoint-list {
  display: grid;
  max-height: 180px;
  gap: 6px;
  overflow: auto;
}
.checkpoint-list article {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px;
  border: 1px solid #e5e5e1;
  border-radius: 7px;
}
.checkpoint-list strong,
.checkpoint-list small {
  display: block;
}
.checkpoint-list strong {
  font-size: 12px;
}
.checkpoint-list small {
  margin-top: 4px;
  color: #999;
  font:
    9px ui-monospace,
    monospace;
}
.git-diff {
  min-height: 100px;
  max-height: 280px;
  margin: 0;
  padding: 12px;
  overflow: auto;
  border-radius: 7px;
  background: #191919;
  color: #e8e8e8;
  font:
    11px/1.55 ui-monospace,
    monospace;
  white-space: pre-wrap;
  word-break: break-word;
}
.document-workbench {
  display: grid;
  min-height: 520px;
  grid-template-columns: 240px minmax(0, 1fr);
  gap: 16px;
}
.document-list {
  max-height: 65vh;
  overflow: auto;
  border-right: 1px solid #e6e6e3;
  padding-right: 10px;
}
.document-list button {
  display: block;
  width: 100%;
  margin-bottom: 5px;
  padding: 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  cursor: pointer;
  text-align: left;
}
.document-list button:hover,
.document-list button.active {
  background: #f0f0ed;
}
.document-list strong,
.document-list span,
.document-list small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.document-list strong {
  font-size: 12px;
}
.document-list span {
  margin-top: 4px;
  color: #777;
  font:
    10px ui-monospace,
    monospace;
}
.document-list small {
  margin-top: 5px;
  color: #999;
  font-size: 10px;
}
.document-detail {
  min-width: 0;
}
.document-detail > header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.document-detail h3 {
  margin: 0;
  font-size: 18px;
}
.document-detail header p {
  margin: 5px 0 0;
  color: #888;
  font:
    10px ui-monospace,
    monospace;
}
.document-brief {
  margin: 13px 0;
  padding: 10px;
  border-radius: 7px;
  background: #f7f7f4;
  color: #666;
  font-size: 11px;
  line-height: 1.65;
}
.document-progress {
  margin: 12px 0;
}
.document-progress > span {
  display: block;
  margin-bottom: 5px;
  color: #888;
  font-size: 10px;
}
.document-status-tags {
  display: flex;
  flex-shrink: 0;
  gap: 5px;
}
.report-spec-review {
  display: grid;
  gap: 4px;
  margin: 10px 0 12px;
  padding: 10px 12px;
  border: 1px solid #cdddcf;
  border-radius: 8px;
  background: #f3f8f3;
}
.report-spec-review strong {
  color: #376344;
  font-size: 12px;
}
.report-spec-review span,
.report-spec-review small {
  color: #65746a;
  font-size: 10px;
  line-height: 1.5;
}
.document-sections {
  display: grid;
  max-height: 190px;
  gap: 4px;
  overflow: auto;
}
.document-sections button {
  display: grid;
  grid-template-columns: 24px minmax(0, 1fr) auto;
  align-items: center;
  gap: 7px;
  padding: 7px 9px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  cursor: pointer;
  text-align: left;
}
.document-sections button:hover,
.document-sections button.active {
  border-color: #deded9;
  background: #fafaf7;
}
.document-sections button > span {
  display: grid;
  width: 20px;
  height: 20px;
  place-items: center;
  border-radius: 50%;
  background: #ecece8;
  color: #777;
  font-size: 9px;
}
.document-sections strong {
  overflow: hidden;
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.document-sections small {
  color: #999;
  font-size: 9px;
}
.document-preview {
  min-height: 130px;
  max-height: 260px;
  margin-top: 12px;
  padding: 11px;
  overflow: auto;
  border: 1px solid #e5e5e1;
  border-radius: 8px;
}
.document-preview > div {
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid #eee;
}
.document-preview > div > strong {
  font-size: 12px;
}
.document-preview .markdown-body {
  font-size: 12px;
}
.document-actions {
  display: flex;
  justify-content: flex-end;
  gap: 7px;
  margin-top: 13px;
}
@keyframes pulse {
  50% {
    opacity: 0.35;
  }
}
.dialog-hint {
  margin: 0 0 14px;
  color: #777;
  font-size: 11px;
  line-height: 1.65;
}
.dialog-hint code {
  padding: 2px 5px;
  border-radius: 4px;
  background: #f0f0ed;
  color: #444;
}
.template-list {
  display: grid;
  max-height: 280px;
  gap: 8px;
  overflow: auto;
}
.template-list article {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 11px 12px;
  border: 1px solid #e5e5e1;
  border-radius: 8px;
}
.template-list article > div {
  min-width: 0;
}
.template-list strong {
  margin-right: 7px;
  font-size: 12px;
}
.template-list p {
  margin: 6px 0 3px;
  color: #666;
  font-size: 11px;
}
.template-list small {
  color: #999;
  font:
    9px ui-monospace,
    monospace;
}
.template-list article > span {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 4px;
}
.template-form-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.template-form-row .el-form-item {
  min-width: 0;
}
@media (max-width: 1200px) {
  .codex-shell.workbench-open {
    grid-template-columns: 270px minmax(0, 1fr);
  }
}
@media (max-width: 900px) {
  .codex-shell {
    grid-template-columns: 220px minmax(0, 1fr);
  }
  .codex-shell.workbench-open {
    grid-template-columns: 220px minmax(0, 1fr);
  }
  .message-scroller > * {
    width: calc(100% - 30px);
  }
  .document-workbench {
    grid-template-columns: 1fr;
  }
  .document-list {
    display: flex;
    max-height: 130px;
    border-right: 0;
    border-bottom: 1px solid #e6e6e3;
  }
  .document-list button {
    min-width: 190px;
  }
  .template-form-row {
    grid-template-columns: 1fr;
  }
}
</style>
