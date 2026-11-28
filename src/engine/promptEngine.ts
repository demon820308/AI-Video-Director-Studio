import type { Asset, Project, PromptVersion, Shot } from '../types/studio';

export interface PromptCompletenessItem {
  key: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface PromptCompletenessReport {
  passedCount: number;
  totalCount: number;
  items: PromptCompletenessItem[];
}

export interface PromptDiffLine {
  type: 'same' | 'added' | 'removed';
  text: string;
}

export function getActivePromptVersion(shot: Shot): PromptVersion | undefined {
  return (
    shot.promptVersions.find((v) => v.version === shot.activePromptVersion) ??
    shot.promptVersions[shot.promptVersions.length - 1]
  );
}

export function getLinkedAssets(project: Project, shot: Shot): Asset[] {
  return shot.linkedAssetIds
    .map((id) => project.assets.find((a) => a.id === id))
    .filter((a): a is Asset => Boolean(a));
}

export function synthesizeMasterPrompt(project: Project, shot: Shot): {
  masterPrompt: string;
  negativeConstraints: string;
  continuityConstraints: string;
} {
  const scene = project.scenes.find((s) => s.id === shot.sceneId);
  const assets = getLinkedAssets(project, shot);

  const assetLines = assets.map((asset) => {
    const keyAttrs = Object.entries(asset.attributes)
      .filter(([, val]) => Boolean(val?.trim()))
      .slice(0, 3)
      .map(([k, v]) => `${k}：${v}`)
      .join('，');
    return `${asset.name}（${asset.code}，${keyAttrs || asset.summary}）`;
  });

  const parts = [
    `【景别与机位】${shot.shotScale}，${shot.cameraPosition}，${shot.cameraAngle}，运镜方式：${shot.cameraMovement}。`,
    `【场景与空间】${scene ? `${scene.title}（${scene.intExt} · ${scene.timeOfDay} · ${scene.weather}）` : '待关联场景'}；空间关系：${shot.spatialRelation}；构图与主体位置：${shot.composition}，${shot.subjectPlacement}。`,
    `【人物动作与表演】${shot.action}；表演细节：${shot.performance}；情绪基调：${shot.emotion}；视线方向：${shot.eyelineDirection}。`,
    assetLines.length > 0 ? `【锁定视觉资产】${assetLines.join('；')}。` : '',
    `【光影与电影摄影】光线设计：${shot.lighting}；色彩基调：${shot.colorPalette}；视觉风格：${shot.visualStyle || project.visualStyle}；画幅：${project.aspectRatio}。`,
  ].filter(Boolean);

  const negativeConstraints =
    '禁止人物面部特征漂移、禁止服装款式与颜色突变、禁止现代数码过锐与塑料磨皮质感、禁止无故镜头抖动、禁止画面出现乱码文字或畸形手部。';

  const continuityConstraints = [
    `轴线约束：${shot.axisSide}，视线保持${shot.eyelineDirection}`,
    shot.continuityNotes ? `衔接备注：${shot.continuityNotes}` : '',
    project.bible.continuityRules ? `全片规则：${project.bible.continuityRules}` : '',
  ]
    .filter(Boolean)
    .join('；');

  return {
    masterPrompt: parts.join('\n'),
    negativeConstraints,
    continuityConstraints,
  };
}

export function evaluatePromptCompleteness(
  shot: Shot,
  promptVersion?: PromptVersion
): PromptCompletenessReport {
  const text = promptVersion?.masterPrompt ?? '';
  const neg = promptVersion?.negativeConstraints ?? '';
  const cont = promptVersion?.continuityConstraints ?? '';

  const items: PromptCompletenessItem[] = [
    {
      key: 'subject_action',
      label: '主体动作与表演描述',
      passed: text.length >= 25 && Boolean(shot.action.trim()),
      detail: shot.action.trim() ? '已包含明确主体动作' : '缺少主体动作描述',
    },
    {
      key: 'camera_motion',
      label: '景别、机位与运镜语义',
      passed:
        /(EWS|WS|MS|MCU|CU|ECU|特写|中景|全景|远景|推轨|拉轨|固定|跟拍|摇镜|机位)/i.test(text),
      detail: '需在 Prompt 中明确景别与镜头运动方式',
    },
    {
      key: 'lighting_color',
      label: '光线色温与视觉风格',
      passed: /(光|灯|色温|阴影|色彩|暗部|冷|暖|胶片|风格)/.test(text),
      detail: '需包含光线方向、色温或画面影调约束',
    },
    {
      key: 'asset_links',
      label: '参考资产引用完整性',
      passed: shot.linkedAssetIds.length > 0,
      detail:
        shot.linkedAssetIds.length > 0
          ? `已关联 ${shot.linkedAssetIds.length} 项结构化资产`
          : '尚未关联任何角色/场景/道具资产',
    },
    {
      key: 'negative_constraints',
      label: '负面约束条件',
      passed: neg.trim().length >= 8,
      detail: neg.trim().length >= 8 ? '已定义防漂移与画质负面约束' : '缺少负面约束',
    },
    {
      key: 'continuity_anchor',
      label: '轴线与连续性约束',
      passed: cont.trim().length >= 8,
      detail: cont.trim().length >= 8 ? '已包含连续性与轴线锁定条件' : '缺少连续性约束说明',
    },
  ];

  return {
    passedCount: items.filter((i) => i.passed).length,
    totalCount: items.length,
    items,
  };
}

export function computePromptDiff(oldText: string, newText: string): PromptDiffLine[] {
  const oldLines = oldText.split('\n');
  const newLines = newText.split('\n');
  const result: PromptDiffLine[] = [];

  const maxLen = Math.max(oldLines.length, newLines.length);
  for (let i = 0; i < maxLen; i += 1) {
    const a = oldLines[i];
    const b = newLines[i];
    if (a === b && a !== undefined) {
      result.push({ type: 'same', text: a });
    } else {
      if (a !== undefined) {
        result.push({ type: 'removed', text: a });
      }
      if (b !== undefined) {
        result.push({ type: 'added', text: b });
      }
    }
  }

  return result;
}
