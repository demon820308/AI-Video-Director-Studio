import { useRef, useState } from 'react';
import { Plus, Trash2, Sparkles, ArrowUpRight, Cpu, Upload, FileText } from 'lucide-react';
import type { Project, Scene, SkillId } from '../types/studio';
import {
  hasUploadedScriptDraft,
  parseScenesFromScriptDraft,
  readUploadedScriptFile,
} from '../engine/studioGeneration';

interface StoryScenesWorkspaceProps {
  project: Project;
  genBusy?: boolean;
  onGenerateStoryScenes?: () => void;
  onUpdateProject: (updater: (prev: Project) => Project, logSummary?: string) => void;
  onRunSkill: (skillId: SkillId, useGemini: boolean) => void;
  onJumpToSceneShots: (sceneId: string) => void;
}

export function StoryScenesWorkspace({
  project,
  genBusy = false,
  onGenerateStoryScenes,
  onUpdateProject,
  onRunSkill,
  onJumpToSceneShots,
}: StoryScenesWorkspaceProps) {
  const [selectedSceneId, setSelectedSceneId] = useState<string>(project.scenes[0]?.id ?? '');
  const [addingScene, setAddingScene] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newTime, setNewTime] = useState('午夜 00:22');
  const [newGoal, setNewGoal] = useState('');
  const [sceneErr, setSceneErr] = useState('');
  const [scriptOpen, setScriptOpen] = useState(() => hasUploadedScriptDraft(project));
  const scriptInputRef = useRef<HTMLInputElement | null>(null);
  const usingUploadedScript = hasUploadedScriptDraft(project);

  const handleImportScriptFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const parsed = await readUploadedScriptFile(file);
      const preSplit = parseScenesFromScriptDraft(parsed.content, project.bible.lightingRules);
      onUpdateProject(
        (prev) => ({
          ...prev,
          story: { ...prev.story, scriptDraft: parsed.content },
          scenes: prev.shots.length === 0 && preSplit.length > 0 ? preSplit : prev.scenes,
        }),
        `导入自有剧本《${file.name}》（${parsed.content.length} 字）`
      );
      if (preSplit[0]) setSelectedSceneId(preSplit[0].id);
      setScriptOpen(true);
      setSceneErr('');
    } catch (err) {
      setSceneErr(err instanceof Error ? err.message : '导入剧本文件失败。');
    }
  };

  const activeScene =
    project.scenes.find((s) => s.id === selectedSceneId) ?? project.scenes[0] ?? null;

  const locationAssets = project.assets.filter((a) => a.type === 'location');

  const handleAddScene = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) {
      setSceneErr('请填写场景标题。');
      return;
    }
    setSceneErr('');
    const nextNum = project.scenes.length + 1;
    const stableId = `SC-${String(nextNum).padStart(2, '0')}`;
    const created: Scene = {
      id: stableId,
      order: nextNum,
      title: newTitle.trim(),
      locationAssetId: locationAssets[0]?.id ?? '',
      intExt: '外景',
      timeOfDay: newTime.trim() || '夜',
      weather: '雨夜',
      lightingNote: project.bible.lightingRules,
      dramaticGoal: newGoal.trim() || '推进核心冲突并衔接下一场。',
      spatialLayout: '待补充空间布局与机位方位。',
      scriptSegment: '',
      referencedAssetIds: locationAssets[0] ? [locationAssets[0].id] : [],
    };
    onUpdateProject(
      (prev) => ({ ...prev, scenes: [...prev.scenes, created] }),
      `新增稳定场景 ${created.id} · ${created.title}`
    );
    setSelectedSceneId(created.id);
    setAddingScene(false);
    setNewTitle('');
    setNewGoal('');
  };

  const updateActiveScene = (patch: Partial<Scene>, log?: string) => {
    if (!activeScene) return;
    onUpdateProject(
      (prev) => ({
        ...prev,
        scenes: prev.scenes.map((sc) => (sc.id === activeScene.id ? { ...sc, ...patch } : sc)),
      }),
      log
    );
  };

  const handleDeleteScene = (sceneId: string) => {
    onUpdateProject(
      (prev) => ({
        ...prev,
        scenes: prev.scenes.filter((s) => s.id !== sceneId),
      }),
      `删除场景 ${sceneId}`
    );
    setSelectedSceneId(project.scenes.find((s) => s.id !== sceneId)?.id ?? '');
  };

  return (
    <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-7 space-y-7">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#111827]">故事与场景工作台</h1>
          <p className="text-sm text-[#64748B] mt-1">
            管理故事梗概、三幕戏剧结构、人物关系与拥有稳定 ID（SC-01 等）的结构化场次表。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <input
            ref={scriptInputRef}
            type="file"
            accept=".txt,.md,.markdown,.fountain,.srt,.csv,text/plain,text/markdown"
            onChange={(e) => void handleImportScriptFile(e)}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => scriptInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-[#DCE1E8] bg-white text-[13px] font-medium text-[#111827] hover:bg-[#F8FAFC] whitespace-nowrap"
          >
            <Upload className="h-3.5 w-3.5 text-[#C2410C]" />
            <span>上传剧本 (.txt / .md)</span>
          </button>
          {onGenerateStoryScenes && (
            <button
              type="button"
              disabled={genBusy}
              onClick={onGenerateStoryScenes}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-[#DCE1E8] bg-white text-[13px] font-medium text-[#111827] hover:bg-[#F8FAFC] disabled:opacity-50 whitespace-nowrap"
            >
              <Sparkles className="h-3.5 w-3.5 text-[#C2410C]" />
              <span>
                {genBusy
                  ? 'AI 拆场中...'
                  : usingUploadedScript
                  ? 'AI 按原剧本拆场'
                  : 'AI 自由扩写并拆场'}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onRunSkill('director', true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-[#DCE1E8] bg-white text-[13px] font-medium text-[#475569] hover:text-[#111827] hover:bg-[#F8FAFC] whitespace-nowrap"
          >
            <Cpu className="h-3.5 w-3.5" />
            <span>AI 导演审查</span>
          </button>
          <button
            type="button"
            onClick={() => setAddingScene((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#18181B] text-[13px] font-medium text-white hover:bg-[#27272A] whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新增场景</span>
          </button>
        </div>
      </div>

      {/* Story Architecture & Three-Act Beats */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-[#111827]">故事结构、主题与人物张力</h2>
            <span
              className={`px-2 py-0.5 rounded text-[11px] font-medium ${
                usingUploadedScript
                  ? 'bg-[#F0FDF4] text-[#166534] border border-[#BBF7D0]'
                  : 'bg-[#FFF7ED] text-[#C2410C] border border-[#FED7AA]'
              }`}
            >
              {usingUploadedScript ? '自有剧本 · 忠实拆场模式' : '无剧本 · AI 自由发挥模式'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setScriptOpen((v) => !v)}
            className="inline-flex items-center gap-1 text-xs font-medium text-[#475569] hover:text-[#111827]"
          >
            <FileText className="h-3.5 w-3.5" />
            <span>{scriptOpen ? '收起自有剧本初稿' : '查看/粘贴自有剧本初稿'}</span>
          </button>
        </div>

        {sceneErr && <p className="text-xs text-[#DC2626]">{sceneErr}</p>}

        {scriptOpen && (
          <div className="rounded-md border border-[#E2E8F0] bg-[#FAFBFD] p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="story-script-draft" className="text-xs font-medium text-[#334155]">
                自有剧本全文（填写或上传后，AI 拆场将严格忠于此文本；清空则恢复 AI 按梗概自由发挥）
              </label>
              {project.story.scriptDraft.trim() && (
                <button
                  type="button"
                  onClick={() =>
                    onUpdateProject(
                      (prev) => ({ ...prev, story: { ...prev.story, scriptDraft: '' } }),
                      '清空自有剧本，切回 AI 自由发挥模式'
                    )
                  }
                  className="text-xs text-[#64748B] hover:text-[#DC2626]"
                >
                  清空剧本
                </button>
              )}
            </div>
            <textarea
              id="story-script-draft"
              rows={6}
              value={project.story.scriptDraft}
              onChange={(e) =>
                onUpdateProject((prev) => ({
                  ...prev,
                  story: { ...prev.story, scriptDraft: e.target.value },
                }))
              }
              placeholder="在此粘贴或上传完整剧本正文..."
              className="w-full rounded-md border border-[#DCE1E8] bg-white px-3 py-2 text-xs text-[#111827] leading-relaxed focus:border-[#18181B] focus:outline-none"
            />
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div>
            <label htmlFor="story-logline" className="block text-xs font-medium text-[#475569] mb-1">
              一句话梗概（Logline）
            </label>
            <textarea
              id="story-logline"
              rows={2}
              value={project.story.logline}
              onChange={(e) =>
                onUpdateProject((prev) => ({
                  ...prev,
                  story: { ...prev.story, logline: e.target.value },
                }))
              }
              className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-2 text-[13px] text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="story-theme" className="block text-xs font-medium text-[#475569] mb-1">
              主题陈述与人物动机
            </label>
            <textarea
              id="story-theme"
              rows={2}
              value={project.story.themeStatement}
              onChange={(e) =>
                onUpdateProject((prev) => ({
                  ...prev,
                  story: { ...prev.story, themeStatement: e.target.value },
                }))
              }
              className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-2 text-[13px] text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
            />
          </div>
        </div>

        {/* Three-Act Beats Strip */}
        <div className="pt-4 border-t border-[#ECEEF2]">
          <h3 className="text-xs font-semibold text-[#64748B] mb-3">三幕戏剧节拍表</h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {project.story.beats.map((beat) => (
              <div key={beat.id} className="p-4 rounded-md border border-[#E2E8F0] bg-[#FAFBFD]">
                <div className="text-xs font-semibold text-[#C2410C]">{beat.act}</div>
                <div className="text-sm font-bold text-[#111827] mt-1">{beat.title}</div>
                <p className="text-xs text-[#475569] mt-1.5 leading-relaxed">{beat.summary}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Add Scene Drawer */}
      {addingScene && (
        <form
          onSubmit={handleAddScene}
          className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-4"
        >
          <h2 className="text-sm font-semibold text-[#111827]">
            新增场景（自动分配稳定 ID：SC-{String(project.scenes.length + 1).padStart(2, '0')}）
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label htmlFor="new-scene-title" className="block text-xs font-medium text-[#475569] mb-1">
                场景标题
              </label>
              <input
                id="new-scene-title"
                type="text"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="例如：旧码头防波堤 · 黎明静默"
                className="w-full rounded-md border border-[#DCE1E8] px-3 py-2 text-[13px] focus:border-[#18181B] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="new-scene-time" className="block text-xs font-medium text-[#475569] mb-1">
                时间设定
              </label>
              <input
                id="new-scene-time"
                type="text"
                value={newTime}
                onChange={(e) => setNewTime(e.target.value)}
                className="w-full rounded-md border border-[#DCE1E8] px-3 py-2 text-[13px] focus:border-[#18181B] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="new-scene-goal" className="block text-xs font-medium text-[#475569] mb-1">
                戏剧目标
              </label>
              <input
                id="new-scene-goal"
                type="text"
                value={newGoal}
                onChange={(e) => setNewGoal(e.target.value)}
                placeholder="本场需要完成的叙事转折"
                className="w-full rounded-md border border-[#DCE1E8] px-3 py-2 text-[13px] focus:border-[#18181B] focus:outline-none"
              />
            </div>
          </div>
          {sceneErr && <p className="text-xs text-[#DC2626]">{sceneErr}</p>}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setAddingScene(false)}
              className="px-3.5 py-1.5 rounded-md border border-[#DCE1E8] text-xs font-medium text-[#475569]"
            >
              取消
            </button>
            <button
              type="submit"
              className="px-4 py-1.5 rounded-md bg-[#18181B] text-xs font-medium text-white"
            >
              创建场景
            </button>
          </div>
        </form>
      )}

      {/* Scene Breakdown Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-4 bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-[#ECEEF2] flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#111827]">场次目录（稳定 ID）</h2>
            <span className="text-xs text-[#64748B] font-mono tabular-nums">
              共 {project.scenes.length} 场
            </span>
          </div>
          <div className="divide-y divide-[#ECEEF2]">
            {project.scenes.map((scene) => {
              const shotCount = project.shots.filter((sh) => sh.sceneId === scene.id).length;
              const isSelected = activeScene?.id === scene.id;
              return (
                <button
                  key={scene.id}
                  type="button"
                  onClick={() => setSelectedSceneId(scene.id)}
                  className={`w-full text-left px-4 py-3.5 transition-colors ${
                    isSelected ? 'bg-[#F1F4F8]' : 'hover:bg-[#FAFBFD]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold text-[#C2410C]">
                      {scene.id}
                    </span>
                    <span className="text-[11px] text-[#64748B] tabular-nums">
                      {shotCount} 个镜头
                    </span>
                  </div>
                  <div className="text-[13px] font-semibold text-[#111827] mt-1">
                    {scene.title}
                  </div>
                  <div className="text-xs text-[#64748B] mt-1">
                    {scene.intExt} · {scene.timeOfDay} · {scene.weather}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-8 bg-white border border-[#E2E8F0] rounded-lg p-6">
          {!activeScene ? (
            <div className="py-12 text-center text-sm text-[#64748B]">请选择左侧场景进行编辑。</div>
          ) : (
            <div className="space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-[#ECEEF2]">
                <div>
                  <div className="font-mono text-xs font-semibold text-[#C2410C]">
                    稳定场景标识：{activeScene.id}
                  </div>
                  <h3 className="text-lg font-bold text-[#111827] mt-0.5">{activeScene.title}</h3>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onJumpToSceneShots(activeScene.id)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-[#DCE1E8] text-xs font-medium text-[#111827] hover:bg-[#F8FAFC]"
                  >
                    <span>查看本场分镜</span>
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteScene(activeScene.id)}
                    aria-label={`删除场景 ${activeScene.id}`}
                    className="p-1.5 rounded-md border border-[#DCE1E8] text-[#64748B] hover:text-[#DC2626]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label htmlFor="scene-intext" className="block text-xs font-medium text-[#475569] mb-1">
                    内外景
                  </label>
                  <select
                    id="scene-intext"
                    value={activeScene.intExt}
                    onChange={(e) =>
                      updateActiveScene({ intExt: e.target.value as Scene['intExt'] })
                    }
                    className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-1.5 text-[13px]"
                  >
                    <option value="内景">内景</option>
                    <option value="外景">外景</option>
                    <option value="内外景">内外景</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="scene-time" className="block text-xs font-medium text-[#475569] mb-1">
                    时间点
                  </label>
                  <input
                    id="scene-time"
                    type="text"
                    value={activeScene.timeOfDay}
                    onChange={(e) => updateActiveScene({ timeOfDay: e.target.value })}
                    className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-1.5 text-[13px]"
                  />
                </div>
                <div>
                  <label htmlFor="scene-location-asset" className="block text-xs font-medium text-[#475569] mb-1">
                    关联场景资产
                  </label>
                  <select
                    id="scene-location-asset"
                    value={activeScene.locationAssetId}
                    onChange={(e) => updateActiveScene({ locationAssetId: e.target.value })}
                    className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-1.5 text-[13px]"
                  >
                    <option value="">未绑定场景资产</option>
                    {locationAssets.map((loc) => (
                      <option key={loc.id} value={loc.id}>
                        {loc.code} · {loc.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="scene-goal" className="block text-xs font-medium text-[#475569] mb-1">
                    戏剧目标与叙事信息
                  </label>
                  <textarea
                    id="scene-goal"
                    rows={2}
                    value={activeScene.dramaticGoal}
                    onChange={(e) => updateActiveScene({ dramaticGoal: e.target.value })}
                    className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-2 text-[13px]"
                  />
                </div>
                <div>
                  <label htmlFor="scene-spatial" className="block text-xs font-medium text-[#475569] mb-1">
                    空间布局与方位基准
                  </label>
                  <textarea
                    id="scene-spatial"
                    rows={2}
                    value={activeScene.spatialLayout}
                    onChange={(e) => updateActiveScene({ spatialLayout: e.target.value })}
                    className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-2 text-[13px]"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="scene-lighting" className="block text-xs font-medium text-[#475569] mb-1">
                  场景光线规范（QA 自动与分镜核对）
                </label>
                <input
                  id="scene-lighting"
                  type="text"
                  value={activeScene.lightingNote}
                  onChange={(e) => updateActiveScene({ lightingNote: e.target.value })}
                  className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-1.5 text-[13px]"
                />
              </div>

              <div>
                <label htmlFor="scene-script" className="block text-xs font-medium text-[#475569] mb-1">
                  剧本段落
                </label>
                <textarea
                  id="scene-script"
                  rows={4}
                  value={activeScene.scriptSegment}
                  onChange={(e) => updateActiveScene({ scriptSegment: e.target.value })}
                  className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-2 text-[13px] leading-relaxed"
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
