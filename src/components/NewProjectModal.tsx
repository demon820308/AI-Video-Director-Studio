import { useState } from 'react';
import { X } from 'lucide-react';
import type { Project } from '../types/studio';
import { runProductionQA } from '../engine/qaEngine';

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
  const [visualStyle, setVisualStyle] = useState('35mm 自然写实电影质感，克制低饱和影调');
  const [synopsis, setSynopsis] = useState('');
  const [error, setError] = useState('');

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('请填写项目名称后再创建。');
      return;
    }
    if (!synopsis.trim()) {
      setError('请填写核心创意或故事梗概，便于后续导演 Skill 拆场分析。');
      return;
    }
    setError('');

    const now = new Date().toISOString();
    const newProject: Project = {
      id: `proj-${Date.now().toString(36)}`,
      title: title.trim(),
      englishTitle: englishTitle.trim(),
      synopsis: synopsis.trim(),
      genre: genre.trim() || '创意短片',
      targetDurationSec: Number(targetDurationSec) || 120,
      aspectRatio,
      visualStyle: visualStyle.trim() || '自然电影感',
      status: '构思中',
      stage: 'brief_clarification',
      createdAt: now,
      updatedAt: now,
      bible: {
        coreTheme: '待与导演 Skill 共同提炼核心主题。',
        toneAndPacing: '节奏清晰，优先保证叙事可读性与画面稳定性。',
        visualGrammar: '建立清晰的远-中-近景别阶梯，控制单镜运镜复杂度。',
        colorScript: '主色调与辅助高光色待在视觉参考资产中锁定。',
        lightingRules: '遵循自然光源方向动机，保持同场光线色温统一。',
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
        logline: synopsis.trim(),
        synopsis: synopsis.trim(),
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
        scriptDraft: `SC-01 · 开场场景\n${synopsis.trim()}`,
      },
      assets: [],
      scenes: [
        {
          id: 'SC-01',
          order: 1,
          title: '开场主场景',
          locationAssetId: '',
          intExt: '内景',
          timeOfDay: '夜',
          weather: '待定',
          lightingNote: '遵循 Project Bible 初始光线规则',
          dramaticGoal: '建立主角处境与开场悬念。',
          spatialLayout: '待在资产与分镜阶段细化空间方位。',
          scriptSegment: synopsis.trim(),
          referencedAssetIds: [],
        },
      ],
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
          summary: `建立新视频项目《${title.trim()}》（画幅 ${aspectRatio}，目标 ${targetDurationSec}s）。`,
        },
      ],
    };

    newProject.qaIssues = runProductionQA(newProject);
    onCreate(newProject);

    setTitle('');
    setEnglishTitle('');
    setSynopsis('');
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

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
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
                目标时长（秒）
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

          <div>
            <label htmlFor="np-synopsis" className="block text-xs font-medium text-[#475569] mb-1">
              核心创意与故事梗概 *
            </label>
            <textarea
              id="np-synopsis"
              rows={3}
              value={synopsis}
              onChange={(e) => setSynopsis(e.target.value)}
              placeholder="简述主角、核心冲突、时空背景与你想传达的情绪..."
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
