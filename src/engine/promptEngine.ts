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

export function synthesizeAssetImagePrompt(project: Project, asset: Pick<Asset, 'name' | 'type' | 'summary' | 'attributes'>): string {
  const attrText = Object.entries(asset.attributes ?? {})
    .filter(([, val]) => Boolean(val?.trim()))
    .map(([k, v]) => `${k}：${v.trim()}`)
    .join('，');

  const framingByType: Record<Asset['type'], string> = {
    character: '一整张 16:9 宽幅真人棚拍照片，同一真人连续三次站立在同一片地面上、背靠同一面完整连续的平直中性灰（#8a8a8a）幕布，采用柔和定向侧光塑造立体服装纹理。最左侧为平视正脸近景证件式肖像，头正不歪、正对镜头、头发静止对称、神情中性，作为全图唯一清晰可读的人脸；居中为隐形穿着者的正面全身像（幽灵模特棚拍质感），人物约占画面 3/4 高度、肩部上方留出平整中性灰背景，双臂自然垂于身侧，服装撑起自然肩宽与人体廓形，领口保持穿着时的闭合环形或竖起兜帽状态且内侧带柔和阴影，中格完全由服装承载体型比例与从领口到鞋履的完整全身穿搭；最右侧为从头到脚的背面全身直立像，背对镜头保留头部以完整展示背面发型与从肩背到鞋履的全身服装；全图纯正向写实棚拍质感',
    location: '空镜环境概念设定图，无人无角色入镜，广角透视交代空间纵深与固定地标，自然真实光影，无文字水印',
    prop: '关键道具静物特写设定图，纯浅灰工作台背景，微距细节清晰交代材质、磨损与结构，无手部遮挡，无文字水印',
    wardrobe: '服装造型细节展示图，完整呈现面料纹理、剪裁廓形与配色，柔和棚拍光，无文字水印',
    visual_ref: '电影级视觉参考概念帧，突出光影对比、色温层次与质感，无文字水印',
  };

  if (asset.type === 'character') {
    const visualDetails = attrText || asset.summary;
    return [
      framingByType.character,
      `角色「${asset.name}」视觉与穿搭锚点：${visualDetails}`,
      `整体画风：${project.visualStyle}`,
    ]
      .filter(Boolean)
      .join('；');
  }

  return [
    `${asset.name}：${asset.summary}`,
    attrText ? `细节特征：${attrText}` : '',
    `构图与规格：${framingByType[asset.type]}`,
    `整体画风：${project.visualStyle}，画幅 ${project.aspectRatio}`,
  ]
    .filter(Boolean)
    .join('；');
}

function hashPromptSource(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export function computePromptSourceHash(project: Project, shot: Shot): string {
  const scene = project.scenes.find((s) => s.id === shot.sceneId);
  const assets = getLinkedAssets(project, shot);
  const payload = JSON.stringify({
    aspectRatio: project.aspectRatio,
    visualStyle: shot.visualStyle || project.visualStyle,
    scene: scene
      ? {
          id: scene.id,
          title: scene.title,
          intExt: scene.intExt,
          timeOfDay: scene.timeOfDay,
          weather: scene.weather,
          screenMap: scene.screenMap,
        }
      : null,
    shot: {
      shotScale: shot.shotScale,
      cameraPosition: shot.cameraPosition,
      cameraAngle: shot.cameraAngle,
      cameraMovement: shot.cameraMovement,
      spatialRelation: shot.spatialRelation,
      composition: shot.composition,
      subjectPlacement: shot.subjectPlacement,
      action: shot.action,
      performance: shot.performance,
      emotion: shot.emotion,
      axisSide: shot.axisSide,
      eyelineDirection: shot.eyelineDirection,
      lighting: shot.lighting,
      colorPalette: shot.colorPalette,
      continuityNotes: shot.continuityNotes,
      linkedAssetIds: shot.linkedAssetIds,
      assetStates: shot.assetStates ?? null,
      audioPlan: shot.audioPlan ?? null,
    },
    assets: assets.map((a) => ({
      id: a.id,
      name: a.name,
      type: a.type,
      summary: a.summary,
      shortAnchor: a.shortAnchor ?? null,
      attributes: a.attributes,
    })),
  });
  return hashPromptSource(payload);
}

export function isPromptStale(
  project: Project,
  shot: Shot,
  promptVersion?: PromptVersion
): boolean {
  if (!promptVersion?.sourceHash) return false;
  return promptVersion.sourceHash !== computePromptSourceHash(project, shot);
}

function trimAtClause(text: string, maxLen = 70): string {
  const clean = text.trim().replace(/[。；;，,]+$/, '');
  if (clean.length <= maxLen) return clean;
  const clauses = clean
    .split(/[。；;，,]/)
    .map((c) => c.trim())
    .filter(Boolean);
  let out = '';
  for (const clause of clauses) {
    const next = out ? `${out}，${clause}` : clause;
    if (next.length > maxLen) {
      if (!out) return clause.slice(0, maxLen);
      break;
    }
    out = next;
  }
  return out || clean.slice(0, maxLen);
}

function isHandOrObjectOnlyCloseUp(shot: Shot): boolean {
  if (shot.shotScale !== 'CU' && shot.shotScale !== 'ECU') return false;
  if (shot.eyelineDirection === '无人物') return true;
  const text = `${shot.action} ${shot.performance} ${shot.composition}`;
  const mentionsHands = /(手部|手指|指尖|手掌|双手|右手|左手)/.test(text);
  const mentionsFace = /(脸|面部|眼神|表情|抬头|抬眼|微笑|嘴|下颌|眼部|眉)/.test(text);
  return mentionsHands && !mentionsFace;
}

function formatAssetForShotScale(asset: Asset, shot: Shot): string | null {
  const scale = shot.shotScale;
  const stateOverride = shot.assetStates?.[asset.id]?.trim();
  if (stateOverride) {
    if ((scale === 'CU' || scale === 'ECU') && asset.type === 'location') return null;
    return `${asset.name}（${asset.code}，本镜状态：${stateOverride}）`;
  }

  const attrs = asset.attributes ?? {};
  const pickAttrs = (keys: string[]) =>
    Object.entries(attrs)
      .filter(([k, v]) => Boolean(v?.trim()) && keys.some((key) => k.includes(key)))
      .map(([k, v]) => `${k}：${trimAtClause(v, 55)}`);

  const anchor = asset.shortAnchor?.trim();

  if (scale === 'CU' || scale === 'ECU') {
    if (asset.type === 'location') return null;
    if (asset.type === 'prop') {
      if (anchor) return `${asset.name}（${asset.code}，${anchor}）`;
      const picked = pickAttrs(['材质', '款式', '颜色', '磨损']);
      const detail = picked.length > 0 ? picked.join('，') : trimAtClause(asset.summary, 60);
      return `${asset.name}（${asset.code}，${detail}）`;
    }
    if (asset.type === 'character') {
      if (isHandOrObjectOnlyCloseUp(shot)) return null;
      if (anchor) return `${asset.name}（${asset.code}，${anchor}）`;
      const picked = pickAttrs(['外观', '配饰', '手', '面部']);
      if (picked.length === 0) return `${asset.name}（${asset.code}，${trimAtClause(asset.summary, 45)}）`;
      return `${asset.name}（${asset.code}，${picked.slice(0, 1).join('，')}）`;
    }
    return null;
  }

  if (scale === 'MCU') {
    if (asset.type === 'location') return `${asset.name}（${asset.code}，背景虚化氛围）`;
    if (anchor) return `${asset.name}（${asset.code}，${anchor}）`;
    if (asset.type === 'character') {
      const picked = pickAttrs(['外观', '发型', '面部', '服装']);
      const detail = picked.length > 0 ? picked.slice(0, 2).join('，') : trimAtClause(asset.summary, 60);
      return `${asset.name}（${asset.code}，${detail}）`;
    }
    return `${asset.name}（${asset.code}，${trimAtClause(asset.summary, 55)}）`;
  }

  if (scale === 'MS') {
    if (anchor) return `${asset.name}（${asset.code}，${anchor}）`;
    if (asset.type === 'location') {
      return `${asset.name}（${asset.code}，${trimAtClause(asset.summary, 55)}）`;
    }
    const picked = pickAttrs(['外观', '服装', '材质', '款式', '颜色']);
    const detail = picked.length > 0 ? picked.slice(0, 2).join('，') : trimAtClause(asset.summary, 65);
    return `${asset.name}（${asset.code}，${detail}）`;
  }

  // WS / EWS: emphasize location and overall silhouette
  if (anchor) return `${asset.name}（${asset.code}，${anchor}）`;
  const picked =
    asset.type === 'location'
      ? pickAttrs(['空间', '材质', '光线'])
      : pickAttrs(['服装', '颜色', '材质']);
  const detail = picked.length > 0 ? picked.slice(0, 2).join('，') : trimAtClause(asset.summary, 65);
  return `${asset.name}（${asset.code}，${detail}）`;
}

export function mergeCompositionAndPlacement(composition: string, subjectPlacement: string): string {
  const compTrim = composition.trim().replace(/[。；;，,]+$/, '');
  const placeTrim = subjectPlacement.trim().replace(/[。；;，,]+$/, '');
  if (!compTrim) return placeTrim;
  if (!placeTrim || compTrim.includes(placeTrim)) return compTrim;
  if (/(画左|画中|画右|画面左|画面中|画面右|居中|中央)/.test(compTrim)) return compTrim;
  return `${compTrim}，${placeTrim}`;
}

export function synthesizeMasterPrompt(project: Project, shot: Shot): {
  masterPrompt: string;
  negativeConstraints: string;
  continuityConstraints: string;
  sourceHash: string;
} {
  const scene = project.scenes.find((s) => s.id === shot.sceneId);
  const assets = getLinkedAssets(project, shot);

  const assetLines = assets
    .map((asset) => formatAssetForShotScale(asset, shot))
    .filter((line): line is string => Boolean(line));

  const compositionText = mergeCompositionAndPlacement(shot.composition, shot.subjectPlacement);

  const eyelineSegment =
    shot.eyelineDirection && shot.eyelineDirection !== '无人物'
      ? `；视线方向：${shot.eyelineDirection}`
      : '';

  const audioSegments = [
    shot.audioPlan?.dialogue?.trim() ? `对白：${shot.audioPlan.dialogue.trim()}` : '',
    shot.audioPlan?.ambience?.trim() ? `环境音：${shot.audioPlan.ambience.trim()}` : '',
    shot.audioPlan?.sfx?.trim() ? `音效：${shot.audioPlan.sfx.trim()}` : '',
  ].filter(Boolean);

  const parts = [
    `【景别与机位】${shot.shotScale}，${shot.cameraPosition}，${shot.cameraAngle}，运镜方式：${shot.cameraMovement}。`,
    `【场景与空间】${scene ? `${scene.title}（${scene.intExt} · ${scene.timeOfDay} · ${scene.weather}）` : '待关联场景'}；空间关系：${shot.spatialRelation}；构图与主体位置：${compositionText}。`,
    `【人物动作与表演】${shot.action}；表演细节：${shot.performance}；情绪基调：${shot.emotion}${eyelineSegment}。`,
    assetLines.length > 0 ? `【锁定视觉资产】${assetLines.join('；')}。` : '',
    `【光影与电影摄影】光线设计：${shot.lighting}；色彩基调：${shot.colorPalette}；视觉风格：${shot.visualStyle || project.visualStyle}；画幅：${project.aspectRatio}。`,
    audioSegments.length > 0 ? `【声音与对白】${audioSegments.join('；')}。` : '',
  ].filter(Boolean);

  const negativeConstraints = '';

  const screenMapText =
    scene?.screenMap && Object.keys(scene.screenMap).length > 0
      ? `画面站位：${Object.entries(scene.screenMap)
          .map(([k, v]) => `${k}${v}`)
          .join('/')}`
      : '';

  const axisText =
    shot.eyelineDirection && shot.eyelineDirection !== '无人物'
      ? `轴线约束：${shot.axisSide}，视线保持${shot.eyelineDirection}`
      : `轴线约束：${shot.axisSide}`;

  const continuityConstraints = [
    axisText,
    screenMapText,
    shot.continuityNotes ? `衔接备注：${shot.continuityNotes}` : '',
  ]
    .filter(Boolean)
    .join('；');

  return {
    masterPrompt: parts.join('\n'),
    negativeConstraints,
    continuityConstraints,
    sourceHash: computePromptSourceHash(project, shot),
  };
}

export function evaluatePromptCompleteness(
  shot: Shot,
  promptVersion?: PromptVersion
): PromptCompletenessReport {
  const text = promptVersion?.masterPrompt ?? '';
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
