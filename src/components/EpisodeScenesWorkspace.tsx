import React, { useState } from 'react';
import { Plus, CheckCircle2, AlertTriangle, Trash2, ArrowRight, Flag } from 'lucide-react';
import type { Episode, Project, Scene, SkillCartridge, WorkspaceView } from '../types/studio';
import { evaluateGreenlightGate } from '../machine/greenlightGate';
import { assembleContinuitySheet } from '../machine/memoryEngine';

interface EpisodeScenesWorkspaceProps {
  project: Project;
  episode: Episode;
  cartridge: SkillCartridge | null;
  onSwitchEpisode: (episodeId: string) => void;
  onCreateEpisode: (title: string) => void;
  onUpdateEpisode: (episodeId: string, patch: Partial<Episode>) => void;
  onUpdateEpisodeExtension: (episodeId: string, key: string, value: string) => void;
  onSettleEpisode: (episodeId: string) => void;
  onAddScene: (episodeId: string, scene: Scene) => void;
  onUpdateScene: (episodeId: string, sceneId: string, patch: Partial<Scene>) => void;
  onDeleteScene: (episodeId: string, sceneId: string) => void;
  onNavigate: (view: WorkspaceView) => void;
}

export function EpisodeScenesWorkspace({
  project,
  episode,
  cartridge,
  onSwitchEpisode,
  onCreateEpisode,
  onUpdateEpisode,
  onUpdateEpisodeExtension,
  onSettleEpisode,
  onAddScene,
  onUpdateScene,
  onDeleteScene,
  onNavigate,
}: EpisodeScenesWorkspaceProps) {
  const [newEpTitle, setNewEpTitle] = useState('');
  const [selectedSceneId, setSelectedSceneId] = useState<string>(episode.scenes[0]?.id ?? '');

  const gate = evaluateGreenlightGate(project);
  const sheet = assembleContinuitySheet(project, episode.id);
  const epSchemaFields = (cartridge?.schema.fields ?? []).filter((f) => f.level === 'episode');
  const sceneSchemaFields = (cartridge?.schema.fields ?? []).filter((f) => f.level === 'scene');

  const activeScene =
    episode.scenes.find((s) => s.id === selectedSceneId) ?? episode.scenes[0];

  const handleToggleCastAsset = (assetId: string) => {
    const exists = episode.castAssetIds.includes(assetId);
    const nextCast = exists
      ? episode.castAssetIds.filter((id) => id !== assetId)
      : [...episode.castAssetIds, assetId];
    onUpdateEpisode(episode.id, { castAssetIds: nextCast });
  };

  const handleCreateScene = () => {
    const nextOrder = episode.scenes.length + 1;
    const defaultLoc = project.assets.find((a) => a.type === 'location');
    const created: Scene = {
      id: `SC-${String(nextOrder).padStart(2, '0')}`,
      order: nextOrder,
      title: `新场次 ${nextOrder}`,
      locationAssetId: defaultLoc?.id ?? '',
      intExt: '内景',
      timeOfDay: '深夜',
      weather: '晴',
      lightingNote: project.routingSheet.lightingDirection,
      dramaticGoal: '填写本场核心推进目标',
      spatialLayout: '填写主轴线参照物方位',
      scriptSegment: '',
      referencedAssetIds: defaultLoc ? [defaultLoc.id] : [],
    };
    onAddScene(episode.id, created);
    setSelectedSceneId(created.id);
  };

  const locationAssets = project.assets.filter((a) => a.type === 'location');
  const castCandidateAssets = project.assets.filter(
    (a) => a.type === 'character' || a.type === 'prop'
  );

  return (
    <div className="space-y-6">
      {/* Greenlight Gate Enforcement Notice */}
      {!gate.passed && (
        <div className="bg-amber-50 border border-amber-300 rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-[12px] text-amber-900">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#C2410C]" />
            <div>
              <div className="font-semibold">
                开机总门尚未放行（筹备期缺 {gate.blockers.length} 项定版）
              </div>
              <div className="text-amber-800 mt-0.5">
                {gate.blockers.join('；')}。请先完成筹备定版再正式进入大规模分集拍摄。
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('prep')}
            className="inline-flex items-center gap-1 h-8 px-3 text-[12px] font-medium bg-zinc-900 text-white rounded-md shrink-0"
          >
            返回筹备开机门
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Episode Header & Switcher Bar */}
      <section className="bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {project.episodes.map((ep) => {
              const active = ep.id === episode.id;
              return (
                <button
                  key={ep.id}
                  type="button"
                  onClick={() => {
                    onSwitchEpisode(ep.id);
                    setSelectedSceneId(ep.scenes[0]?.id ?? '');
                  }}
                  className={`h-8 px-3 rounded-md text-[12px] font-medium transition-colors ${
                    active
                      ? 'bg-zinc-900 text-white'
                      : 'bg-zinc-100 text-zinc-700 hover:bg-zinc-200'
                  }`}
                >
                  {ep.id} · {ep.title} {ep.settled ? '✓' : ''}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <input
              type="text"
              value={newEpTitle}
              onChange={(e) => setNewEpTitle(e.target.value)}
              placeholder="新分集标题…"
              className="h-8 w-40 px-2.5 text-[12px] border border-zinc-200 rounded-md"
            />
            <button
              type="button"
              disabled={!gate.passed}
              onClick={() => {
                onCreateEpisode(newEpTitle.trim() || `第 ${project.episodes.length + 1} 集`);
                setNewEpTitle('');
              }}
              className="inline-flex items-center gap-1 h-8 px-3 text-[12px] font-medium border border-zinc-200 rounded-md text-zinc-800 hover:bg-zinc-50 disabled:opacity-40"
            >
              <Plus className="w-3.5 h-3.5" />
              新增分集
            </button>
            <button
              type="button"
              onClick={() => onSettleEpisode(episode.id)}
              className="inline-flex items-center gap-1.5 h-8 px-3 text-[12px] font-medium bg-zinc-900 text-white rounded-md hover:bg-zinc-800"
            >
              <Flag className="w-3.5 h-3.5" />
              本集杀青并抽取记忆
            </button>
          </div>
        </div>

        {/* Script Intake + Cast List + Dynamic Episode Cartridge Fields */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 pt-2 border-t border-zinc-100">
          <div className="lg:col-span-7 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                  分集标题
                </label>
                <input
                  type="text"
                  value={episode.title}
                  onChange={(e) => onUpdateEpisode(episode.id, { title: e.target.value })}
                  className="w-full h-9 px-3 text-[13px] border border-zinc-200 rounded-md"
                />
              </div>
              <div className="flex items-end justify-between border border-zinc-200 rounded-md px-3 py-2 bg-zinc-50/60">
                <div className="text-[12px]">
                  <div className="text-[11px] text-zinc-500">本集出场表确认</div>
                  <div className="font-medium text-zinc-900">
                    {episode.castConfirmed ? '已人工确认' : '待人工核对确认'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateEpisode(episode.id, { castConfirmed: !episode.castConfirmed })
                  }
                  className={`h-7 px-2.5 text-[11px] font-medium rounded border ${
                    episode.castConfirmed
                      ? 'border-emerald-200 text-emerald-700 bg-emerald-50'
                      : 'border-zinc-900 bg-zinc-900 text-white'
                  }`}
                >
                  {episode.castConfirmed ? '已确认' : '确认出场表'}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                本集喂入剧情原文（机器严格从此拆场，不无中生有）
              </label>
              <textarea
                rows={4}
                value={episode.inputScript}
                onChange={(e) => onUpdateEpisode(episode.id, { inputScript: e.target.value })}
                className="w-full p-2.5 text-[12px] border border-zinc-200 rounded-md leading-relaxed"
              />
            </div>

            {/* Dynamic Cartridge Episode Fields */}
            {epSchemaFields.length > 0 && (
              <div className="pt-2 space-y-2.5">
                <div className="text-[11px] font-semibold text-zinc-800">
                  卡带专属分集结构字段（由「{cartridge?.manifest.name ?? '未插带'}」挂载）
                </div>
                <div className="grid grid-cols-1 gap-2.5">
                  {epSchemaFields.map((field) => (
                    <div key={field.key}>
                      <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                        {field.label} {field.required ? '*' : ''}
                      </label>
                      {field.fieldType === 'textarea' ? (
                        <textarea
                          rows={2}
                          value={episode.typeExtensions[field.key] ?? ''}
                          onChange={(e) =>
                            onUpdateEpisodeExtension(episode.id, field.key, e.target.value)
                          }
                          placeholder={field.placeholder}
                          className="w-full p-2 text-[12px] border border-zinc-200 rounded-md"
                        />
                      ) : (
                        <input
                          type="text"
                          value={episode.typeExtensions[field.key] ?? ''}
                          onChange={(e) =>
                            onUpdateEpisodeExtension(episode.id, field.key, e.target.value)
                          }
                          placeholder={field.placeholder}
                          className="w-full h-8 px-2.5 text-[12px] border border-zinc-200 rounded-md"
                        />
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Right: Cast Selector + Injected Continuity Sheet Preview */}
          <div className="lg:col-span-5 space-y-4">
            <div className="border border-zinc-200 rounded-md p-3.5 space-y-2">
              <div className="text-[12px] font-semibold text-zinc-900">
                本集出场主体与关键道具（决定场记单裁剪范围）
              </div>
              <div className="space-y-1.5">
                {castCandidateAssets.map((a) => (
                  <label
                    key={a.id}
                    className="flex items-center justify-between text-[12px] text-zinc-700 cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={episode.castAssetIds.includes(a.id)}
                        onChange={() => handleToggleCastAsset(a.id)}
                      />
                      <span className="font-mono text-[11px] text-zinc-500">{a.code}</span>
                      <span>{a.name}</span>
                    </span>
                    <span className="text-[11px] text-zinc-400">{a.status}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="border border-zinc-200 rounded-md p-3.5 bg-zinc-50/70 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-semibold text-zinc-900">
                  已注入本集的《场记单》（{sheet.items.length} 条）
                </span>
                <button
                  type="button"
                  onClick={() => onNavigate('memory')}
                  className="text-[11px] text-[#C2410C] hover:underline"
                >
                  管理记忆账本
                </button>
              </div>
              <div className="space-y-1.5 max-h-44 overflow-y-auto">
                {sheet.items.length === 0 ? (
                  <div className="text-[11px] text-zinc-500">暂无跨集继承记忆。</div>
                ) : (
                  sheet.items.map((item, idx) => (
                    <div key={idx} className="text-[11px] bg-white border border-zinc-200/80 rounded p-2">
                      <div className="font-medium text-zinc-900">{item.label}</div>
                      <div className="text-zinc-600 mt-0.5">{item.fact}</div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Physical Scene Breakdown */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-4 bg-white border border-zinc-200 rounded-lg overflow-hidden">
          <div className="p-3.5 border-b border-zinc-200 flex items-center justify-between">
            <span className="text-[13px] font-semibold text-zinc-900">
              {episode.id} 物理场次表（{episode.scenes.length} 场）
            </span>
            <button
              type="button"
              onClick={handleCreateScene}
              className="inline-flex items-center gap-1 h-7 px-2.5 text-[11px] font-medium bg-zinc-900 text-white rounded-md"
            >
              <Plus className="w-3.5 h-3.5" />
              新增场次
            </button>
          </div>
          <div className="divide-y divide-zinc-100">
            {episode.scenes.map((sc) => {
              const active = activeScene?.id === sc.id;
              const shotCount = episode.shots.filter((sh) => sh.sceneId === sc.id).length;
              return (
                <button
                  key={sc.id}
                  type="button"
                  onClick={() => setSelectedSceneId(sc.id)}
                  className={`w-full text-left p-3.5 transition-colors ${
                    active ? 'bg-zinc-100' : 'hover:bg-zinc-50'
                  }`}
                >
                  <div className="flex items-center justify-between text-[11px] font-mono text-zinc-500">
                    <span>
                      {sc.id} · {sc.intExt} · {sc.timeOfDay}
                    </span>
                    <span>{shotCount} 镜</span>
                  </div>
                  <div className="text-[13px] font-medium text-zinc-900 mt-0.5 truncate">
                    {sc.title}
                  </div>
                  {sc.declaredVariation && (
                    <div className="text-[11px] text-[#C2410C] mt-0.5 truncate">
                      已声明变奏：{sc.declaredVariation}
                    </div>
                  )}
                </button>
              );
            })}
            {episode.scenes.length === 0 && (
              <div className="p-6 text-center text-[12px] text-zinc-500">
                暂无场次，点击右上角新增物理场次。
              </div>
            )}
          </div>
        </div>

        <div className="lg:col-span-8 bg-white border border-zinc-200 rounded-lg p-5">
          {!activeScene ? (
            <div className="py-12 text-center text-[12px] text-zinc-500">
              选择或新增一个物理场次进行拆场细化。
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-zinc-200">
                <div>
                  <span className="text-[11px] font-mono text-zinc-500">
                    {episode.id} / {activeScene.id}
                  </span>
                  <h3 className="text-[15px] font-semibold text-zinc-900">{activeScene.title}</h3>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onNavigate('storyboard')}
                    className="inline-flex items-center gap-1 h-8 px-3 text-[12px] font-medium border border-zinc-200 rounded-md hover:bg-zinc-50"
                  >
                    前往分镜表
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteScene(episode.id, activeScene.id)}
                    aria-label="删除场次"
                    className="p-2 text-zinc-400 hover:text-red-600 rounded-md"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">场次标题</label>
                  <input
                    type="text"
                    value={activeScene.title}
                    onChange={(e) =>
                      onUpdateScene(episode.id, activeScene.id, { title: e.target.value })
                    }
                    className="w-full h-9 px-3 text-[12px] border border-zinc-200 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    绑定定版场景资产
                  </label>
                  <select
                    value={activeScene.locationAssetId}
                    onChange={(e) =>
                      onUpdateScene(episode.id, activeScene.id, { locationAssetId: e.target.value })
                    }
                    className="w-full h-9 px-2.5 text-[12px] bg-white border border-zinc-200 rounded-md"
                  >
                    <option value="">未绑定场景资产</option>
                    {locationAssets.map((loc) => (
                      <option key={loc.id} value={loc.id}>
                        {loc.code} · {loc.name}（{loc.status}）
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">内外景</label>
                  <select
                    value={activeScene.intExt}
                    onChange={(e) =>
                      onUpdateScene(episode.id, activeScene.id, {
                        intExt: e.target.value as Scene['intExt'],
                      })
                    }
                    className="w-full h-8 px-2 text-[12px] bg-white border border-zinc-200 rounded-md"
                  >
                    <option value="内景">内景</option>
                    <option value="外景">外景</option>
                    <option value="内外景">内外景</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">时间</label>
                  <input
                    type="text"
                    value={activeScene.timeOfDay}
                    onChange={(e) =>
                      onUpdateScene(episode.id, activeScene.id, { timeOfDay: e.target.value })
                    }
                    className="w-full h-8 px-2.5 text-[12px] border border-zinc-200 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">天气</label>
                  <input
                    type="text"
                    value={activeScene.weather}
                    onChange={(e) =>
                      onUpdateScene(episode.id, activeScene.id, { weather: e.target.value })
                    }
                    className="w-full h-8 px-2.5 text-[12px] border border-zinc-200 rounded-md"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">光线执行说明</label>
                  <textarea
                    rows={2}
                    value={activeScene.lightingNote}
                    onChange={(e) =>
                      onUpdateScene(episode.id, activeScene.id, { lightingNote: e.target.value })
                    }
                    className="w-full p-2 text-[12px] border border-zinc-200 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">空间方位布局</label>
                  <textarea
                    rows={2}
                    value={activeScene.spatialLayout}
                    onChange={(e) =>
                      onUpdateScene(episode.id, activeScene.id, { spatialLayout: e.target.value })
                    }
                    className="w-full p-2 text-[12px] border border-zinc-200 rounded-md"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                  场级声明变奏（如本场光影/节奏有意偏离视觉宪法，必须在此显式声明以免被 QA 判为漂移）
                </label>
                <input
                  type="text"
                  value={activeScene.declaredVariation ?? ''}
                  onChange={(e) =>
                    onUpdateScene(episode.id, activeScene.id, { declaredVariation: e.target.value })
                  }
                  placeholder="留空表示严格遵循视觉宪法；如需戏剧反差请写明理由"
                  className="w-full h-9 px-3 text-[12px] border border-zinc-200 rounded-md"
                />
              </div>

              {sceneSchemaFields.length > 0 && (
                <div className="grid grid-cols-1 gap-2 pt-2 border-t border-zinc-100">
                  {sceneSchemaFields.map((f) => (
                    <div key={f.key}>
                      <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                        {f.label}（卡带场级字段）
                      </label>
                      <input
                        type="text"
                        value={activeScene.typeExtensions?.[f.key] ?? ''}
                        onChange={(e) =>
                          onUpdateScene(episode.id, activeScene.id, {
                            typeExtensions: {
                              ...(activeScene.typeExtensions ?? {}),
                              [f.key]: e.target.value,
                            },
                          })
                        }
                        placeholder={f.placeholder}
                        className="w-full h-8 px-2.5 text-[12px] border border-zinc-200 rounded-md"
                      />
                    </div>
                  ))}
                </div>
              )}

              {episode.settled && (
                <div className="text-[11px] text-emerald-700 flex items-center gap-1.5 pt-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  本集已于 {episode.settledAt?.slice(0, 19).replace('T', ' ')} 杀青落盘并向记忆账本推送结尾状态提案。
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
