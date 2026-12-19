<template>
  <section class="changes-view" aria-label="实发请求变化与缓存">
    <TrajectoryList
      v-if="branchEntries.length"
      :entries="branchEntries"
      :nodes="sessionDetail!.nodes"
      :selected-id="selectedId"
      @select="selectedId = $event"
    />
    <!-- ========== 顶部：对比导航栏 ========== -->
    <header class="compare-bar">
      <div class="compare-flow">
        <label class="selector-field">
          <span class="field-label">对照基准</span>
          <el-select
            v-model="baselineId"
            placeholder="选择对照请求"
            clearable
            :disabled="!selectedOption || !baselineOptions.length"
            :loading="loading"
            class="select-control"
          >
            <el-option
              v-for="attempt in baselineOptions"
              :key="attempt.attemptId"
              :value="attempt.attemptId"
              :label="attemptLabel(attempt)"
            >
              <div class="attempt-option">
                <span class="opt-order">#{{ orderOf(attempt) }}</span>
                <span class="opt-time">{{
                  formatTime(attempt.startedAt)
                }}</span>
                <span class="opt-model">{{ attempt.model }}</span>
                <span class="opt-count">{{ attempt.messageCount }} 条</span>
                <el-tag size="small" :type="statusTagType(attempt.status)">
                  {{ statusLabel(attempt.status) }}
                </el-tag>
              </div>
            </el-option>
          </el-select>
        </label>

        <el-icon class="flow-arrow"><Right /></el-icon>

        <label class="selector-field">
          <span class="field-label">本次请求</span>
          <el-select
            :model-value="selectedOption?.attemptId"
            @update:model-value="selectedId = $event"
            :placeholder="archived ? '仅存轨迹摘要' : '选择已记录请求'"
            :disabled="!attempts.length"
            :loading="loading"
            class="select-control"
          >
            <el-option
              v-for="attempt in attempts"
              :key="attempt.attemptId"
              :value="attempt.attemptId"
              :label="attemptLabel(attempt)"
            >
              <div class="attempt-option">
                <span class="opt-order">#{{ orderOf(attempt) }}</span>
                <span class="opt-time">{{
                  formatTime(attempt.startedAt)
                }}</span>
                <span class="opt-model">{{ attempt.model }}</span>
                <span class="opt-count">{{ attempt.messageCount }} 条</span>
                <el-tag size="small" :type="statusTagType(attempt.status)">
                  {{ statusLabel(attempt.status) }}
                </el-tag>
                <span v-if="attempt.attemptIndex > 1" class="opt-retry"
                  >尝试 {{ attempt.attemptIndex }}</span
                >
              </div>
            </el-option>
          </el-select>
        </label>

        <el-button
          v-if="previousRetry"
          size="small"
          :icon="RefreshLeft"
          @click="baselineId = previousRetry?.attemptId ?? ''"
          >对比前次重试</el-button
        >
      </div>

      <div class="compare-meta">
        <el-tag v-if="isAutoLinked" size="small" type="info" effect="plain"
          >已关联当前消息</el-tag
        >
        <el-tag v-if="crossBranch" size="small" type="warning"
          >跨分支比较</el-tag
        >
        <el-popover
          placement="bottom-end"
          :width="360"
          trigger="click"
          popper-class="context-snapshot-settings-popover"
        >
          <template #reference>
            <el-button text :icon="Setting">记录管理</el-button>
          </template>
          <div class="settings-panel">
            <strong v-if="history" class="records-usage">
              详细快照 {{ attempts.length }} 条 ·
              {{ formatBytes(history.detailBytes, 1) }}
            </strong>
            <p class="settings-meta">
              最多保留最近 {{ SNAPSHOT_LIMITS.attempts }} 条快照，单条上限
              {{ formatBytes(SNAPSHOT_LIMITS.attemptBytes) }}，合计上限
              {{
                formatBytes(SNAPSHOT_LIMITS.sessionBytes)
              }}。超出时清理最早的快照，保留轨迹摘要。
            </p>
            <p class="settings-meta">
              详细快照含请求正文预览，保存在本机。导出单会话备份 JSON
              时只带轨迹摘要。
            </p>
            <el-button
              size="small"
              type="danger"
              plain
              :disabled="
                !sessionDetail ||
                loading ||
                clearing ||
                (!hasRecords && !localError)
              "
              :loading="clearing"
              @click="clearRecords"
              >清空请求记录</el-button
            >
          </div>
        </el-popover>
        <el-button
          circle
          :icon="Refresh"
          :loading="loading"
          title="刷新"
          @click="refresh"
        />
      </div>
    </header>

    <el-alert
      v-if="displayError"
      :title="displayError"
      type="warning"
      :closable="false"
      show-icon
    />

    <!-- ========== 无可比对记录时的引导 ========== -->
    <p v-if="loading && !history" role="status" class="muted">
      正在读取请求记录…
    </p>
    <p
      v-else-if="selectedOption && !selected && !selectedError"
      role="status"
      class="muted"
    >
      正在读取请求详情…
    </p>
    <InfoCard v-else-if="archived && !selectedOption">
      <template #header>请求摘要 · {{ archived.model }}</template>
      <p>{{ archived.summary }}</p>
      <p class="muted">
        {{ formatTime(archived.startedAt) }} ·
        {{ statusLabel(archived.status) }}。此请求仅保留轨迹摘要。
      </p>
    </InfoCard>
    <InfoCard v-else-if="!selectedOption && !localError" class="empty-card">
      <div class="empty-state">
        <el-icon class="empty-icon"><DataAnalysis /></el-icon>
        <template v-if="hasRecords">
          <p class="empty-title">当前消息没有关联的请求</p>
          <p class="empty-desc">
            {{
              attempts.length
                ? "从「本次请求」中选择一条记录，查看详情。"
                : "当前分支暂无可查看的轨迹，试试切换到其他分支。"
            }}
          </p>
        </template>
        <template v-else>
          <p class="empty-title">发送消息后，这里会自动记录请求。</p>
          <p class="empty-desc">可查看缓存读写量，或对比两次请求的正文变化。</p>
        </template>
      </div>
    </InfoCard>

    <template v-else-if="selected">
      <ToolDeliverySummary
        v-if="selected.toolDelivery || selected.presetConditionSkips?.length"
        :delivery="selected.toolDelivery"
        :preset-condition-skips="selected.presetConditionSkips"
        :preset-tool-warnings="selected.presetToolWarnings"
      />
      <!-- ========== 概览区：诊断 + 缓存账单 ========== -->
      <div class="overview-grid">
        <InfoCard class="diagnosis-card">
          <template #header>
            <div class="card-head">
              <span class="card-title">本地请求对比</span>
              <el-tag
                v-if="selected"
                size="small"
                :type="statusTagType(selected.status)"
                >{{ statusLabel(selected.status) }}</el-tag
              >
            </div>
          </template>

          <div v-if="upstreamVcp.length" class="diagnosis-section" role="note">
            <p class="section-label">VCP 服务端展开</p>
            <p class="muted">
              以下位置含 VCP
              占位符，服务端展开结果未回传；当前对比覆盖客户端请求，缓存读取量以上游用量为准。
            </p>
            <ul class="cause-list">
              <li v-for="item in upstreamVcp" :key="item.index">
                {{
                  item.index < 0 ? "顶层指令" : `第 ${item.index + 1} 条消息`
                }}
                · {{ item.placeholders.join("、") }}
              </li>
            </ul>
          </div>
          <template v-if="diagnosis">
            <div class="diagnosis-head" :class="`tone-${diagnosis.tone}`">
              <el-icon class="diagnosis-icon">
                <component :is="diagnosis.icon" />
              </el-icon>
              <div class="diagnosis-text">
                <p class="diagnosis-title">{{ diagnosis.title }}</p>
                <p class="diagnosis-desc">{{ diagnosis.desc }}</p>
              </div>
            </div>

            <div
              v-if="comparison?.partDiff.prefixQuality !== 'unavailable'"
              class="prefix-chip"
            >
              <el-icon><Connection /></el-icon>
              <span>
                变化块内
                {{
                  comparison?.partDiff.prefixQuality === "lowerBound"
                    ? "已确认至少"
                    : ""
                }}
                {{
                  (comparison?.partDiff.commonCharacters ?? 0).toLocaleString()
                }}
                个公共前缀字符
              </span>
            </div>

            <div
              v-if="comparison?.configurationChanges.length"
              class="diagnosis-section"
            >
              <p class="section-label">配置变化</p>
              <div class="tag-row">
                <el-tag
                  v-for="change in comparison.configurationChanges"
                  :key="change"
                  size="small"
                  type="warning"
                  effect="plain"
                  >{{ change }}</el-tag
                >
              </div>
            </div>

            <div v-if="comparison?.causes.length" class="diagnosis-section">
              <p class="section-label">
                {{ comparison.macroChange ? "其他变化" : "变化来源" }}
              </p>
              <ul class="cause-list">
                <li v-for="cause in comparison.causes" :key="cause">
                  {{ cause }}
                </li>
              </ul>
            </div>
            <p v-else-if="comparison && !comparison.macroChange" class="muted">
              {{
                comparison.kind === "equal"
                  ? "所记录的输入完全一致。"
                  : "来源信息不足，变化原因待确认。"
              }}
            </p>

            <div v-if="comparison?.sources.length" class="diagnosis-section">
              <p class="section-label">关联来源</p>
              <div class="tag-row">
                <el-tag
                  v-for="source in comparison.sources"
                  :key="source.sourceKey"
                  size="small"
                  effect="plain"
                >
                  {{ sourceLabel(source.sourceType)
                  }}{{ source.sourceName ? ` · ${source.sourceName}` : "" }}
                </el-tag>
              </div>
            </div>

            <div
              v-if="selected.transformations?.length"
              class="diagnosis-section"
            >
              <p class="section-label">本次组装的处理步骤</p>
              <ul class="cause-list">
                <li
                  v-for="(step, index) in selected.transformations"
                  :key="index"
                >
                  {{ step.name
                  }}<span v-if="step.removedSourceIds.length" class="muted">
                    · 移除 {{ step.removedSourceIds.length }} 条历史来源</span
                  >
                </li>
              </ul>
            </div>

            <p v-if="comparison?.summaryOnly" class="muted">
              详细内容因容量预算已精简，仅保留整体摘要用于比较。
            </p>
            <p
              v-if="
                !selected.route.cacheScopeFingerprint ||
                !baseline?.route.cacheScopeFingerprint
              "
              class="muted"
            >
              本地快照记录了请求使用的渠道，实际缓存范围由上游决定。
            </p>
          </template>
          <p v-else-if="baselineOption" class="muted" role="status">
            {{
              baselineError
                ? "请选择其他对照请求，或刷新后重试。"
                : "正在读取对照请求…"
            }}
          </p>
          <p v-else-if="!baselineOptions.length" class="muted">
            目前只有一条详细快照。再发送一次消息，就能对比两次请求的变化。
          </p>
          <p v-else class="muted">
            {{
              archived?.baselineId &&
              !attempts.some((a) => a.attemptId === archived?.baselineId)
                ? `${archived.summary}。原对照请求仅剩摘要，可另选近期请求比较。`
                : "选择一条对照请求以查看变化诊断。"
            }}
          </p>
        </InfoCard>

        <InfoCard class="usage-card">
          <template #header>
            <div class="card-head">
              <span class="card-title">服务端缓存与用量</span>
              <el-tag size="small" :type="usageStatusType">
                {{ usageStatusLabel }}
              </el-tag>
            </div>
          </template>

          <div v-if="usageBreakdown" class="usage-bar">
            <div
              v-for="segment in usageBreakdown.segments"
              :key="segment.key"
              class="usage-bar-segment"
              :class="`seg-${segment.type}`"
              :style="{ width: `${segment.pct}%` }"
              :title="`${segment.label} ${segment.value.toLocaleString()} tokens（${segment.pct.toFixed(1)}%）`"
            />
          </div>
          <div v-if="usageBreakdown" class="usage-legend">
            <span
              v-for="segment in usageBreakdown.segments"
              :key="segment.key"
              class="legend-item"
            >
              <span class="legend-dot" :class="`dot-${segment.type}`" />
              {{ segment.label }} {{ segment.pct.toFixed(1) }}%
            </span>
          </div>

          <div class="usage-grid">
            <div class="usage-cell">
              <span class="usage-label">输入总量</span>
              <strong>{{
                usageNumber(
                  selected.providerUsage?.promptTokens,
                  hasReportedInput
                )
              }}</strong>
            </div>
            <div class="usage-cell">
              <span class="usage-label">缓存读取</span>
              <strong>{{
                usageNumber(
                  selected.providerUsage?.promptTokensDetails?.cachedTokens
                )
              }}</strong>
            </div>
            <div class="usage-cell">
              <span class="usage-label">读取占比</span>
              <strong>{{
                readRatio === undefined
                  ? "—"
                  : `${(readRatio * 100).toFixed(1)}%`
              }}</strong>
            </div>
            <div class="usage-cell">
              <span class="usage-label">缓存写入</span>
              <strong>{{
                usageNumber(
                  selected.providerUsage?.promptTokensDetails?.cacheWriteTokens
                )
              }}</strong>
            </div>
          </div>

          <p v-if="baselineReadRatio !== undefined" class="muted">
            对照请求的缓存读取占比：{{ (baselineReadRatio * 100).toFixed(1) }}%
          </p>
          <p v-if="hasCacheWriteBreakdown" class="muted">
            写入细分：5 分钟
            {{
              usageNumber(
                selected.providerUsage?.promptTokensDetails?.cacheWrite5mTokens
              )
            }}
            · 1 小时
            {{
              usageNumber(
                selected.providerUsage?.promptTokensDetails?.cacheWrite1hTokens
              )
            }}
          </p>
          <p v-if="selected.estimatedUsage" class="muted">
            本地补算：输入
            {{ selected.estimatedUsage.promptTokens.toLocaleString() }} / 输出
            {{ selected.estimatedUsage.completionTokens.toLocaleString() }}
            tokens
          </p>
          <p v-if="selected.processingScope === 'server'" class="muted">
            含服务端内部处理，分段用量单独归属。
          </p>
          <div
            v-if="removals"
            class="diagnosis-section removal-report"
            role="note"
          >
            <div class="removal-head">
              <strong>上游移除 {{ removals.total }} 条历史推理记录</strong>
              <span v-if="removals.previous != null"
                >对照 {{ removals.previous }} 条</span
              >
            </div>
            <div
              v-for="group in removalGroups"
              :key="group.status"
              class="removal-positions"
            >
              <span
                >{{ group.label }} <b>{{ group.count }}</b> 条</span
              >
              <template v-for="item in group.items" :key="item.index">
                <button
                  v-if="comparison && !comparison.summaryOnly"
                  type="button"
                  class="removal-link"
                  :title="removalLabel(item)"
                  :aria-label="`定位第 ${item.index + 1} 条消息，${removalLabel(item)}`"
                  @click="locateRemoval(item.index)"
                >
                  #{{ item.index + 1 }}
                </button>
                <span v-else :title="removalLabel(item)"
                  >#{{ item.index + 1 }}</span
                >
              </template>
            </div>
            <p
              v-if="
                baseline && removals.total && removals.previous === undefined
              "
              class="muted"
            >
              对照请求缺少上游移除报告。
            </p>
            <p
              v-if="
                removals.matches.length &&
                removals.matches.length < removals.total
              "
              class="muted"
            >
              另有 {{ removals.total - removals.matches.length }} 条位置未知。
            </p>
            <ul v-if="removalNotes.length" class="cause-list">
              <li v-for="note in removalNotes" :key="note">{{ note }}</li>
            </ul>
            <p v-if="selected.reasoningRemovals?.prefix_mismatch" class="muted">
              本地对比两次发出的请求。上游逐条核对推理生成时的前文，同一条推理可能反复被移除。缓存读取量按
              Token 另计。
            </p>
          </div>
          <div
            v-if="organizationMismatch"
            class="diagnosis-section diagnosis-head tone-warning"
            role="note"
          >
            <el-icon class="diagnosis-icon"><WarningFilled /></el-icon>
            <div class="diagnosis-text">
              <p class="diagnosis-title">上游组织不匹配</p>
              <p class="diagnosis-desc">
                上游移除了
                {{ organizationMismatch }}
                条来自其他组织的历史推理记录。不同组织的缓存相互隔离。
              </p>
              <p class="diagnosis-desc">
                <template
                  v-if="baseline?.reasoningRemovals?.organization_mismatch"
                >
                  对照请求中有
                  {{ baseline.reasoningRemovals.organization_mismatch }}
                  条来自其他组织。
                </template>
                这些记录可能来自更早的请求。若渠道和密钥一直相同，可向中转服务核对同一会话是否固定使用同一上游组织。
              </p>
            </div>
          </div>
        </InfoCard>
      </div>

      <!-- ========== 核心区：消息序列前缀命中图谱 ========== -->
      <InfoCard v-if="comparison" class="prefix-card">
        <template #header>
          <div class="card-head">
            <span class="card-title">
              请求前缀对比
              <span v-if="prefixBlocks.length" class="prefix-count">{{
                prefixBlocks.length
              }}</span>
            </span>
            <div v-if="!comparison.summaryOnly" class="prefix-legend">
              <span class="legend-item"
                ><span class="legend-dot dot-success" />稳定前缀</span
              >
              <span class="legend-item"
                ><span class="legend-dot dot-warning" />变化断裂点</span
              >
              <span class="legend-item"
                ><span class="legend-dot dot-neutral" />受牵连</span
              >
              <span class="legend-item"
                ><span class="legend-dot dot-primary" />新增</span
              >
              <span class="legend-item"
                ><span class="legend-dot dot-removed" />已移除</span
              >
            </div>
            <div
              v-if="
                !comparison.summaryOnly &&
                (prefixOverflow || (firstChange && activeBlock !== firstChange))
              "
              class="prefix-actions"
            >
              <el-button
                v-if="firstChange"
                text
                size="small"
                :icon="Aim"
                @click="locateChange"
                >定位变化</el-button
              >
              <el-button
                v-if="prefixOverflow"
                text
                type="primary"
                size="small"
                :aria-expanded="prefixExpanded"
                :icon="prefixExpanded ? ArrowUp : ArrowDown"
                @click="prefixExpanded = !prefixExpanded"
                >{{ prefixExpanded ? "收起" : "展开全部" }}</el-button
              >
            </div>
          </div>
        </template>

        <p v-if="comparison.summaryOnly" class="muted" role="status">
          当前对比包含仅保留整体摘要的记录，消息序列明细已精简。
        </p>
        <div
          v-else
          ref="prefixViewport"
          class="prefix-viewport"
          :style="{
            maxHeight: prefixExpanded ? undefined : `${prefixLimit}px`,
          }"
        >
          <div ref="prefixTrack" class="prefix-track">
            <button
              v-for="block in prefixBlocks"
              :key="block.key"
              type="button"
              class="prefix-block"
              :class="[
                `role-${block.role}`,
                `status-${block.status}`,
                { 'is-active': activeBlock?.key === block.key },
              ]"
              :title="`${block.label} · ${block.role} · ${block.partCount} 块 · ${block.charLength.toLocaleString()} 字符${block.vcpPlaceholders?.length ? ' · VCP 服务端展开：' + block.vcpPlaceholders.join('、') : ''}`"
              :aria-label="`${block.label} · ${roleTag(block.role)} · ${prefixStatusLabel(block.status)}`"
              :aria-pressed="activeBlock?.key === block.key"
              @click="focusBlock(block)"
            >
              <span v-if="block.status === 'stable'" class="block-badge">
                <el-icon><Check /></el-icon>
              </span>
              <span
                v-else-if="block.status === 'breakpoint'"
                class="block-badge badge-warning"
              >
                <el-icon><WarningFilled /></el-icon>
              </span>
              <span
                v-else-if="block.status === 'removed'"
                class="block-badge badge-removed"
                >−</span
              >
              <span v-else-if="block.status === 'added'" class="block-badge"
                >+</span
              >
              <span class="block-label">{{ block.label }}</span>
              <span class="block-role">{{ roleTag(block.role) }}</span>
              <span v-if="block.vcpPlaceholders?.length" class="block-role"
                >VCP</span
              >
              <span class="block-chars">{{
                compactNumber(block.charLength)
              }}</span>
            </button>
          </div>
        </div>

        <div v-if="activeBlock" class="block-detail">
          <div class="detail-head">
            <span class="detail-title">
              {{
                activeBlock.index === -1
                  ? activeBlock.label
                  : `第 ${activeBlock.index + 1} 条消息`
              }}
              <el-tag size="small" effect="plain">{{
                roleTag(activeBlock.role)
              }}</el-tag>
            </span>
            <div class="detail-meta">
              <el-tag size="small" type="info" effect="plain"
                >{{ activeBlock.partCount }} 个内容块</el-tag
              >
              <el-tag size="small" type="info" effect="plain"
                >{{ activeBlock.charLength.toLocaleString() }} 字符</el-tag
              >
            </div>
          </div>

          <p v-if="activeRemoval" class="removal-detail">
            上游已移除此条推理 · {{ removalLabel(activeRemoval) }}
          </p>
          <div v-if="activeBlockSources.length" class="detail-sources">
            <span
              v-for="source in activeBlockSources"
              :key="source.sourceKey"
              class="source-chip"
            >
              {{ sourceLabel(source.sourceType)
              }}{{ source.sourceName ? ` · ${source.sourceName}` : "" }}
              <span v-if="source.executedMacros?.length" class="macro-hint"
                >· {{ source.executedMacros.length }} 个宏</span
              >
            </span>
          </div>
          <p v-else class="muted">该位置的来源待确认。</p>
        </div>
      </InfoCard>

      <!-- ========== 底部：差异对比 ========== -->
      <InfoCard v-if="comparison" class="diff-card">
        <template #header>
          <div class="card-head">
            <span class="card-title">
              差异对比
              <span class="muted diff-scope">{{ diffScopeLabel }}</span>
            </span>
            <el-radio-group
              v-if="hasTextPreview"
              v-model="diffMode"
              size="small"
            >
              <el-radio-button value="inline">内联</el-radio-button>
              <el-radio-button value="split">分栏</el-radio-button>
            </el-radio-group>
          </div>
        </template>

        <template v-if="hasTextPreview">
          <p v-if="previewNotice" class="muted" role="status">
            {{ previewNotice }}
          </p>
          <!-- 内联模式 -->
          <div
            v-if="diffMode === 'inline'"
            class="diff-inline"
            role="region"
            aria-label="请求文本差异"
          >
            <div
              v-for="(line, index) in visualDiffLines"
              :key="index"
              class="diff-line"
              :class="{
                'is-added': line.type === 'add',
                'is-removed': line.type === 'remove',
                'is-context': line.type === 'context',
              }"
            >
              <span class="line-no">{{ line.oldLineNo ?? "" }}</span>
              <span class="line-no">{{ line.newLineNo ?? "" }}</span>
              <span class="line-content">
                <template v-if="line.parts">
                  <span
                    v-for="(part, pIndex) in line.parts"
                    :key="pIndex"
                    :class="{
                      'word-added': part.added,
                      'word-removed': part.removed,
                    }"
                    >{{ part.value }}</span
                  >
                </template>
                <template v-else>{{ line.content }}</template>
              </span>
            </div>
          </div>

          <!-- 分栏模式 -->
          <div
            v-else
            class="diff-split"
            role="region"
            aria-label="请求文本差异"
          >
            <div class="diff-column">
              <h4>对照请求</h4>
              <pre>{{ activePartDiff?.left?.textPreview }}</pre>
            </div>
            <div class="diff-column">
              <h4>本次请求</h4>
              <pre>{{ activePartDiff?.right?.textPreview }}</pre>
            </div>
          </div>
        </template>

        <div
          v-else-if="isIdentical || activeBlockUnchanged"
          class="identical-hint"
        >
          <el-icon class="identical-icon"><Check /></el-icon>
          <span>{{
            isIdentical
              ? "两次请求的输入完全一致，没有可对比的文本差异。"
              : "当前消息与对照请求一致。"
          }}</span>
        </div>

        <div v-else-if="previewMissing" class="preview-guide">
          <el-icon class="guide-icon"><InfoFilled /></el-icon>
          <span class="guide-title">当前内容块没有可用的文本预览</span>
        </div>

        <p v-else class="muted">
          {{
            comparison?.summaryOnly
              ? "记录已精简为整体摘要，无可用文本块对比。"
              : "该变化位置没有可对比的内容块。"
          }}
        </p>
      </InfoCard>
    </template>

    <!-- ========== 调试明细 ========== -->
    <details
      v-if="selected"
      class="debug-details"
      @toggle="debugOpen = ($event.target as HTMLDetailsElement).open"
    >
      <summary>调试明细</summary>
      <pre v-if="debugOpen">{{
        JSON.stringify(
          { selected, baselineAttemptId: baseline?.attemptId },
          null,
          2
        )
      }}</pre>
    </details>
  </section>
</template>

<script setup lang="ts">
import {
  computed,
  ref,
  shallowRef,
  watch,
  nextTick,
  type ComputedRef,
} from "vue";
import { useResizeObserver } from "@vueuse/core";
import { snapshotLeaves } from "@/shared/chat/snapshotSourceChanges";
import type { SnapshotAttemptSummary } from "@/shared/chat/contextTrajectory";
import { SNAPSHOT_LIMITS } from "@/shared/chat/request-snapshot-limits";
import { ElMessageBox } from "element-plus";
import {
  Aim,
  ArrowDown,
  ArrowUp,
  Right,
  Refresh,
  RefreshLeft,
  Setting,
  Check,
  WarningFilled,
  InfoFilled,
  DataAnalysis,
  Connection,
} from "@element-plus/icons-vue";
import { diffLines, diffWordsWithSpace, type Change } from "diff";
import TrajectoryList from "./TrajectoryList.vue";
import InfoCard from "@/components/common/InfoCard.vue";
import { formatBytes } from "@/utils/fileUtils";
import { customMessage } from "@/utils/customMessage";
import type { ChatSessionDetail } from "../../../../shared/chat/session";
import type {
  ChatRequestAttemptSnapshot,
  SnapshotSource,
} from "../../../../shared/chat/types/requestSnapshot";
import ToolDeliverySummary from "./ToolDeliverySummary.vue";
import {
  requestSnapshots,
  snapshotStorageError,
  snapshotRevision,
} from "../../services/requestSnapshots";
import {
  ancestorNodeIds,
  defaultSnapshot,
  defaultSnapshotBaseline,
  snapshotVcpPlaceholders,
  compareRequestSnapshots,
  compareReasoningRemovals,
  type ReasoningRemovalMatch,
  compareSnapshotParts,
  usageReadRatio,
} from "../../services/requestSnapshotComparison";
import { createModuleErrorHandler } from "@/utils/errorHandler";

const errorHandler = createModuleErrorHandler("llm-chat/changes-and-cache");

const props = defineProps<{
  sessionDetail: ChatSessionDetail | null;
  nodeId: string | null;
  isActive: boolean;
}>();

const history =
  shallowRef<Awaited<ReturnType<typeof requestSnapshots.history>>>();
const attempts = computed(() => history.value?.attempts ?? []);
const entries = computed(() => history.value?.entries ?? []);
const hasRecords = computed(
  () => attempts.value.length > 0 || entries.value.length > 0
);
const selectedId = ref("");
const baselineId = ref("");
const loading = ref(false);
const clearing = ref(false);
const debugOpen = ref(false);
const localError = ref("");
const diffMode = ref<"inline" | "split">("inline");
const focusKey = ref<string | null>(null);
let refreshGeneration = 0;

const archived = computed(() =>
  entries.value.find((e) => e.attemptId === selectedId.value)
);
const branchEntries = computed(() => {
  const detail = props.sessionDetail;
  if (!detail) return [];
  let tip = detail.activeLeafId;
  let path = ancestorNodeIds(detail, tip);
  if (props.nodeId && !path.has(props.nodeId)) {
    tip = props.nodeId;
    path = ancestorNodeIds(detail, tip);
  }
  return entries.value
    .filter(
      (e) =>
        path.has(e.requestId) ||
        e.assistantNodeIds.some((id) => path.has(id)) ||
        (e.triggerNodeId && e.triggerNodeId === tip)
    )
    .sort(
      (a, b) => a.startedAt - b.startedAt || a.attemptIndex - b.attemptIndex
    );
});
function automaticBaseline() {
  if (!selectedOption.value) return "";
  if (archived.value)
    return attempts.value.some(
      (r) => r.attemptId === archived.value?.baselineId
    )
      ? archived.value.baselineId!
      : "";
  return (
    defaultSnapshotBaseline(
      attempts.value,
      selectedOption.value,
      props.sessionDetail
    )?.attemptId ?? ""
  );
}
const selectedOption = computed(() =>
  attempts.value.find((attempt) => attempt.attemptId === selectedId.value)
);
const baselineOption = computed(() =>
  selectedOption.value
    ? attempts.value.find((attempt) => attempt.attemptId === baselineId.value)
    : undefined
);
const baselineOptions = computed(() =>
  attempts.value.filter((attempt) => attempt.attemptId !== selectedId.value)
);
const previousRetry = computed(() =>
  selectedOption.value
    ? [...attempts.value]
        .reverse()
        .find(
          (attempt) =>
            attempt.requestId === selectedOption.value!.requestId &&
            attempt.attemptIndex < selectedOption.value!.attemptIndex
        )
    : undefined
);
// Each side follows its own selection. A list refresh replaces the summaries,
// so a usage supplement to the same attempt is also picked up on refresh.
function useAttemptDetail(
  option: ComputedRef<SnapshotAttemptSummary | undefined>
) {
  const detail = shallowRef<ChatRequestAttemptSnapshot>();
  const error = ref("");
  watch(option, async (item, _, onCleanup) => {
    detail.value = undefined;
    error.value = "";
    const id = props.sessionDetail?.id;
    if (!id || !item) return;
    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    try {
      const result = await requestSnapshots.detail(id, item.attemptId);
      if (stale) return;
      if (result) detail.value = result;
      else error.value = "该请求的详细快照已清理，请刷新记录。";
    } catch (cause) {
      if (stale) return;
      error.value = "读取请求详情失败，请刷新后重试。";
      errorHandler.handle(cause as Error, {
        userMessage: error.value,
        showToUser: false,
      });
    }
  });
  return { detail, error };
}
const { detail: selected, error: selectedError } =
  useAttemptDetail(selectedOption);
const { detail: baseline, error: baselineError } =
  useAttemptDetail(baselineOption);
const displayError = computed(
  () =>
    localError.value ||
    selectedError.value ||
    baselineError.value ||
    snapshotStorageError.value
);
const comparison = computed(() =>
  selected.value && baseline.value
    ? compareRequestSnapshots(baseline.value, selected.value)
    : undefined
);
const readRatio = computed(() => usageReadRatio(selected.value?.providerUsage));
const baselineReadRatio = computed(() =>
  usageReadRatio(baseline.value?.providerUsage)
);
const hasReportedInput = computed(() =>
  Object.keys(selected.value?.reportedUsageFields ?? {}).some((key) =>
    /^(input_tokens|prompt_tokens|promptTokenCount)$/.test(key)
  )
);
const crossBranch = computed(() => {
  if (
    !selected.value ||
    !baseline.value ||
    selected.value.requestId === baseline.value.requestId
  )
    return false;
  const ancestors = ancestorNodeIds(
    props.sessionDetail,
    selected.value.triggerNodeId ?? selected.value.assistantNodeIds[0] ?? null
  );
  return !baseline.value.assistantNodeIds.some((id) => ancestors.has(id));
});
const isAutoLinked = computed(() => {
  if (!selected.value || !props.nodeId) return false;
  return (
    selected.value.assistantNodeIds.includes(props.nodeId) ||
    selected.value.triggerNodeId === props.nodeId
  );
});

const hasCacheWriteBreakdown = computed(
  () =>
    selected.value?.providerUsage?.promptTokensDetails?.cacheWrite5mTokens !==
      undefined ||
    selected.value?.providerUsage?.promptTokensDetails?.cacheWrite1hTokens !==
      undefined
);

const usageStatusLabel = computed(() => {
  switch (selected.value?.providerUsageStatus) {
    case "reported":
      return "上游实报";
    case "partial":
      return "部分上报";
    default:
      return "上游未报";
  }
});

const usageStatusType = computed<"success" | "warning" | "info">(() => {
  switch (selected.value?.providerUsageStatus) {
    case "reported":
      return "success";
    case "partial":
      return "warning";
    default:
      return "info";
  }
});

interface UsageSegment {
  key: string;
  label: string;
  value: number;
  pct: number;
  type: "success" | "warning" | "info";
}

const usageBreakdown = computed<{ segments: UsageSegment[] } | null>(() => {
  const usage = selected.value?.providerUsage;
  const total = usage?.promptTokens ?? 0;
  if (!usage || total <= 0) return null;
  const cached = usage.promptTokensDetails?.cachedTokens;
  const write = usage.promptTokensDetails?.cacheWriteTokens;
  if (cached === undefined && write === undefined) return null;
  const cachedValue = cached ?? 0;
  const writeValue = write ?? 0;
  const remaining = Math.max(total - cachedValue - writeValue, 0);
  const segments: UsageSegment[] = [
    {
      key: "cached",
      label: "缓存读取",
      value: cachedValue,
      pct: (cachedValue / total) * 100,
      type: "success",
    },
    {
      key: "write",
      label: "缓存写入",
      value: writeValue,
      pct: (writeValue / total) * 100,
      type: "warning",
    },
    {
      key: "normal",
      label: "未缓存",
      value: remaining,
      pct: (remaining / total) * 100,
      type: "info",
    },
  ];
  return { segments: segments.filter((segment) => segment.value > 0) };
});

type DiagnosisTone = "success" | "warning" | "info" | "neutral";

const organizationMismatch = computed(
  () => selected.value?.reasoningRemovals?.organization_mismatch
);
const removals = computed(
  () =>
    selected.value && compareReasoningRemovals(selected.value, baseline.value)
);
const removalReasons = {
  prefix_mismatch: "本次前文与生成推理时不同",
  model_mismatch: "模型不匹配",
  organization_mismatch: "上游组织不匹配",
  end_user_mismatch: "最终用户标识不匹配",
  turn_boundary: "超出本轮推理保留范围",
  other: "其他原因",
};
const removalStatuses = {
  onlyCurrent: "仅本次移除",
  repeated: "两次都移除",
  unknown: "无法逐条对照",
};
const removalGroups = computed(() => {
  const report = removals.value;
  if (!report) return [];
  const statuses: ReasoningRemovalMatch["status"][] = [
    "onlyCurrent",
    "repeated",
    "unknown",
  ];
  return statuses.flatMap((status) => {
    const count = report[status];
    if (!count) return [];
    const items = report.matches.filter((item) => item.status === status);
    const hasBaseline = report.previous !== undefined;
    if (!hasBaseline && !items.length) return [];
    return [
      {
        status,
        count,
        items,
        label: hasBaseline ? removalStatuses[status] : "本次移除",
      },
    ];
  });
});
function removalLabel(item: ReasoningRemovalMatch) {
  const reason = removalReasons[item.reason];
  return item.status === "unknown"
    ? reason
    : `${reason} · ${removalStatuses[item.status]}`;
}
const removalNotes = computed(() => {
  const counts = selected.value?.reasoningRemovals;
  if (!counts) return [];
  return (
    Object.keys(removalReasons) as Array<keyof typeof removalReasons>
  ).flatMap((key) =>
    key !== "organization_mismatch" && counts[key]
      ? [`${counts[key]} 条：${removalReasons[key]}`]
      : []
  );
});

const upstreamVcp = computed(() =>
  selected.value ? snapshotVcpPlaceholders(selected.value) : []
);
const hasUpstreamVcp = computed(
  () =>
    upstreamVcp.value.length > 0 ||
    (baseline.value
      ? snapshotVcpPlaceholders(baseline.value).length > 0
      : false)
);

interface Diagnosis {
  tone: DiagnosisTone;
  title: string;
  desc: string;
  icon: typeof Check;
}

const diagnosis = computed<Diagnosis | null>(() => {
  const cmp = comparison.value;
  const sel = selected.value;
  if (!cmp || !sel) return null;

  if (cmp.summaryOnly) {
    const equal = cmp.kind === "equal";
    return {
      tone: equal ? "success" : "neutral",
      icon: equal ? Check : InfoFilled,
      title: equal ? "输入整体摘要一致" : "输入已变化（明细已精简）",
      desc: "部分记录因容量预算仅保留整体摘要，消息位置与文本明细已精简。",
    };
  }

  const change = cmp.macroChange;
  if (change) {
    const { vcp, clock, duplicate, onlyClock, otherTextChanged } = change;
    let desc =
      "在预设消息里检查这个宏的位置。需要实时更新的内容可以单独放在会话历史之后。";
    if (change.index === -1 && !cmp.systemChanged && !vcp)
      desc = "历史消息一致，本轮指令在输入末尾更新。";
    if (vcp && clock) {
      const macro = `{{${clock}}}`;
      const where = duplicate?.sourceName
        ? `「${duplicate.sourceName}」`
        : "后面的预设";
      const target = change.source.sourceName
        ? `「${change.source.sourceName}」`
        : "这条消息";
      const evidence = onlyClock
        ? "去掉时间后，这条消息的正文一致。"
        : otherTextChanged
          ? "除了时间，这条消息的其他内容也有变化。"
          : "快照能确认时间变化，其他内容是否相同还无法判断。";
      desc =
        evidence +
        (duplicate
          ? `${where}已提供相同时间，可从${target}中删除 ${macro}。`
          : `建议把 ${macro} 移到日记摘录之后的独立消息里。`);
    }
    return {
      tone: change.index === -1 && !cmp.systemChanged ? "info" : "warning",
      icon:
        change.index === -1 && !cmp.systemChanged ? InfoFilled : WarningFilled,
      title: change.summary,
      desc,
    };
  }

  if (
    cmp.movedInstructions.length &&
    !cmp.systemChanged &&
    cmp.firstDiffIndex === baseline.value?.messages.length
  ) {
    return {
      tone: "info",
      icon: InfoFilled,
      title: "部分本轮指令移到了消息列表",
      desc: `前 ${cmp.firstDiffIndex} 条消息一致。请结合下方的位置变化和服务端用量判断缓存复用情况。`,
    };
  }

  if (
    cmp.turnInstructionsChanged &&
    !cmp.boundaryEqual &&
    !cmp.systemChanged &&
    cmp.firstDiffIndex === baseline.value?.messages.length
  ) {
    return {
      tone: "info",
      icon: InfoFilled,
      title: "追加了消息，本轮指令也有变化",
      desc: `前 ${cmp.firstDiffIndex} 条消息一致，输入末尾的指令已更新。`,
    };
  }

  if (cmp.boundaryEqual && cmp.turnInstructionsChanged && !cmp.systemChanged) {
    return {
      tone: "info",
      icon: InfoFilled,
      title: "本轮指令变化，历史消息一致",
      desc: "模型在输入末尾接收本轮指令。实际缓存读取量以上游用量为准。",
    };
  }

  if (
    cmp.boundaryEqual &&
    !cmp.systemChanged &&
    cmp.configurationChanges.length
  ) {
    return {
      tone: "warning",
      icon: WarningFilled,
      title: "消息保持一致，请求配置已变化",
      desc: "顶层指令与消息正文保持一致，配置变化详见下方；实际缓存读取量以上游用量为准。",
    };
  }

  if (cmp.kind === "equal" && !cmp.systemChanged) {
    return {
      tone: hasUpstreamVcp.value ? "info" : "success",
      icon: hasUpstreamVcp.value ? InfoFilled : Check,
      title: hasUpstreamVcp.value
        ? "客户端输入一致，含 VCP 服务端占位符"
        : "输入完全一致",
      desc: "所记录的请求输入与配置一致；实际缓存读取量以上游用量为准。",
    };
  }

  if (cmp.kind === "append") {
    const stable = cmp.firstDiffIndex;
    const added = sel.messages.length - stable;
    return {
      tone: hasUpstreamVcp.value ? "info" : "success",
      icon: hasUpstreamVcp.value ? InfoFilled : Check,
      title: `客户端尾部追加对话（前 ${stable} 条消息一致）`,
      desc: `尾部新增 ${added} 条消息；${hasUpstreamVcp.value ? "VCP 展开后的前缀是否稳定尚未观测。" : "实际缓存读取量以上游用量为准。"}`,
    };
  }

  if (cmp.kind === "shorten") {
    return {
      tone: "info",
      icon: InfoFilled,
      title: `尾部消息被裁剪（前 ${cmp.firstDiffIndex} 条消息保持稳定）`,
      desc: "前半部分未受影响，末尾消息减少，常见于回退或上下文裁剪。",
    };
  }

  if (cmp.systemChanged) {
    return {
      tone: "warning",
      icon: WarningFilled,
      title: "顶层 System 指令发生变化",
      desc: "两次请求的顶层指令不同，可能影响后续消息的缓存复用。",
    };
  }

  const position = cmp.firstDiffIndex + 1;
  const role = sel.messages[cmp.firstDiffIndex]?.role;
  const roleText = role ? `（${roleTag(role)}）` : "";
  return {
    tone: "warning",
    icon: WarningFilled,
    title: `第 ${position} 条消息起有变化`,
    desc: `前 ${cmp.firstDiffIndex} 条完整消息一致，从第 ${position} 条${roleText}开始发生变化。`,
  };
});

interface PrefixBlock {
  vcpPlaceholders?: string[];
  key: string;
  index: number;
  role: string;
  label: string;
  charLength: number;
  partCount: number;
  status: "stable" | "breakpoint" | "affected" | "added" | "removed";
  sourceKeys: string[];
}

const prefixBlocks = computed<PrefixBlock[]>(() => {
  const cmp = comparison.value;
  const sel = selected.value;
  if (!cmp || !sel || cmp.summaryOnly) return [];
  const base = baseline.value;
  const blocks: PrefixBlock[] = [];

  const system = sel.topLevelSystem ?? base?.topLevelSystem;
  if (system) {
    const parts = system.parts;
    blocks.push({
      key: "system",
      vcpPlaceholders: upstreamVcp.value.find((item) => item.index === -1)
        ?.placeholders,
      index: -1,
      role: "system",
      label: system.afterInput ? "本轮指令" : "顶层指令",
      charLength: parts.reduce((sum, part) => sum + (part.charLength ?? 0), 0),
      partCount: parts.length,
      status:
        cmp.systemChanged || cmp.turnInstructionsChanged
          ? "breakpoint"
          : "stable",
      sourceKeys: system.sourceKeys,
    });
  }

  const count = Math.max(sel.messages.length, base?.messages.length ?? 0);
  for (let index = 0; index < count; index++) {
    const message = sel.messages[index] ?? base!.messages[index];
    let status: PrefixBlock["status"];
    if (!sel.messages[index]) status = "removed";
    else if (cmp.systemChanged) {
      status = index >= (base?.messages.length ?? 0) ? "added" : "affected";
    } else if (index < cmp.firstDiffIndex) status = "stable";
    else if (index === cmp.firstDiffIndex) status = "breakpoint";
    else if (index >= (base?.messages.length ?? 0)) status = "added";
    else status = "affected";

    blocks.push({
      key: `msg-${index}`,
      vcpPlaceholders: upstreamVcp.value.find((item) => item.index === index)
        ?.placeholders,
      index,
      role: message.role,
      label: `#${index + 1}`,
      charLength: message.parts.reduce(
        (sum, part) => sum + (part.charLength ?? 0),
        0
      ),
      partCount: message.parts.length,
      status,
      sourceKeys: message.sourceKeys,
    });
  }

  if (system?.afterInput) blocks.push(blocks.shift()!);
  return blocks;
});

const firstChange = computed(
  () =>
    prefixBlocks.value.find((block) => block.status === "breakpoint") ??
    prefixBlocks.value.find(
      (block) => block.status === "added" || block.status === "removed"
    )
);
const activeBlock = computed(() => {
  const blocks = prefixBlocks.value;
  if (!blocks.length) return null;
  if (focusKey.value) {
    const found = blocks.find((block) => block.key === focusKey.value);
    if (found) return found;
  }
  return firstChange.value ?? blocks[blocks.length - 1];
});

const activeRemoval = computed(() =>
  removals.value?.matches.find(
    (item) => item.index === activeBlock.value?.index
  )
);
async function locateRemoval(index: number) {
  focusKey.value = `msg-${index}`;
  await nextTick();
  const target = prefixViewport.value?.querySelector<HTMLElement>(
    ".prefix-block.is-active"
  );
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: "center" });
}

// Four rows, including the gaps and room for the selected outline.
const prefixRowHeight = 40;
const prefixLimit = prefixRowHeight * 4;
const prefixViewport = ref<HTMLElement>();
const prefixTrack = ref<HTMLElement>();
const prefixExpanded = ref(false);
const prefixOverflow = ref(false);

function revealActiveBlock() {
  const viewport = prefixViewport.value;
  const active = viewport?.querySelector<HTMLElement>(
    ".prefix-block.is-active"
  );
  if (!viewport || !active || prefixExpanded.value) return;
  const top = active.offsetTop;
  if (
    top < viewport.scrollTop + 3 ||
    top + active.offsetHeight > viewport.scrollTop + viewport.clientHeight - 3
  )
    viewport.scrollTop =
      (Math.floor(top / prefixRowHeight) - 1) * prefixRowHeight;
}
function syncPrefixTrack() {
  const height = prefixTrack.value?.clientHeight ?? 0;
  prefixOverflow.value = height > prefixLimit;
  revealActiveBlock();
}
useResizeObserver(prefixTrack, syncPrefixTrack);
watch([prefixTrack, activeBlock, prefixExpanded], syncPrefixTrack, {
  flush: "post",
});

async function locateChange() {
  if (!firstChange.value) return;
  focusBlock(firstChange.value);
  await nextTick();
  if (!prefixExpanded.value) return revealActiveBlock();
  prefixViewport.value
    ?.querySelector<HTMLElement>(".prefix-block.is-active")
    ?.scrollIntoView({ block: "nearest" });
}

const activeBlockSources = computed<SnapshotSource[]>(() => {
  const block = activeBlock.value;
  const snapshot =
    block?.index === -1
      ? selected.value?.topLevelSystem
        ? selected.value
        : baseline.value
      : block && selected.value?.messages[block.index]
        ? selected.value
        : baseline.value;
  if (!block || !snapshot) return [];
  return snapshotLeaves(snapshot)(block.sourceKeys);
});

interface VisualDiffLine {
  type: "add" | "remove" | "context";
  content: string;
  oldLineNo?: number;
  newLineNo?: number;
  parts?: Change[];
}

function buildDiffLines(left: string, right: string): VisualDiffLine[] {
  const rawOps = diffLines(left, right)
    .map((part) => {
      const lines = part.value.split("\n");
      if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
      return {
        type: (part.added ? "add" : part.removed ? "remove" : "common") as
          "add" | "remove" | "common",
        lines,
      };
    })
    .filter((op) => op.lines.length > 0);

  const result: VisualDiffLine[] = [];
  let oldLineNo = 1;
  let newLineNo = 1;
  let cursor = 0;

  while (cursor < rawOps.length) {
    const op = rawOps[cursor];
    if (op.type === "common") {
      op.lines.forEach((line) => {
        result.push({
          type: "context",
          content: line,
          oldLineNo: oldLineNo++,
          newLineNo: newLineNo++,
        });
      });
      cursor++;
      continue;
    }

    const next = rawOps[cursor + 1];
    if (op.type === "remove" && next && next.type === "add") {
      const max = Math.max(op.lines.length, next.lines.length);
      for (let i = 0; i < max; i++) {
        const removed = op.lines[i];
        const added = next.lines[i];
        if (removed !== undefined && added !== undefined) {
          if (removed === added) {
            result.push({
              type: "context",
              content: removed,
              oldLineNo: oldLineNo++,
              newLineNo: newLineNo++,
            });
          } else {
            const wordDiff = diffWordsWithSpace(removed, added);
            result.push({
              type: "remove",
              content: removed,
              oldLineNo: oldLineNo++,
              parts: wordDiff.filter((part) => !part.added),
            });
            result.push({
              type: "add",
              content: added,
              newLineNo: newLineNo++,
              parts: wordDiff.filter((part) => !part.removed),
            });
          }
        } else if (removed !== undefined) {
          result.push({
            type: "remove",
            content: removed,
            oldLineNo: oldLineNo++,
          });
        } else if (added !== undefined) {
          result.push({ type: "add", content: added, newLineNo: newLineNo++ });
        }
      }
      cursor += 2;
      continue;
    }

    op.lines.forEach((line) => {
      if (op.type === "remove") {
        result.push({ type: "remove", content: line, oldLineNo: oldLineNo++ });
      } else {
        result.push({ type: "add", content: line, newLineNo: newLineNo++ });
      }
    });
    cursor++;
  }

  return result;
}

const activeMessages = computed(() => {
  const block = activeBlock.value;
  if (!block) return undefined;
  return block.index === -1
    ? {
        left: baseline.value?.topLevelSystem,
        right: selected.value?.topLevelSystem,
      }
    : {
        left: baseline.value?.messages[block.index],
        right: selected.value?.messages[block.index],
      };
});

const activePartDiff = computed(() => {
  const pair = activeMessages.value;
  if (!pair || comparison.value?.summaryOnly) return undefined;
  return compareSnapshotParts(pair.left?.parts ?? [], pair.right?.parts ?? []);
});

const diffScopeLabel = computed(() => {
  const block = activeBlock.value;
  const part = activePartDiff.value;
  if (comparison.value?.summaryOnly) return "· 明细已精简";
  if (!block) return "· 无可用内容块";
  const scope =
    block.index === -1
      ? block.label
      : `第 ${block.index + 1} 条消息（${roleTag(block.role)}）`;
  return `· ${scope}${part && (part.left || part.right) ? ` 第 ${part.firstPart + 1} 个内容块` : ""}`;
});

const isIdentical = computed(
  () =>
    comparison.value?.kind === "equal" &&
    !comparison.value.summaryOnly &&
    !comparison.value.systemChanged
);
const activeBlockUnchanged = computed(() => {
  const pair = activeMessages.value;
  return (
    !!pair?.left && !!pair.right && pair.left.wireHash === pair.right.wireHash
  );
});

const previewMissing = computed(() => {
  const part = activePartDiff.value;
  return (
    !!part &&
    [part.left, part.right].some(
      (side) => side !== undefined && side.textPreview === undefined
    )
  );
});

const hasTextPreview = computed(() => {
  const part = activePartDiff.value;
  return (
    !previewMissing.value &&
    !!part &&
    (part.left?.textPreview !== undefined ||
      part.right?.textPreview !== undefined)
  );
});

const previewNotice = computed(() => {
  const part = activePartDiff.value;
  if (!part || !hasTextPreview.value) return "";
  const states = [part.left?.textState, part.right?.textState];
  const notes: string[] = [];
  if (states.includes("truncated"))
    notes.push("预览已截断，差异仅覆盖留存文本");
  if (states.includes("redacted"))
    notes.push("预览中有内容被隐藏，差异以可见文本为准");
  if ((part.left?.textPreview ?? "") === (part.right?.textPreview ?? ""))
    notes.push("内容块已变化，当前留存预览一致");
  return notes.join("；");
});

const visualDiffLines = computed<VisualDiffLine[]>(() => {
  const part = activePartDiff.value;
  if (!part || !hasTextPreview.value) return [];
  return buildDiffLines(
    part.left?.textPreview ?? "",
    part.right?.textPreview ?? ""
  );
});

watch(
  () => comparison.value,
  (cmp) => {
    focusKey.value = cmp?.summaryOnly
      ? null
      : cmp?.systemChanged ||
          (cmp?.turnInstructionsChanged && cmp.boundaryEqual)
        ? "system"
        : cmp && !cmp.boundaryEqual
          ? `msg-${cmp.firstDiffIndex}`
          : null;
  },
  { immediate: true }
);

const prefixStatusLabel = (status: PrefixBlock["status"]) =>
  ({
    stable: "稳定前缀",
    breakpoint: "变化断裂点",
    affected: "受牵连",
    added: "新增",
    removed: "已移除",
  })[status];

function focusBlock(block: PrefixBlock) {
  focusKey.value = block.key;
}

function orderOf(attempt: SnapshotAttemptSummary) {
  return (
    attempts.value.findIndex((item) => item.attemptId === attempt.attemptId) + 1
  );
}

function formatTime(timestamp: number) {
  return new Date(timestamp).toLocaleString(undefined, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function attemptLabel(attempt: SnapshotAttemptSummary) {
  const parts = [
    `#${orderOf(attempt)}`,
    formatTime(attempt.startedAt),
    attempt.model || "未知模型",
    `${attempt.messageCount} 条消息`,
  ];
  const ratio = usageReadRatio(attempt.providerUsage);
  if (ratio !== undefined) parts.push(`缓存 ${(ratio * 100).toFixed(0)}%`);
  if (attempt.attemptIndex > 1) parts.push(`尝试 ${attempt.attemptIndex}`);
  parts.push(statusLabel(attempt.status));
  return parts.join(" · ");
}

const statusLabel = (status: string) =>
  ({ completed: "已完成", error: "发送失败", aborted: "已取消" })[status] ??
  status;

const statusTagType = (status: string): "success" | "danger" | "info" =>
  status === "completed" ? "success" : status === "error" ? "danger" : "info";

const roleTag = (role: string) =>
  ({
    system: "SYS",
    user: "USER",
    assistant: "AI",
    reasoning: "推理",
    function_call: "调用",
    function_call_output: "结果",
  })[role] ?? role.toUpperCase();

const compactNumber = (value: number) =>
  value >= 10000 ? `${(value / 1000).toFixed(1)}k` : value.toLocaleString();

const usageNumber = (value: number | undefined, known = true) =>
  known && value !== undefined ? value.toLocaleString() : "未上报";

const sourceLabel = (type?: string) =>
  ({
    agent_preset: "预设",
    session_history: "历史消息",
    depth_injection: "深度注入",
    anchor_injection: "锚点注入",
    recall: "Recall",
    recall_placeholder: "Recall 占位符",
    worldbook: "世界书",
    merged: "合并消息",
  })[type ?? ""] ?? "来源待确认";

async function refresh() {
  const id = props.sessionDetail?.id;
  const generation = ++refreshGeneration;
  if (!id) return;
  loading.value = true;
  localError.value = "";
  try {
    const result = await requestSnapshots.history(id);
    if (generation !== refreshGeneration) return;
    history.value = result;
    const records = result.attempts;
    if (
      !records.some((a) => a.attemptId === selectedId.value) &&
      !archived.value
    ) {
      const matching = branchEntries.value.filter(
        (e) =>
          e.requestId === props.nodeId ||
          e.triggerNodeId === props.nodeId ||
          e.assistantNodeIds.some((id) => id === props.nodeId)
      );
      selectedId.value =
        matching[matching.length - 1]?.attemptId ??
        defaultSnapshot(records, props.nodeId)?.attemptId ??
        branchEntries.value[branchEntries.value.length - 1]?.attemptId ??
        "";
    }
    if (!records.some((a) => a.attemptId === baselineId.value))
      baselineId.value = automaticBaseline();
  } catch (error) {
    if (generation !== refreshGeneration) return;
    localError.value = "读取请求记录失败，请刷新或清空当前会话记录后重试";
    errorHandler.handle(error as Error, {
      userMessage: localError.value,
      showToUser: false,
    });
  } finally {
    if (generation === refreshGeneration) loading.value = false;
  }
}

watch(
  selectedId,
  () => {
    baselineId.value = automaticBaseline();
  },
  { flush: "sync" }
);

watch(
  () => [
    props.isActive,
    props.sessionDetail?.id,
    props.nodeId,
    snapshotRevision.value,
  ],
  (_, old) => {
    if (!props.isActive || old?.[1] !== props.sessionDetail?.id) {
      refreshGeneration++;
      history.value = undefined;
      loading.value = false;
      localError.value = "";
    }
    if (
      !props.isActive ||
      old?.[1] !== props.sessionDetail?.id ||
      old?.[2] !== props.nodeId
    ) {
      selectedId.value = "";
      baselineId.value = "";
    }
    if (props.isActive) void refresh();
  },
  { immediate: true }
);

async function clearRecords() {
  const id = props.sessionDetail?.id;
  if (!id) return;
  try {
    await ElMessageBox.confirm(
      "清空当前会话的轨迹摘要、详细快照和正文预览？聊天消息会保留。",
      "清空请求记录",
      {
        confirmButtonText: "清空",
        cancelButtonText: "取消",
        type: "warning",
        lockScroll: false,
      }
    );
  } catch {
    return;
  }
  clearing.value = true;
  try {
    // Both storage backends notify the refresh watcher through snapshotRevision.
    await requestSnapshots.clear(id);
    customMessage.success("已清空请求记录");
  } catch (error) {
    errorHandler.handle(error as Error, {
      userMessage: "清空请求记录失败，请重试",
    });
  } finally {
    clearing.value = false;
  }
}
</script>

<style scoped>
:global(.el-popper.context-snapshot-settings-popover),
:global(
  .el-popper.context-snapshot-settings-popover > .el-popper__arrow::before
) {
  background: var(--card-bg);
  border-color: var(--border-color);
}

.changes-view {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  color: var(--el-text-color-primary);
  box-sizing: border-box;
}

/* ========== 顶部对比导航栏 ========== */
.compare-bar {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border-color);
}

.compare-flow {
  display: flex;
  align-items: flex-end;
  gap: 10px;
  flex-wrap: wrap;
  flex: 1;
  min-width: 0;
}

.flow-arrow {
  color: var(--el-text-color-secondary);
  margin-bottom: 8px;
  flex-shrink: 0;
}

.selector-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
  min-width: 220px;
  max-width: 380px;
}

.field-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.select-control {
  width: 100%;
}

.attempt-option {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}

.opt-order {
  color: var(--el-text-color-placeholder);
  font-variant-numeric: tabular-nums;
}

.opt-time {
  color: var(--el-text-color-secondary);
  font-variant-numeric: tabular-nums;
}

.opt-model {
  color: var(--el-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 140px;
}

.opt-count,
.opt-retry {
  color: var(--el-text-color-secondary);
}

.compare-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

/* ========== 记录管理面板 ========== */
.settings-panel {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
}

.settings-meta {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--el-text-color-secondary);
}

.records-usage {
  font-size: 14px;
  color: var(--el-text-color-primary);
}

/* ========== 卡片通用头部 ========== */
.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.card-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
}

/* ========== 空状态 ========== */
.empty-card {
  margin-top: 4px;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 8px;
  padding: 32px 16px;
}

.empty-icon {
  font-size: 36px;
  color: var(--el-text-color-placeholder);
}

.empty-title {
  margin: 0;
  font-size: 14px;
  font-weight: 500;
}

.empty-desc {
  margin: 0;
  max-width: 460px;
  font-size: 12px;
  line-height: 1.7;
  color: var(--el-text-color-secondary);
}

/* ========== 概览区 ========== */
.overview-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(300px, 1fr);
  gap: 16px;
  align-items: stretch;
}

.diagnosis-head {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  padding: 12px;
  border-radius: 6px;
  border: 1px solid var(--border-color);
  background-color: rgba(
    var(--el-color-info-rgb),
    calc(var(--card-opacity, 1) * 0.06)
  );
}

.diagnosis-head.tone-success {
  background-color: rgba(
    var(--el-color-success-rgb),
    calc(var(--card-opacity, 1) * 0.08)
  );
  border-color: rgba(
    var(--el-color-success-rgb),
    calc(var(--card-opacity, 1) * 0.35)
  );
}

.diagnosis-head.tone-warning {
  background-color: rgba(
    var(--el-color-warning-rgb),
    calc(var(--card-opacity, 1) * 0.1)
  );
  border-color: rgba(
    var(--el-color-warning-rgb),
    calc(var(--card-opacity, 1) * 0.4)
  );
}

.diagnosis-head.tone-info {
  background-color: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity, 1) * 0.08)
  );
  border-color: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity, 1) * 0.35)
  );
}

.diagnosis-icon {
  font-size: 20px;
  margin-top: 1px;
  flex-shrink: 0;
}

.tone-success .diagnosis-icon {
  color: var(--el-color-success);
}

.tone-warning .diagnosis-icon {
  color: var(--el-color-warning);
}

.tone-info .diagnosis-icon {
  color: var(--el-color-primary);
}

.tone-neutral .diagnosis-icon {
  color: var(--el-text-color-secondary);
}

.diagnosis-text {
  min-width: 0;
}

.diagnosis-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.5;
}

.diagnosis-desc {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--el-text-color-secondary);
}

.prefix-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: 12px;
  padding: 4px 10px;
  border-radius: 12px;
  font-size: 12px;
  color: var(--el-color-primary);
  background-color: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity, 1) * 0.1)
  );
  border: 1px solid
    rgba(var(--el-color-primary-rgb), calc(var(--card-opacity, 1) * 0.35));
}

.diagnosis-section {
  margin-top: 14px;
}

.section-label {
  margin: 0 0 6px;
  font-size: 12px;
  font-weight: 500;
  color: var(--el-text-color-secondary);
}

.cause-list {
  margin: 0;
  padding-left: 18px;
  font-size: 13px;
  line-height: 1.7;
}

.tag-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.muted {
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.7;
  margin: 8px 0 0;
}

/* ========== 用量卡 ========== */
.removal-report {
  border-top: 1px solid var(--el-border-color-lighter);
  padding-top: 12px;
  font-size: 13px;
}
.removal-head,
.removal-positions {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 14px;
  color: var(--el-text-color-secondary);
  margin-bottom: 6px;
}
.removal-head strong,
.removal-positions b {
  color: var(--el-text-color-primary);
}
.removal-positions {
  margin: 4px 0;
  gap: 4px 8px;
  max-height: 72px;
  overflow-y: auto;
}
.removal-link {
  background: transparent;
  font: inherit;
  color: var(--el-color-primary);
  cursor: pointer;
  border: 0;
  padding: 2px;
}
.removal-link:hover {
  text-decoration: underline;
}
.removal-detail {
  font-size: 13px;
  color: var(--el-color-warning);
  margin: 6px 0;
}

.usage-bar {
  display: flex;
  width: 100%;
  height: 10px;
  border-radius: 6px;
  overflow: hidden;
  background-color: var(--input-bg);
  margin-bottom: 8px;
}

.usage-bar-segment {
  height: 100%;
  transition: width 0.3s ease;
}

.seg-success {
  background-color: var(--el-color-success);
}

.seg-warning {
  background-color: var(--el-color-warning);
}

.seg-info {
  background-color: rgba(
    var(--el-color-info-rgb),
    calc(var(--card-opacity, 1) * 0.5)
  );
}

.usage-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-bottom: 12px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.legend-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}

.dot-success {
  background-color: var(--el-color-success);
}

.dot-warning {
  background-color: var(--el-color-warning);
}

.dot-info {
  background-color: var(--el-color-info);
}

.dot-neutral {
  background-color: var(--el-text-color-placeholder);
}

.dot-primary {
  background-color: var(--el-color-primary);
}

.usage-card {
  container-type: inline-size;
}

.usage-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

.usage-cell {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-right: 12px;
  border-right: 1px solid var(--border-color);
  min-width: 0;
}

.usage-cell:last-child {
  border-right: 0;
  padding-right: 0;
}

.usage-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.usage-cell strong {
  font-size: clamp(16px, 3.6cqi, 20px);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

/* ========== 前缀命中图谱 ========== */
.prefix-count {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}

.prefix-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  margin-left: auto;
  font-weight: normal;
}

.prefix-actions {
  display: flex;
  margin-left: auto;
}

.prefix-actions .el-button + .el-button {
  margin-left: 4px;
}

.prefix-viewport {
  position: relative;
  overflow-y: auto;
  margin: -4px -4px 8px;
}

.prefix-track {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 4px;
}

.prefix-block {
  box-sizing: border-box;
  min-height: 32px;
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-radius: 12px;
  font-size: 12px;
  line-height: 1.4;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
  background-color: var(--card-bg, var(--el-fill-color-blank));
  border: 1px solid var(--border-color);
  color: var(--el-text-color-primary);
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease,
    box-shadow 0.15s ease;
}

.prefix-block:hover {
  border-color: var(--el-color-primary);
}

.prefix-block:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 1px;
}

.prefix-block.is-active {
  box-shadow: 0 0 0 2px
    rgba(var(--el-color-primary-rgb), calc(var(--card-opacity, 1) * 0.4));
}

/* 状态：稳定前缀 */
.prefix-block.status-stable {
  background-color: rgba(
    var(--el-color-success-rgb),
    calc(var(--card-opacity, 1) * 0.1)
  );
  border-color: rgba(
    var(--el-color-success-rgb),
    calc(var(--card-opacity, 1) * 0.35)
  );
}

/* 断裂点沿用徽标，整圈边框补充状态反馈。 */
.prefix-block.status-breakpoint {
  background: color-mix(in srgb, var(--el-color-warning) 12%, transparent);
  border-color: color-mix(
    in srgb,
    var(--el-color-warning) 55%,
    var(--border-color)
  );
  font-weight: 600;
}

/* 状态：受牵连 */
.prefix-block.status-affected {
  background-color: rgba(
    var(--el-color-info-rgb),
    calc(var(--card-opacity, 1) * 0.07)
  );
  border-style: dashed;
  color: var(--el-text-color-secondary);
}

/* 状态：移除 */
.prefix-block.status-removed {
  border-style: dashed;
  border-color: var(--el-color-danger);
  color: var(--el-text-color-secondary);
}

.badge-removed {
  color: var(--el-color-danger);
}

.dot-removed {
  background-color: var(--el-color-danger);
}

/* 状态：新增 */
.prefix-block.status-added {
  background-color: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity, 1) * 0.1)
  );
  border-color: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity, 1) * 0.35)
  );
}

.block-badge {
  display: inline-flex;
  align-items: center;
  color: var(--el-color-success);
  font-size: 13px;
}

.badge-warning {
  color: var(--el-color-warning);
}

.block-label {
  font-family: var(--el-font-family-monospace);
  font-variant-numeric: tabular-nums;
  color: var(--el-text-color-secondary);
}

.block-role {
  font-weight: 600;
  letter-spacing: 0.3px;
}

.prefix-block.role-system .block-role {
  color: var(--el-text-color-regular);
}

.prefix-block.is-active :is(.block-label, .block-chars) {
  color: var(--el-text-color-primary);
}

.prefix-block.role-user .block-role {
  color: var(--el-color-success);
}

.prefix-block.role-assistant .block-role {
  color: var(--el-color-primary);
}

.block-chars {
  color: var(--el-text-color-placeholder);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.block-detail {
  border-top: 1px solid var(--border-color);
  padding-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.detail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.detail-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 500;
}

.detail-meta {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.detail-sources {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.source-chip {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px 9px;
  border-radius: 10px;
  font-size: 12px;
  color: var(--el-text-color-regular);
  background-color: rgba(
    var(--el-color-info-rgb),
    calc(var(--card-opacity, 1) * 0.08)
  );
  border: 1px solid
    rgba(var(--el-color-info-rgb), calc(var(--card-opacity, 1) * 0.25));
}

.macro-hint {
  color: var(--el-color-warning);
}

/* ========== Diff 卡 ========== */
.diff-scope {
  font-weight: normal;
}

.diff-inline {
  font-family: var(--el-font-family-monospace);
  font-size: 12px;
  line-height: 20px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  overflow: auto;
  max-height: 420px;
  background-color: var(--input-bg, var(--el-fill-color-blank));
}

.diff-line {
  display: flex;
  min-width: max-content;
}

.line-no {
  width: 40px;
  flex-shrink: 0;
  text-align: right;
  padding-right: 8px;
  color: var(--el-text-color-placeholder);
  background-color: var(--card-bg);
  border-right: 1px solid var(--border-color);
  user-select: none;
  font-variant-numeric: tabular-nums;
}

.line-content {
  padding: 0 10px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  flex: 1;
}

.diff-line.is-added {
  background-color: rgba(
    var(--el-color-success-rgb),
    calc(var(--card-opacity, 1) * 0.1)
  );
}

.diff-line.is-removed {
  background-color: rgba(
    var(--el-color-danger-rgb),
    calc(var(--card-opacity, 1) * 0.1)
  );
}

.diff-line.is-context {
  color: var(--el-text-color-regular);
}

.word-added {
  background-color: rgba(
    var(--el-color-success-rgb),
    calc(var(--card-opacity, 1) * 0.3)
  );
  border-radius: 2px;
}

.word-removed {
  background-color: rgba(
    var(--el-color-danger-rgb),
    calc(var(--card-opacity, 1) * 0.3)
  );
  text-decoration: line-through;
  border-radius: 2px;
}

.diff-split {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.diff-column {
  min-width: 0;
}

.diff-column h4 {
  margin: 0 0 6px;
  font-size: 12px;
  font-weight: 500;
  color: var(--el-text-color-secondary);
}

.diff-column pre {
  margin: 0;
  padding: 10px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 360px;
  overflow: auto;
  font-size: 12px;
  line-height: 1.6;
  border-radius: 6px;
  border: 1px solid var(--border-color);
  background-color: var(--input-bg, var(--el-fill-color-blank));
  font-family: var(--el-font-family-monospace);
}

.identical-hint {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 14px;
  border-radius: 6px;
  font-size: 13px;
  color: var(--el-color-success);
  background-color: rgba(
    var(--el-color-success-rgb),
    calc(var(--card-opacity, 1) * 0.08)
  );
  border: 1px solid
    rgba(var(--el-color-success-rgb), calc(var(--card-opacity, 1) * 0.35));
}

.identical-icon {
  font-size: 18px;
  flex-shrink: 0;
}

.preview-guide {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  padding: 14px;
  border-radius: 6px;
  background-color: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity, 1) * 0.06)
  );
  border: 1px dashed
    rgba(var(--el-color-primary-rgb), calc(var(--card-opacity, 1) * 0.35));
}

.guide-icon {
  font-size: 20px;
  color: var(--el-color-primary);
  flex-shrink: 0;
  margin-top: 1px;
}

.guide-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}

/* ========== 调试明细 ========== */
.debug-details {
  border-top: 1px solid var(--border-color);
}

.debug-details summary {
  cursor: pointer;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  padding: 8px 0;
  user-select: none;
}

.debug-details pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 360px;
  overflow: auto;
  margin: 0;
  font-size: 12px;
  padding: 12px;
  background: var(--input-bg);
  border-radius: 6px;
}

@media (max-width: 900px) {
  .overview-grid,
  .diff-split {
    grid-template-columns: 1fr;
  }
}

@container (max-width: 460px) {
  .usage-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .usage-cell:nth-child(2) {
    border-right: 0;
    padding-right: 0;
  }
}
</style>
