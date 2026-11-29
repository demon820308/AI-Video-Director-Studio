import React, { useState } from 'react';
import { CheckCircle2, XCircle, AlertTriangle, Plus, Lock } from 'lucide-react';
import type { MemoryCategory, MemoryProposal, Project } from '../types/studio';
import { assembleContinuitySheet } from '../machine/memoryEngine';

interface MemoryLedgerWorkspaceProps {
  project: Project;
  onCommitProposal: (proposalId: string, forceReplace?: boolean) => string | null;
  onRejectProposal: (proposalId: string, reason: string) => void;
  onAddProposal: (proposal: Omit<MemoryProposal, 'id' | 'status' | 'createdAt'>) => void;
}

const CATEGORY_LABELS: Record<MemoryCategory, string> = {
  identity: '身份记忆',
  spatial: '空间记忆',
  state: '状态记忆',
  decision: '决策记忆',
};

export function MemoryLedgerWorkspace({
  project,
  onCommitProposal,
  onRejectProposal,
  onAddProposal,
}: MemoryLedgerWorkspaceProps) {
  const [ledgerTab, setLedgerTab] = useState<'all' | MemoryCategory | 'appearances' | 'rejections'>(
    'all'
  );
  const [feedback, setFeedback] = useState<{ type: 'error' | 'ok'; text: string } | null>(null);

  const [category, setCategory] = useState<MemoryCategory>('state');
  const [subjectKey, setSubjectKey] = useState(project.assets[0]?.id ?? 'project-global');
  const [proposedContent, setProposedContent] = useState('');
  const [sourceRef, setSourceRef] = useState(`${project.activeEpisodeId} / 人工登记`);

  const pendingProposals = project.memory.pendingProposals.filter((p) => p.status === 'pending');
  const continuitySheet = assembleContinuitySheet(project, project.activeEpisodeId);

  const handleCommit = (proposalId: string, forceReplace = false) => {
    const err = onCommitProposal(proposalId, forceReplace);
    if (err) {
      setFeedback({ type: 'error', text: err });
    } else {
      setFeedback({ type: 'ok', text: '该记忆提案已通过出处与冲突校验，正式入账。' });
    }
  };

  const handleDraftProposal = (e: React.FormEvent) => {
    e.preventDefault();
    if (!proposedContent.trim()) return;
    const matchedAsset = project.assets.find((a) => a.id === subjectKey);
    onAddProposal({
      category,
      subjectKey,
      subjectLabel: matchedAsset ? `${matchedAsset.code} ${matchedAsset.name}` : '全局项目约定',
      proposedContent: proposedContent.trim(),
      sourceRef: sourceRef.trim(),
      episodeId: project.activeEpisodeId,
    });
    setProposedContent('');
    setFeedback({ type: 'ok', text: '已生成待确认记忆提案，请在上方队列点击「确认入账」过门。' });
  };

  const filteredFacts = project.memory.facts.filter(
    (f) => ledgerTab === 'all' || f.category === ledgerTab
  );

  return (
    <div className="space-y-6">
      {feedback && (
        <div
          className={`px-4 py-2.5 rounded-md border text-[12px] flex items-center justify-between ${
            feedback.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-800'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-[11px] underline ml-4"
          >
            关闭
          </button>
        </div>
      )}

      {/* Top Row: Pending Human-Gated Proposals + Live Continuity Sheet Projection */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        {/* Pending Queue */}
        <section className="xl:col-span-6 bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-[14px] font-semibold text-zinc-900">
                待人工确认记忆提案（{pendingProposals.length}）
              </h2>
              <p className="text-[11px] text-zinc-500 mt-0.5">
                凡成为事实必过人工关：缺少出处或与已锁定记忆冲突的提案将被代码硬拦截。
              </p>
            </div>
          </div>

          {pendingProposals.length === 0 ? (
            <div className="border border-dashed border-zinc-200 rounded-md p-6 text-center text-[12px] text-zinc-500">
              暂无待确认入账提案。分集杀青落盘或下方手工登记时将进入此队列。
            </div>
          ) : (
            <div className="space-y-3">
              {pendingProposals.map((prop) => (
                <div
                  key={prop.id}
                  className={`border rounded-md p-3.5 space-y-2 ${
                    prop.conflictWithFactId
                      ? 'border-red-300 bg-red-50/40'
                      : 'border-zinc-200 bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-semibold text-zinc-900">
                      {CATEGORY_LABELS[prop.category]} · {prop.subjectLabel}
                    </span>
                    <span className="font-mono text-zinc-500">
                      出处：{prop.sourceRef || '【缺失出处】'}
                    </span>
                  </div>
                  <p className="text-[12px] text-zinc-700">{prop.proposedContent}</p>

                  {prop.conflictSummary && (
                    <div className="text-[11px] text-red-800 bg-red-50 border border-red-200 rounded px-2.5 py-2 flex items-start gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{prop.conflictSummary}</span>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => onRejectProposal(prop.id, '人工审定与既定事实不符')}
                      className="inline-flex items-center gap-1 h-7 px-2.5 text-[11px] font-medium border border-zinc-200 rounded text-zinc-600 hover:bg-zinc-50"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      否决并记入否决账本
                    </button>
                    {prop.conflictWithFactId && prop.category === 'state' && (
                      <button
                        type="button"
                        onClick={() => handleCommit(prop.id, true)}
                        className="inline-flex items-center gap-1 h-7 px-2.5 text-[11px] font-medium bg-[#C2410C] text-white rounded hover:bg-orange-800"
                      >
                        人工裁决覆盖旧状态
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleCommit(prop.id, false)}
                      className="inline-flex items-center gap-1 h-7 px-3 text-[11px] font-medium bg-zinc-900 text-white rounded hover:bg-zinc-800"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      确认入账
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Manual Memory Proposal Form */}
          <form
            onSubmit={handleDraftProposal}
            className="pt-4 border-t border-zinc-200 space-y-2.5"
          >
            <div className="text-[12px] font-semibold text-zinc-800">手工登记新记忆提案</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as MemoryCategory)}
                className="h-8 px-2 text-[12px] bg-white border border-zinc-200 rounded"
              >
                {(Object.keys(CATEGORY_LABELS) as MemoryCategory[]).map((cat) => (
                  <option key={cat} value={cat}>
                    {CATEGORY_LABELS[cat]}
                  </option>
                ))}
              </select>
              <select
                value={subjectKey}
                onChange={(e) => setSubjectKey(e.target.value)}
                className="h-8 px-2 text-[12px] bg-white border border-zinc-200 rounded"
              >
                <option value="project-global">全局项目约定</option>
                {project.assets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} · {a.name}
                  </option>
                ))}
              </select>
            </div>
            <input
              type="text"
              value={proposedContent}
              onChange={(e) => setProposedContent(e.target.value)}
              placeholder="事实内容（例如：主角右手腕新增绷带，下集必须延续）"
              className="w-full h-8 px-2.5 text-[12px] border border-zinc-200 rounded"
            />
            <div className="flex gap-2">
              <input
                type="text"
                value={sourceRef}
                onChange={(e) => setSourceRef(e.target.value)}
                placeholder="出处 sourceRef（必填，留空入账将被拦截）"
                className="flex-1 h-8 px-2.5 text-[12px] font-mono border border-zinc-200 rounded"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1 h-8 px-3 text-[12px] font-medium bg-zinc-900 text-white rounded hover:bg-zinc-800"
              >
                <Plus className="w-3.5 h-3.5" />
                提交提案
              </button>
            </div>
          </form>
        </section>

        {/* Canonical Continuity Sheet Projection */}
        <section className="xl:col-span-6 bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-[14px] font-semibold text-zinc-900">
                本集《场记单》裁剪投影（{continuitySheet.episodeId}）
              </h2>
              <p className="text-[11px] text-zinc-500 mt-0.5">
                全系统唯一读出口：仅按本集出场资产与涉及场景精准裁剪注入，严禁全量塞入整本账本。
              </p>
            </div>
            <span className="text-[11px] font-mono text-zinc-500 shrink-0">
              {continuitySheet.items.length} / 16 条
            </span>
          </div>

          <div className="text-[12px] bg-zinc-50 border border-zinc-200 rounded-md px-3 py-2 text-zinc-700">
            <span className="font-medium text-zinc-900">本集绑定出场主体：</span>
            {continuitySheet.castNames.length > 0
              ? continuitySheet.castNames.join('、')
              : '尚未确认出场表（默认回显全部锁定记忆）'}
          </div>

          <div className="divide-y divide-zinc-100 border border-zinc-200 rounded-md max-h-[420px] overflow-y-auto">
            {continuitySheet.items.length === 0 ? (
              <div className="p-6 text-center text-[12px] text-zinc-500">
                当前集暂无匹配的记忆条目。
              </div>
            ) : (
              continuitySheet.items.map((item, idx) => (
                <div key={idx} className="p-3 text-[12px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-zinc-900">{item.label}</span>
                    <span className="text-[11px] font-mono text-zinc-400">{item.sourceRef}</span>
                  </div>
                  <div className="mt-1 text-zinc-600">{item.fact}</div>
                </div>
              ))
            )}
          </div>

          {continuitySheet.truncatedCount > 0 && (
            <div className="text-[11px] text-amber-700">
              注：为防止上下文过载，已按优先级截断 {continuitySheet.truncatedCount} 条低优先级条目。
            </div>
          )}
        </section>
      </div>

      {/* Bottom: Complete Consistency Ledger */}
      <section className="bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-[14px] font-semibold text-zinc-900">项目一致性总账本</h2>
          <div className="flex flex-wrap gap-1.5 text-[12px]">
            {(
              [
                ['all', `全部事实 (${project.memory.facts.length})`],
                ['identity', '身份'],
                ['spatial', '空间'],
                ['state', '状态'],
                ['decision', '决策'],
                ['appearances', `出场记录 (${project.memory.appearances.length})`],
                ['rejections', `否决记录 (${project.memory.rejections.length})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setLedgerTab(key)}
                className={`h-7 px-2.5 rounded-md font-medium transition-colors ${
                  ledgerTab === key
                    ? 'bg-zinc-900 text-white'
                    : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {ledgerTab === 'appearances' ? (
          <div className="divide-y divide-zinc-100 border border-zinc-200 rounded-md">
            {project.memory.appearances.length === 0 ? (
              <div className="p-6 text-center text-[12px] text-zinc-500">暂无跨场出场对样记录。</div>
            ) : (
              project.memory.appearances.map((app) => (
                <div key={app.id} className="p-3 text-[12px] flex items-center justify-between gap-4">
                  <div>
                    <span className="font-semibold text-zinc-900">{app.assetName}</span>
                    <span className="text-zinc-500 ml-2">{app.stateSummary}</span>
                  </div>
                  <span className="font-mono text-[11px] text-zinc-400 shrink-0">
                    {app.sourceRef}
                  </span>
                </div>
              ))
            )}
          </div>
        ) : ledgerTab === 'rejections' ? (
          <div className="divide-y divide-zinc-100 border border-zinc-200 rounded-md">
            {project.memory.rejections.length === 0 ? (
              <div className="p-6 text-center text-[12px] text-zinc-500">暂无否决记录。</div>
            ) : (
              project.memory.rejections.map((rej) => (
                <div key={rej.id} className="p-3 text-[12px]">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-zinc-900">{rej.targetArea}</span>
                    <span className="font-mono text-[11px] text-zinc-400">
                      {rej.rejectedAt.slice(0, 10)}
                    </span>
                  </div>
                  <div className="text-zinc-700 mt-0.5">否决方案：{rej.rejectedOption}</div>
                  <div className="text-[11px] text-zinc-500 mt-0.5">原因：{rej.reason}</div>
                </div>
              ))
            )}
          </div>
        ) : (
          <div className="divide-y divide-zinc-100 border border-zinc-200 rounded-md">
            {filteredFacts.length === 0 ? (
              <div className="p-6 text-center text-[12px] text-zinc-500">该分类暂无入账记忆。</div>
            ) : (
              filteredFacts.map((fact) => (
                <div
                  key={fact.id}
                  className={`p-3 text-[12px] ${fact.archived ? 'opacity-50 bg-zinc-50' : ''}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-zinc-900">{fact.subjectLabel}</span>
                      <span className="text-[11px] text-zinc-500">
                        {CATEGORY_LABELS[fact.category]}
                      </span>
                      {fact.locked && (
                        <span className="inline-flex items-center gap-0.5 text-[11px] text-emerald-700">
                          <Lock className="w-3 h-3" />
                          锁定
                        </span>
                      )}
                      {fact.archived && (
                        <span className="text-[11px] text-zinc-400">（已归档旧态）</span>
                      )}
                    </div>
                    <span className="font-mono text-[11px] text-zinc-400 shrink-0">
                      {fact.sourceRef}
                    </span>
                  </div>
                  <div className="mt-1 text-zinc-700">{fact.content}</div>
                </div>
              ))
            )}
          </div>
        )}
      </section>
    </div>
  );
}
