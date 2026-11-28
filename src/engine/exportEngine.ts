import { PRODUCTION_STAGES, type Project } from '../types/studio';
import { getActivePromptVersion } from './promptEngine';
import { getProviderAdapter } from '../providers/providerRegistry';
import { QA_CATEGORY_LABELS } from './qaEngine';

export function exportProjectToMarkdown(project: Project, providerId = 'universal'): string {
  const stageMeta = PRODUCTION_STAGES.find((s) => s.id === project.stage);
  const adapter = getProviderAdapter(providerId);

  const lines: string[] = [
    `# ${project.title}${project.englishTitle ? ` (${project.englishTitle})` : ''}`,
    ``,
    `> 导出自 AI Video Director Studio · 模型无关制作资料包`,
    `> 适配视图：${adapter.config.name} · 导出时间：${new Date().toISOString()}`,
    ``,
    `## 1. 项目总览与规格`,
    `- **类型**：${project.genre}`,
    `- **目标时长**：${project.targetDurationSec} 秒`,
    `- **画幅比例**：${project.aspectRatio}`,
    `- **视觉风格**：${project.visualStyle}`,
    `- **项目状态**：${project.status}（当前阶段：${stageMeta?.label ?? project.stage}）`,
    `- **故事梗概**：${project.synopsis}`,
    ``,
    `## 2. Project Bible 核心创作规范`,
    `- **核心主题**：${project.bible.coreTheme}`,
    `- **影调与节奏**：${project.bible.toneAndPacing}`,
    `- **视觉语法**：${project.bible.visualGrammar}`,
    `- **色彩脚本**：${project.bible.colorScript}`,
    `- **光线规则**：${project.bible.lightingRules}`,
    `- **摄影机规则**：${project.bible.cameraRules}`,
    `- **连续性规范**：${project.bible.continuityRules}`,
    ``,
    `### 关键创作决策`,
    ...project.bible.keyDecisions.map(
      (d) => `- [${d.status}] **${d.topic}**：${d.decision}（依据：${d.rationale}）`
    ),
    ``,
    `## 3. 锁定资产清单（${project.assets.length} 项）`,
    ...project.assets.flatMap((asset) => [
      `### ${asset.code} · ${asset.name}（${asset.type} · v${asset.version} · ${asset.status}）`,
      `- 简介：${asset.summary}`,
      `- 标签：${asset.tags.join(' / ') || '无'}`,
      ...Object.entries(asset.attributes).map(([k, v]) => `- ${k}：${v}`),
      ``,
    ]),
    `## 4. 场景拆解表（${project.scenes.length} 场）`,
    ...project.scenes.flatMap((scene) => [
      `### ${scene.id} · ${scene.title}（${scene.intExt} · ${scene.timeOfDay} · ${scene.weather}）`,
      `- 戏剧目标：${scene.dramaticGoal}`,
      `- 空间布局：${scene.spatialLayout}`,
      `- 光线备注：${scene.lightingNote}`,
      `- 剧本片段：${scene.scriptSegment}`,
      ``,
    ]),
    `## 5. 分镜规格与视频 Prompt 包（${project.shots.length} 镜）`,
    ...project.shots.flatMap((shot) => {
      const pv = getActivePromptVersion(shot);
      const adapted = adapter.adaptPrompt({
        project,
        shot,
        masterPrompt: pv?.masterPrompt ?? '',
        negativeConstraints: pv?.negativeConstraints ?? '',
        continuityConstraints: pv?.continuityConstraints ?? '',
      });
      const linkedNames = shot.linkedAssetIds
        .map((id) => project.assets.find((a) => a.id === id))
        .filter(Boolean)
        .map((a) => `${a!.code} ${a!.name}`)
        .join('、');

      return [
        `### ${shot.code} · ${shot.title}（场景 ${shot.sceneId} · ${shot.shotScale} · ${shot.durationSec}s · ${shot.status}）`,
        `- 叙事目的：${shot.narrativePurpose}`,
        `- 机位与运镜：${shot.cameraPosition} / ${shot.cameraAngle} / ${shot.cameraMovement}`,
        `- 构图与表演：${shot.composition}；${shot.action}（情绪：${shot.emotion}）`,
        `- 轴线与视线：${shot.axisSide} / ${shot.eyelineDirection}`,
        `- 剪辑入出点：${shot.inPoint} → ${shot.outPoint}（${shot.editTransition}）`,
        `- 关联资产：${linkedNames || '无'}`,
        ``,
        `**Prompt（v${pv?.version ?? 1} · ${adapter.config.name}）**`,
        '```text',
        adapted.adaptedPrompt,
        '```',
        `- **负面约束**：${adapted.adaptedNegative || '无'}`,
        ``,
      ];
    }),
    `## 6. 制作 QA 审查摘要`,
    project.qaIssues.filter((i) => i.status === 'open').length === 0
      ? '- 所有 QA 检查项均已通过或人工确认。'
      : project.qaIssues
          .filter((i) => i.status === 'open')
          .map(
            (i) =>
              `- [${i.severity.toUpperCase()}] (${QA_CATEGORY_LABELS[i.category]}) **${i.title}** — ${i.evidence} 建议：${i.suggestedFix}`
          )
          .join('\n'),
  ];

  return lines.join('\n');
}

export function exportProjectToJSON(project: Project): string {
  return JSON.stringify(
    {
      schemaVersion: '1.0.0',
      exportedAt: new Date().toISOString(),
      product: 'AI Video Director Studio',
      project,
    },
    null,
    2
  );
}

export function parseImportedProjectJSON(raw: string): {
  ok: true;
  project: Project;
} | {
  ok: false;
  error: string;
} {
  try {
    const parsed = JSON.parse(raw);
    const candidate = parsed?.project ?? parsed;
    if (
      !candidate ||
      typeof candidate.id !== 'string' ||
      typeof candidate.title !== 'string' ||
      !Array.isArray(candidate.assets) ||
      !Array.isArray(candidate.scenes) ||
      !Array.isArray(candidate.shots) ||
      !candidate.bible
    ) {
      return {
        ok: false,
        error: 'JSON 结构不符合 AI Video Director Studio 项目规范（缺少 title / bible / assets / scenes / shots）。',
      };
    }
    return { ok: true, project: candidate as Project };
  } catch {
    return { ok: false, error: '无法解析 JSON 文件，请确认格式正确。' };
  }
}
