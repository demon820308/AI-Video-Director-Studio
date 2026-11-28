import { useRef, useState } from 'react';
import { FileText, Trash2, Upload, X } from 'lucide-react';
import type { Project } from '../types/studio';
import { runProductionQA } from '../engine/qaEngine';
import {
  parseScenesFromScriptDraft,
  readUploadedScriptFile,
  summarizeScriptSynopsis,
} from '../engine/studioGeneration';

interface NewProjectModalProps {
  open: boolean;
  onClose: () => void;
  onCreate: (project: Project) => void;
}

export function NewProjectModal({ open, onClose, onCreate }: NewProjectModalProps) {
  const [title, setTitle] = useState('');
  const [englishTitle, setEnglishTitle] = useState('');
  const [genre, setGenre] = useState('科幻悬疑短片');
  const [aspectRatio, setAspectRatio] = useState<Project['aspectRatio']>('2.39:1');
  const [targetDurationSec, setTargetDurationSec] = useState(120);
  const [maxClipDurationSec, setMaxClipDurationSec] = useState(8);
  const [visualStyle, setVisualStyle] = useState('35mm 自然写实电影质感，克制低饱和影调');
  const [synopsis, setSynopsis] = useState('');
  const [scriptDraft, setScriptDraft] = useState('');
  const [scriptFileName, setScriptFileName] = useState('');
  const [showScriptEditor, setShowScriptEditor] = useState(false);
  const [error, setError] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  if (!open) return null;

  const handleScriptFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const parsed = await readUploadedScriptFile(file);
      setScriptDraft(parsed.content);
      setScriptFileName(file.name);
      setShowScriptEditor(true);
      if (!title.trim() && parsed.title) {
        setTitle(parsed.title);
      }
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取剧本文件失败。');
    }
  };

  const handleClearScript = () => {
    setScriptDraft('');
    setScriptFileName('');
    setShowScriptEditor(false);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanScript = scriptDraft.trim();
    const effectiveSynopsis = synopsis.trim() || (cleanScript ? summarizeScriptSynopsis(cleanScript) : '');
    if (!title.trim()) {
      setError('请填写项目名称后再创建。');
      return;
    }
    if (!effectiveSynopsis && !cleanScript) {
      setError('请上传自有剧本，或填写核心创意与故事梗概（让 AI 自由发挥）。');
      return;
    }
    setError('');

    const now = new Date().toISOString();
    const lightingInit = '遵循自然光源方向动机，保持同场光线色温统一。';
    const initialScenes = cleanScript
      ? parseScenesFromScriptDraft(cleanScript, '遵循 Project Bible 初始光线规则')
      : [
          {
            id: 'SC-01',
            order: 1,
            title: '开场主场景',
            locationAssetId: '',
            intExt: '内景' as const,
            timeOfDay: '夜',
            weather: '待定',
            lightingNote: '遵循 Project Bible 初始光线规则',
            dramaticGoal: '建立主角处境与开场悬念。',
            spatialLayout: '待在资产与分镜阶段细化空间方位。',
            scriptSegment: effectiveSynopsis,
            referencedAssetIds: [],
          },
        ];

    const newProject: Project = {
      id: `proj-${Date.now().toString(36)}`,
      title: title.trim(),
      englishTitle: englishTitle.trim(),
      synopsis: effectiveSynopsis,
      genre: genre.trim() || '创意短片',
      targetDurationSec: Number(targetDurationSec) || 120,
      maxClipDurationSec: Math.min(30, Math.max(2, Number(maxClipDurationSec) || 8)),
      aspectRatio,
      visualStyle: visualStyle.trim() || '自然电影感',
      status: '构思中',
      stage: cleanScript && initialScenes.length > 1 ? 'scene_breakdown' : 'brief_clarification',
      createdAt: now,
      updatedAt: now,
      bible: {
        coreTheme: '待与导演 Skill 共同提炼核心主题。',
        toneAndPacing: '节奏清晰，优先保证叙事可读性与画面稳定性。',
        visualGrammar: '建立清晰的远-中-近景别阶梯，控制单镜运镜复杂度。',
        colorScript: '主色调与辅助高光色待在视觉参考资产中锁定。',
        lightingRules: lightingInit,
        cameraRules: '优先稳定定焦视角，单镜执行单一核心运镜。',
        continuityRules: '严格保持主角服装款式、道具持有状态与 180° 轴线一致。',
        keyDecisions: [
          {
            id: `dec-${Date.now().toString(36)}`,
            topic: '首版视觉基调与核心场景确认',
            decision: `暂定画幅 ${aspectRatio}，风格：${visualStyle.trim() || '自然写实'}`,
            rationale: '立项初始设定，进入资产建档前需导演二次确认。',
            status: '待决策',
            owner: '创作者',
            updatedAt: now,
          },
        ],
      },
      story: {
        logline: effectiveSynopsis,
        synopsis: effectiveSynopsis,
        themeStatement: '待进一步展开人物动机与核心情感冲突。',
        relations: [],
        beats: [
          {
            id: `beat-${Date.now().toString(36)}-1`,
            act: '第一幕',
            title: '开场与触发事件',
            summary: '建立世界观与主角初始困境。',
          },
        ],
        scriptDraft: cleanScript,
      },
      assets: [],
      scenes: initialScenes,
      shots: [],
      qaIssues: [],
      skillHistory: [],
      mockJobs: [],
      activityLog: [
        {
          id: `act-${Date.now().toString(36)}`,
          timestamp: now,
          actor: '创作者',
          category: 'project',
          summary: cleanScript
            ? `建立新视频项目《${title.trim()}》并导入自有剧本（预拆 ${initialScenes.length} 场）。`
            : `建立新视频项目《${title.trim()}》（画幅 ${aspectRatio}，目标 ${targetDurationSec}s）。`,
        },
      ],
    };

    newProject.qaIssues = runProductionQA(newProject);
    onCreate(newProject);

    setTitle('');
    setEnglishTitle('');
    setSynopsis('');
    setScriptDraft('');
    setScriptFileName('');
    setShowScriptEditor(false);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#111827]/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-project-modal-title"
    >
      <div className="w-full max-w-xl rounded-lg border border-[#E2E8F0] bg-white shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#ECEEF2]">
          <h2 id="new-project-modal-title" className="text-base font-bold text-[#111827]">
            创建新 AI 视频项目
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭新建项目窗口"
            className="p-1.5 text-[#64748B] hover:text-[#111827] rounded-md"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="np-title" className="block text-xs font-medium text-[#475569] mb-1">
                项目名称 *
              </label>
              <input
                id="np-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：深海信号站"
                className="w-full rounded-md border border-[#DCE1E8] px-3 py-2 text-[13px] focus:border-[#18181B] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="np-en-title" className="block text-xs font-medium text-[#475569] mb-1">
                英文副标题（可选）
              </label>
              <input
                id="np-en-title"
                type="text"
                value={englishTitle}
                onChange={(e) => setEnglishTitle(e.target.value)}
                placeholder="例如：Deep Sea Relay"
                className="w-full rounded-md border border-[#DCE1E8] px-3 py-2 text-[13px] focus:border-[#18181B] focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label htmlFor="np-genre" className="block text-xs font-medium text-[#475569] mb-1">
                影片类型
              </label>
              <input
                id="np-genre"
                type="text"
                value={genre}
                onChange={(e) => setGenre(e.target.value)}
                className="w-full rounded-md border border-[#DCE1E8] px-3 py-2 text-[13px] focus:border-[#18181B] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="np-aspect" className="block text-xs font-medium text-[#475569] mb-1">
                画幅比例
              </label>
              <select
                id="np-aspect"
                value={aspectRatio}
                onChange={(e) => setAspectRatio(e.target.value as Project['aspectRatio'])}
                className="w-full rounded-md border border-[#DCE1E8] bg-white px-3 py-2 text-[13px] focus:border-[#18181B] focus:outline-none"
              >
                <option value="2.39:1">2.39:1 宽银幕</option>
                <option value="16:9">16:9 标准横屏</option>
                <option value="9:16">9:16 竖屏短剧</option>
                <option value="4:3">4:3 复古学院比</option>
              </select>
            </div>
            <div>
              <label htmlFor="np-duration" className="block text-xs font-medium text-[#475569] mb-1">
                目标总长（秒）
              </label>
              <input
                id="np-duration"
                type="number"
                min={15}
                max={3600}
                value={targetDurationSec}
                onChange={(e) => setTargetDurationSec(Number(e.target.value))}
                className="w-full rounded-md border border-[#DCE1E8] px-3 py-2 text-[13px] font-mono focus:border-[#18181B] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="np-max-clip" className="block text-xs font-medium text-[#475569] mb-1">
                单镜最长（秒）
              </label>
              <input
                id="np-max-clip"
                type="number"
                min={2}
                max={30}
                value={maxClipDurationSec}
                onChange={(e) => setMaxClipDurationSec(Number(e.target.value))}
                className="w-full rounded-md border border-[#DCE1E8] px-3 py-2 text-[13px] font-mono focus:border-[#18181B] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label htmlFor="np-style" className="block text-xs font-medium text-[#475569] mb-1">
              视觉与摄影风格基准
            </label>
            <input
              id="np-style"
              type="text"
              value={visualStyle}
              onChange={(e) => setVisualStyle(e.target.value)}
              className="w-full rounded-md border border-[#DCE1E8] px-3 py-2 text-[13px] focus:border-[#18181B] focus:outline-none"
            />
          </div>

          <div className="rounded-md border border-[#E2E8F0] bg-[#FAFBFD] p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[#111827]">
                <FileText className="h-3.5 w-3.5 text-[#C2410C]" />
                <span>上传自有剧本（可选 · 支持 .txt / .md / .fountain）</span>
              </div>
              <div className="flex items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".txt,.md,.markdown,.fountain,.srt,.csv,text/plain,text/markdown"
                  onChange={(e) => void handleScriptFileChange(e)}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#DCE1E8] bg-white text-xs font-medium text-[#111827] hover:bg-[#F8FAFC]"
                >
                  <Upload className="h-3 w-3" />
                  <span>选择剧本文件</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowScriptEditor((v) => !v)}
                  className="px-2.5 py-1 rounded border border-[#DCE1E8] bg-white text-xs text-[#475569] hover:text-[#111827]"
                >
                  {showScriptEditor ? '收起文本框' : '直接粘贴剧本'}
                </button>
                {scriptDraft.trim() && (
                  <button
                    type="button"
                    onClick={handleClearScript}
                    aria-label="清空已上传剧本"
                    className="p-1 rounded text-[#64748B] hover:text-[#DC2626]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            {scriptDraft.trim() ? (
              <p className="text-[11px] text-[#16A34A]">
                已载入剧本{scriptFileName ? `《${scriptFileName}》` : ''}（{scriptDraft.trim().length} 字）· 后续拆场将严守原剧本内容，不乱改剧情。
              </p>
            ) : (
              <p className="text-[11px] text-[#64748B]">
                不上传剧本时，只需填写下方「核心创意与故事梗概」，AI 将围绕你的创意自由发挥编写剧情。
              </p>
            )}

            {showScriptEditor && (
              <textarea
                id="np-script-draft"
                rows={5}
                value={scriptDraft}
                onChange={(e) => setScriptDraft(e.target.value)}
                placeholder="在此粘贴完整剧本或分场剧本（如含「第1场 / SC-01 / INT.」等标题会自动预拆场次）..."
                className="w-full rounded-md border border-[#DCE1E8] bg-white px-3 py-2 text-xs text-[#111827] leading-relaxed focus:border-[#18181B] focus:outline-none"
              />
            )}
          </div>

          <div>
            <label htmlFor="np-synopsis" className="block text-xs font-medium text-[#475569] mb-1">
              核心创意与故事梗概 {scriptDraft.trim() ? '（已上传剧本，选填）' : '*'}
            </label>
            <textarea
              id="np-synopsis"
              rows={3}
              value={synopsis}
              onChange={(e) => setSynopsis(e.target.value)}
              placeholder={
                scriptDraft.trim()
                  ? '可选补充一句核心看点；留空则自动从上传剧本提取摘要...'
                  : '简述主角、核心冲突、时空背景与你想传达的情绪（未上传剧本时 AI 将据此自由发挥）...'
              }
              className="w-full rounded-md border border-[#DCE1E8] px-3 py-2 text-[13px] focus:border-[#18181B] focus:outline-none"
            />
          </div>

          {error && (
            <p role="alert" className="text-xs font-medium text-[#DC2626]">
              {error}
            </p>
          )}

          <div className="pt-2 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#475569] hover:bg-[#F8FAFC]"
            >
              取消
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-md bg-[#18181B] text-xs font-medium text-white hover:bg-[#27272A]"
            >
              建立项目并进入总览
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
