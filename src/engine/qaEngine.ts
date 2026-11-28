import type { Project, QAIssue, Shot } from '../types/studio';
import {
  evaluatePromptCompleteness,
  getActivePromptVersion,
  isPromptStale,
  synthesizeMasterPrompt,
} from './promptEngine';
import { resolveEffectiveScreenMap } from './studioGeneration';

export const QA_CATEGORY_LABELS: Record<QAIssue['category'], string> = {
  missing_asset_ref: '资产引用缺失',
  character_wardrobe_conflict: '角色外观或服装冲突',
  scene_spatial_conflict: '场景空间关系冲突',
  action_continuity_break: '动作前后状态不连续',
  axis_eyeline_issue: '轴线、视线或方向问题',
  shot_contradiction: '镜头描述互相矛盾',
  prompt_incomplete: 'Prompt 缺少必要信息',
  unresolved_decision: '未解决的创作决策',
  model_risk_lexicon: '模型风控与禁用词风险',
  density_and_ref_conflict: '密度超载与参考图冲突',
};

/**
 * Pure deterministic QA Engine covering all 8 PRD 3.7 inspection scopes.
 * Preserves acknowledged status from previous issues where IDs match.
 */
export function runProductionQA(project: Project): QAIssue[] {
  const prevById = new Map(project.qaIssues.map((i) => [i.id, i]));
  const issues: QAIssue[] = [];

  const pushIssue = (issue: Omit<QAIssue, 'status'>) => {
    const existing = prevById.get(issue.id);
    issues.push({
      ...issue,
      status: existing?.status === 'acknowledged' ? 'acknowledged' : 'open',
    });
  };

  const assetIds = new Set(project.assets.map((a) => a.id));
  const sceneMap = new Map(project.scenes.map((s) => [s.id, s]));

  // 1. Missing or dangling asset references
  for (const shot of project.shots) {
    const missingRefs = shot.linkedAssetIds.filter((id) => !assetIds.has(id));
    if (missingRefs.length > 0) {
      pushIssue({
        id: `qa-dangling-ref-${shot.id}`,
        source: 'rule_engine',
        category: 'missing_asset_ref',
        severity: 'high',
        title: `镜头 ${shot.code} 引用了不存在的资产 ID`,
        targetType: 'shot',
        targetId: shot.id,
        targetLabel: `${shot.code} · ${shot.title}`,
        evidence: `无效资产引用：${missingRefs.join(', ')}`,
        suggestedFix: '移除失效引用并重新绑定当前场景的有效资产。',
        fixPayload: {
          type: 'link_scene_location',
          targetId: shot.id,
          patchSummary: '清理失效引用并关联所属场景的锁定场景资产',
        },
      });
    } else if (shot.linkedAssetIds.length === 0) {
      pushIssue({
        id: `qa-empty-ref-${shot.id}`,
        source: 'rule_engine',
        category: 'missing_asset_ref',
        severity: 'warning',
        title: `镜头 ${shot.code} 未关联任何参考资产`,
        targetType: 'shot',
        targetId: shot.id,
        targetLabel: `${shot.code} · ${shot.title}`,
        evidence: '当前镜头 linkedAssetIds 为空，外部视频生成时易导致主体外观失控。',
        suggestedFix: '自动关联该镜头所属场景的地点资产及核心角色资产。',
        fixPayload: {
          type: 'link_scene_location',
          targetId: shot.id,
          patchSummary: '关联所属场景的地点资产',
        },
      });
    }
  }

  // 2. Character wardrobe or appearance conflict against locked character/wardrobe assets
  const characterAssets = project.assets.filter(
    (a) => a.type === 'character' || a.type === 'wardrobe'
  );
  // Longest compound color names first so e.g. '橄榄绿' matches before '绿'
  const colorKeywords = ['橄榄绿', '深炭灰', '炭灰', '卡其', '米色', '红', '白', '蓝', '绿', '黑', '黄'];
  for (const shot of project.shots) {
    const shotText = `${shot.action} ${shot.performance} ${shot.composition} ${shot.continuityNotes}`;
    for (const asset of characterAssets) {
      if (!shot.linkedAssetIds.includes(asset.id)) continue;
      const lockedWardrobe = asset.attributes['服装'] || asset.attributes['主套装'] || '';
      if (!lockedWardrobe) continue;

      const expectedColor = colorKeywords.find((c) => lockedWardrobe.includes(c));
      const mentionedColor = colorKeywords.find(
        (c) =>
          c !== expectedColor &&
          !lockedWardrobe.includes(c) &&
          !(expectedColor && expectedColor.includes(c)) &&
          (shotText.includes(`${c}色大衣`) ||
            shotText.includes(`${c}色风衣`) ||
            shotText.includes(`${c}色外套`) ||
            shotText.includes(`${c}大衣`) ||
            shotText.includes(`${c}风衣`))
      );
      if (expectedColor && mentionedColor) {
        pushIssue({
          id: `qa-wardrobe-${shot.id}-${asset.id}`,
          source: 'rule_engine',
          category: 'character_wardrobe_conflict',
          severity: 'high',
          title: `镜头 ${shot.code} 服装描述与资产 ${asset.code} 设定冲突`,
          targetType: 'shot',
          targetId: shot.id,
          targetLabel: `${shot.code} · ${shot.title}`,
          evidence: `资产 ${asset.name} 锁定服装为“${lockedWardrobe}”，但镜头描述中出现了“${mentionedColor}”外套/大衣词汇。`,
          suggestedFix: `将镜头 ${shot.code} 中的服装描述统一回资产 ${asset.code} 锁定的“${lockedWardrobe}”。`,
          fixPayload: {
            type: 'normalize_wardrobe',
            targetId: shot.id,
            patchSummary: `将冲突服装描述修正为 ${expectedColor}`,
            value: `${mentionedColor}色=>${expectedColor}|${mentionedColor}=>${expectedColor}`,
          },
        });
      }
    }
  }

  // 3. Scene spatial / lighting relationship conflict
  for (const shot of project.shots) {
    const scene = sceneMap.get(shot.sceneId);
    if (!scene) continue;
    const isNightScene = /夜|午夜|凌晨|深夜/.test(scene.timeOfDay);
    const shotMentionsDaylight = /正午阳光|烈日|白天强光|清晨阳光/.test(
      `${shot.lighting} ${shot.visualStyle}`
    );
    if (isNightScene && shotMentionsDaylight) {
      pushIssue({
        id: `qa-lighting-conflict-${shot.id}`,
        source: 'rule_engine',
        category: 'scene_spatial_conflict',
        severity: 'high',
        title: `镜头 ${shot.code} 光线时间与场景 ${scene.id} 矛盾`,
        targetType: 'shot',
        targetId: shot.id,
        targetLabel: `${shot.code} · ${shot.title}`,
        evidence: `所属场景 ${scene.id}（${scene.title}）设定为“${scene.timeOfDay}”，但镜头光线填写为“${shot.lighting}”。`,
        suggestedFix: `同步场景 ${scene.id} 的标准布光规范：“${scene.lightingNote}”。`,
        fixPayload: {
          type: 'sync_shot_lighting',
          targetId: shot.id,
          patchSummary: `同步场景 ${scene.id} 的光线设定`,
          value: scene.lightingNote,
        },
      });
    }
  }

  // 4 & 5. Adjacent shot continuity checks within the same scene (Action Continuity + 180° Axis / Eyeline)
  const shotsByScene = new Map<string, Shot[]>();
  for (const shot of project.shots) {
    const list = shotsByScene.get(shot.sceneId) ?? [];
    list.push(shot);
    shotsByScene.set(shot.sceneId, list);
  }

  for (const [sceneId, sceneShots] of shotsByScene.entries()) {
    const sorted = [...sceneShots].sort((a, b) => a.order - b.order);
    for (let i = 1; i < sorted.length; i += 1) {
      const prev = sorted[i - 1];
      const curr = sorted[i];

      // 5. Axis flip check
      if (
        (prev.axisSide === 'A侧（标准轴线内）' && curr.axisSide === 'B侧（跨轴反转）') ||
        (prev.axisSide === 'B侧（跨轴反转）' && curr.axisSide === 'A侧（标准轴线内）')
      ) {
        pushIssue({
          id: `qa-axis-${curr.id}`,
          source: 'rule_engine',
          category: 'axis_eyeline_issue',
          severity: 'high',
          title: `镜头 ${curr.code} 相对前镜 ${prev.code} 存在 180° 越轴风险`,
          targetType: 'shot',
          targetId: curr.id,
          targetLabel: `${curr.code} · ${curr.title}`,
          evidence: `同属场景 ${sceneId}：前镜 ${prev.code} 为“${prev.axisSide}”（视线：${prev.eyelineDirection}），本镜直接切至“${curr.axisSide}”且未插入中性过轴镜头。`,
          suggestedFix: `将 ${curr.code} 机位调整回“A侧（标准轴线内）”以保持空间方位与视线匹配。`,
          fixPayload: {
            type: 'align_axis',
            targetId: curr.id,
            patchSummary: '将镜头轴线回调至 A侧（标准轴线内）',
            value: 'A侧（标准轴线内）',
          },
        });
      }

      // 4. Action continuity check (e.g., headphone/prop state contradiction or missing continuity link)
      const prevRemovedHeadphones = /摘下耳机|放下耳机/.test(`${prev.action} ${prev.outPoint}`);
      const currStillWearing = /戴着耳机|耳机罩在耳/.test(`${curr.action} ${curr.inPoint}`);
      const prevClosedUmbrella = /收起雨伞|合上伞/.test(`${prev.action} ${prev.outPoint}`);
      const currHoldingOpenUmbrella = /撑着黑伞|打着伞/.test(`${curr.action} ${curr.inPoint}`);

      if ((prevRemovedHeadphones && currStillWearing) || (prevClosedUmbrella && currHoldingOpenUmbrella)) {
        pushIssue({
          id: `qa-action-cont-${curr.id}`,
          source: 'rule_engine',
          category: 'action_continuity_break',
          severity: 'warning',
          title: `镜头 ${curr.code} 与前镜 ${prev.code} 存在动作/道具状态不连续`,
          targetType: 'shot',
          targetId: curr.id,
          targetLabel: `${curr.code} · ${curr.title}`,
          evidence: `前镜 ${prev.code} 出点状态（${prev.outPoint}）与本镜入点动作（${curr.inPoint} / ${curr.action}）状态冲突。`,
          suggestedFix: '修正本镜入点动作描述或补充中间过渡动作，确保道具持握与穿戴状态连贯。',
        });
      }

      // 4b. Edit transition vs next shot scale mismatch
      const prevTrans = prev.editTransition || '';
      if (
        /(?:切至|切入|转至|接)[^，。；]{0,10}特写/.test(prevTrans) &&
        (curr.shotScale === 'WS' || curr.shotScale === 'EWS')
      ) {
        pushIssue({
          id: `qa-transition-scale-${prev.id}`,
          source: 'rule_engine',
          category: 'shot_contradiction',
          severity: 'warning',
          title: `镜头 ${prev.code} 剪辑切点写明切特写，但下镜 ${curr.code} 为 ${curr.shotScale}`,
          targetType: 'shot',
          targetId: prev.id,
          targetLabel: `${prev.code} → ${curr.code}`,
          evidence: `前镜 ${prev.code} 剪辑过渡写为「${prevTrans}」，但实际下一镜 ${curr.code} 景别为 ${curr.shotScale}。`,
          suggestedFix: `将 ${curr.code} 调整为 CU/ECU 特写，或修正 ${prev.code} 的剪辑过渡说明。`,
        });
      } else if (
        /(?:切至|切入|转至|接)[^，。；]{0,10}(?:全景|远景)/.test(prevTrans) &&
        (curr.shotScale === 'CU' || curr.shotScale === 'ECU')
      ) {
        pushIssue({
          id: `qa-transition-scale-${prev.id}`,
          source: 'rule_engine',
          category: 'shot_contradiction',
          severity: 'warning',
          title: `镜头 ${prev.code} 剪辑切点写明切全景，但下镜 ${curr.code} 为 ${curr.shotScale}`,
          targetType: 'shot',
          targetId: prev.id,
          targetLabel: `${prev.code} → ${curr.code}`,
          evidence: `前镜 ${prev.code} 剪辑过渡写为「${prevTrans}」，但实际下一镜 ${curr.code} 景别为 ${curr.shotScale}。`,
          suggestedFix: `将 ${curr.code} 调整为 WS/EWS 全景，或修正 ${prev.code} 的剪辑过渡说明。`,
        });
      }
    }
  }

  // 5b. ScreenMap placement consistency check (covers both intra-scene and cross-scene same-location axis flips)
  for (const shot of project.shots) {
    const scene = sceneMap.get(shot.sceneId);
    const effectiveMap = resolveEffectiveScreenMap(project, scene);
    if (!effectiveMap) continue;
    const placementText = `${shot.subjectPlacement} ${shot.composition}`;
    for (const [charName, expectedPos] of Object.entries(effectiveMap)) {
      if (expectedPos !== '画左' && expectedPos !== '画右') continue;
      const oppositeSide = expectedPos === '画左' ? '右' : '左';
      const escapedName = charName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const oppositeRegex = new RegExp(
        `${escapedName}[^，。；\\n]{0,12}(?:画面|画|屏|居|在|位于|占|靠|从|偏)${oppositeSide}(?:侧|边|方|半|缘|前景|三分)?`
      );
      if (oppositeRegex.test(placementText)) {
        pushIssue({
          id: `qa-screenmap-${shot.id}-${charName}`,
          source: 'rule_engine',
          category: 'axis_eyeline_issue',
          severity: 'high',
          title: `镜头 ${shot.code} 中「${charName}」站位与画面站位表冲突（疑似越轴）`,
          targetType: 'shot',
          targetId: shot.id,
          targetLabel: `${shot.code} · ${shot.title}`,
          evidence: `场次站位表锁定「${charName}」位于「${expectedPos}」，但本镜构图/主体位置写为「${shot.subjectPlacement}」。`,
          suggestedFix: `调整 ${shot.code} 的机位与主体位置描述，使「${charName}」保持在「${expectedPos}」，或显式安排换位过轴镜。`,
        });
      }
    }
  }

  // 6. Contradictory shot descriptions (e.g., static camera + fast tracking/dolly, or ECU + full body running)
  for (const shot of project.shots) {
    const desc = `${shot.cameraPosition} ${shot.composition} ${shot.action}`;
    if (
      shot.cameraMovement === '固定机位' &&
      /(高速跟拍|快速推轨|大幅度航拍|剧烈晃动手持)/.test(desc)
    ) {
      pushIssue({
        id: `qa-contradiction-move-${shot.id}`,
        source: 'rule_engine',
        category: 'shot_contradiction',
        severity: 'high',
        title: `镜头 ${shot.code} 运镜规格与画面描述自相矛盾`,
        targetType: 'shot',
        targetId: shot.id,
        targetLabel: `${shot.code} · ${shot.title}`,
        evidence: `镜头运动字段设定为“固定机位”，但构图/动作文本中写有动态跟拍或推轨描述。`,
        suggestedFix: '将运镜规格统一为“手持跟拍”或删除文本中矛盾的运动描述。',
        fixPayload: {
          type: 'fix_shot_contradiction',
          targetId: shot.id,
          patchSummary: '将运镜规格同步为“手持跟拍”',
          value: '手持跟拍',
        },
      });
    }
    if (shot.shotScale === 'ECU' && /(全身奔跑|远景街道全貌|全景俯瞰)/.test(desc)) {
      pushIssue({
        id: `qa-contradiction-scale-${shot.id}`,
        source: 'rule_engine',
        category: 'shot_contradiction',
        severity: 'warning',
        title: `镜头 ${shot.code} 景别（ECU 极特写）与画面内容冲突`,
        targetType: 'shot',
        targetId: shot.id,
        targetLabel: `${shot.code} · ${shot.title}`,
        evidence: `当前景别为 ECU（大特写），无法容纳“全身/全景”空间信息。`,
        suggestedFix: '调整景别为 WS/MS，或将画面描述聚焦于局部细节。',
      });
    }

    // 6b. Speaking/lip motion without dialogue
    const speakText = `${shot.action} ${shot.performance}`;
    const hasSpeakingCue = /(说话|发问|作答|回答|开口|台词|嘴唇轻动|轻启嘴唇)/.test(speakText);
    if (hasSpeakingCue && !shot.audioPlan?.dialogue?.trim()) {
      pushIssue({
        id: `qa-silent-dialogue-${shot.id}`,
        source: 'rule_engine',
        category: 'shot_contradiction',
        severity: 'warning',
        title: `镜头 ${shot.code} 描写了说话/口型动作但未填写台词`,
        targetType: 'shot',
        targetId: shot.id,
        targetLabel: `${shot.code} · ${shot.title}`,
        evidence: `动作或表演包含开口/说话描写，但 audioPlan.dialogue 为空，视频模型易出现无意义口型抽动。`,
        suggestedFix: '补充实际台词文本，或将动作改为静默眼神与微表情交互。',
      });
    }

    // 6c. Prop material conflict against linked prop assets (e.g. ceramic cup described as glass cup)
    const propMaterials = ['陶瓷', '玻璃', '金属', '塑料', '木质', '木制', '皮革', '布面'];
    const shotMaterialText = `${shot.action} ${shot.performance} ${shot.lighting} ${shot.composition}`;
    for (const assetId of shot.linkedAssetIds) {
      const asset = project.assets.find((a) => a.id === assetId);
      if (!asset || asset.type !== 'prop') continue;
      const assetSpec = `${asset.summary} ${Object.values(asset.attributes ?? {}).join(' ')}`;
      const expectedMat = propMaterials.find((m) => assetSpec.includes(m));
      if (!expectedMat) continue;
      const propNounMatch = assetSpec.match(/(杯|壶|碗|瓶|盒|包|伞|表|勺|手机|钥匙|录音机)/);
      if (!propNounMatch) continue;
      const noun = propNounMatch[1];
      const conflictingMat = propMaterials.find(
        (m) =>
          m !== expectedMat &&
          !assetSpec.includes(m) &&
          shotMaterialText.includes(`${m}${noun}`)
      );
      if (conflictingMat) {
        pushIssue({
          id: `qa-prop-material-${shot.id}-${asset.id}`,
          source: 'rule_engine',
          category: 'shot_contradiction',
          severity: 'warning',
          title: `镜头 ${shot.code} 道具材质与资产 ${asset.code} 冲突`,
          targetType: 'shot',
          targetId: shot.id,
          targetLabel: `${shot.code} · ${shot.title}`,
          evidence: `资产「${asset.name}」设定材质为「${expectedMat}」，但镜头描述中出现了「${conflictingMat}${noun}」。`,
          suggestedFix: `将镜头描述中的「${conflictingMat}${noun}」修正为「${expectedMat}${noun}」。`,
        });
      }
    }

    // 6d. Surface silent normalization fallbacks
    if (shot.normalizationWarnings && shot.normalizationWarnings.length > 0) {
      pushIssue({
        id: `qa-norm-fallback-${shot.id}`,
        source: 'rule_engine',
        category: 'shot_contradiction',
        severity: 'warning',
        title: `镜头 ${shot.code} 存在 ${shot.normalizationWarnings.length} 项生成字段自动回退`,
        targetType: 'shot',
        targetId: shot.id,
        targetLabel: `${shot.code} · ${shot.title}`,
        evidence: shot.normalizationWarnings.join('；'),
        suggestedFix: '人工核对景别、运镜、轴线与视线字段，确认是否符合导演意图。',
      });
    }
  }

  // 7. Prompt completeness & staleness check
  for (const shot of project.shots) {
    const activePrompt = getActivePromptVersion(shot);
    if (isPromptStale(project, shot, activePrompt)) {
      pushIssue({
        id: `qa-prompt-stale-${shot.id}`,
        source: 'rule_engine',
        category: 'prompt_incomplete',
        severity: 'warning',
        title: `镜头 ${shot.code} Prompt 已相对当前规格过期`,
        targetType: 'prompt',
        targetId: shot.id,
        targetLabel: `${shot.code} · Prompt v${shot.activePromptVersion}`,
        evidence: '镜头规格、关联资产或场次站位已更新，当前生效 Prompt 仍为旧快照。',
        suggestedFix: '一键重新合成 Prompt 新版本以同步最新规格。',
        fixPayload: {
          type: 'rebuild_prompt',
          targetId: shot.id,
          patchSummary: `按最新规格重建 ${shot.code} Prompt`,
        },
      });
    }
    const report = evaluatePromptCompleteness(shot, activePrompt);
    const missing = report.items.filter((item) => !item.passed);
    if (missing.length > 0) {
      pushIssue({
        id: `qa-prompt-${shot.id}`,
        source: 'rule_engine',
        category: 'prompt_incomplete',
        severity: missing.length >= 2 ? 'high' : 'warning',
        title: `镜头 ${shot.code} Prompt 缺少 ${missing.length} 项必要信息`,
        targetType: 'prompt',
        targetId: shot.id,
        targetLabel: `${shot.code} · Prompt v${shot.activePromptVersion}`,
        evidence: `缺失项：${missing.map((m) => m.label).join('、')}。`,
        suggestedFix: '根据当前结构化镜头规格与关联资产重新合成模型无关标准 Prompt（保存为新版本）。',
        fixPayload: {
          type: 'rebuild_prompt',
          targetId: shot.id,
          patchSummary: `为 ${shot.code} 生成完整模型无关 Prompt 新版本`,
        },
      });
    }
  }

  // 8. Unresolved creative decisions in Project Bible
  for (const decision of project.bible.keyDecisions) {
    if (decision.status === '待决策') {
      pushIssue({
        id: `qa-decision-${decision.id}`,
        source: 'rule_engine',
        category: 'unresolved_decision',
        severity: 'warning',
        title: `未解决的创作决策：${decision.topic}`,
        targetType: 'decision',
        targetId: decision.id,
        targetLabel: `Project Bible · ${decision.topic}`,
        evidence: `当前方案“${decision.decision}”仍处于“待决策”状态，可能影响后续分镜与 Prompt 交付一致性。`,
        suggestedFix: '经导演确认后将该关键决策标记为“已锁定”。',
        fixPayload: {
          type: 'lock_decision',
          targetId: decision.id,
          patchSummary: `锁定创作决策「${decision.topic}」`,
        },
      });
    }
  }

  // 9. Deterministic model risk lexicon scan (age terms, defensive negatives in body, lip-press taboo)
  const ageTermRegex = /\b(boy|girl|child|young|teen|kid)\b|男孩|女孩|少年|少女|小孩|年轻/i;
  const defensiveBodyRegex =
    /\b(never|no\s+\w+|not\s+\w+|exactly)\b|禁止|不要|避免|不得|不可|严禁|切勿|没有(?:再|任何|出现|碰|触|回头|察觉|回答|笑意)|不(?:再|碰|触|抓握|形成|越过|提前|出现|安排|直接)/i;
  const lipPressRegex = /抿嘴|双唇压成一线|嘴唇抿/;
  const conflictingStatePairs: [string, string][] = [
    ['开启', '闭合'],
    ['打开', '闭合'],
    ['完好', '破损'],
    ['干燥', '湿透'],
  ];

  for (const shot of project.shots) {
    const activePrompt = getActivePromptVersion(shot);
    const bodyText = activePrompt?.masterPrompt ?? '';
    const fullText = `${shot.action} ${shot.performance} ${bodyText}`;

    const ageMatch = fullText.match(ageTermRegex);
    if (ageMatch) {
      pushIssue({
        id: `qa-age-risk-${shot.id}`,
        source: 'rule_engine',
        category: 'model_risk_lexicon',
        severity: 'warning',
        title: `镜头 ${shot.code} 含 Seedance 高危年龄词「${ageMatch[0]}」`,
        targetType: 'prompt',
        targetId: shot.id,
        targetLabel: `${shot.code} · ${shot.title}`,
        evidence: `检出年龄敏感词「${ageMatch[0]}」，强风控视频引擎（如 Seedance/即梦）易触发误杀拒稿。`,
        suggestedFix: '删除年龄词，改用体格轮廓、服装细节、磨损痕迹与动作身份指代。',
      });
    }

    const defMatch = bodyText.match(defensiveBodyRegex);
    if (defMatch) {
      pushIssue({
        id: `qa-defensive-body-${shot.id}`,
        source: 'rule_engine',
        category: 'model_risk_lexicon',
        severity: 'warning',
        title: `镜头 ${shot.code} 主提示词正文泄漏防御否定词「${defMatch[0]}」`,
        targetType: 'prompt',
        targetId: shot.id,
        targetLabel: `${shot.code} · Prompt v${shot.activePromptVersion}`,
        evidence: `主提示词正文检出否定/防御词「${defMatch[0]}」，字面执行模型易忽略否定前缀而反向召唤错误画面。`,
        suggestedFix: '改写为纯正向视觉事实声明，不使用任何负面或否定约束表述。',
      });
    }

    if (lipPressRegex.test(fullText)) {
      pushIssue({
        id: `qa-lip-press-${shot.id}`,
        source: 'rule_engine',
        category: 'model_risk_lexicon',
        severity: 'info',
        title: `镜头 ${shot.code} 含「抿嘴」描写（亚洲角色易出唇周皱纹）`,
        targetType: 'shot',
        targetId: shot.id,
        targetLabel: `${shot.code} · ${shot.title}`,
        evidence: '检出抿嘴/双唇压紧描写，视频模型对亚洲面部易过度执行成夸张唇周皱纹。',
        suggestedFix: '替换为喉结滚动、下颌绷紧、停顿吸气或视线移开等语义等价动作。',
      });
    }

    // 10. Density budget (NEGATIVE patch counter >= 8) & dual-state reference conflict
    const negItems = (activePrompt?.negativeConstraints ?? '')
      .split(/[；;。\n,，]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (negItems.length >= 8) {
      pushIssue({
        id: `qa-neg-overload-${shot.id}`,
        source: 'rule_engine',
        category: 'density_and_ref_conflict',
        severity: 'high',
        title: `镜头 ${shot.code} 负面补丁过多（${negItems.length} 条 ≥ 8），疑似正文密度超载`,
        targetType: 'prompt',
        targetId: shot.id,
        targetLabel: `${shot.code} · Prompt v${shot.activePromptVersion}`,
        evidence: `negativeConstraints 已累积 ${negItems.length} 条补丁，表明单镜并发事件或动作链过载。`,
        suggestedFix: '回到正文缩减并发事件（文戏≤3/打斗≤5）或按 JOB 拆分为两镜，勿靠堆负面补丁。',
      });
    }

    const linkedAssets = shot.linkedAssetIds
      .map((id) => project.assets.find((a) => a.id === id))
      .filter((a): a is Project['assets'][number] => Boolean(a));

    const states = linkedAssets.map((a) => a.stateTag).filter((s): s is string => Boolean(s));
    for (const [sA, sB] of conflictingStatePairs) {
      if (states.includes(sA) && states.includes(sB)) {
        pushIssue({
          id: `qa-dual-state-${shot.id}-${sA}-${sB}`,
          source: 'rule_engine',
          category: 'density_and_ref_conflict',
          severity: 'high',
          title: `镜头 ${shot.code} 同时挂载了对立状态参考图（${sA} vs ${sB}）`,
          targetType: 'shot',
          targetId: shot.id,
          targetLabel: `${shot.code} · ${shot.title}`,
          evidence: `同一镜头关联资产同时包含状态「${sA}」与「${sB}」，参考图互拆易导致模型输出混合穿模态。`,
          suggestedFix: '每镜仅挂载与当前镜头画面状态一致的单态参考图，两态变化拆镜或由正文驱动。',
        });
      }
    }

    // 10b. Dialogue speech-rate & action-clause density check
    const rawDialogue = shot.audioPlan?.dialogue?.trim() ?? '';
    if (rawDialogue && shot.durationSec > 0) {
      const spokenText = rawDialogue
        .split(/\r?\n/)
        .map((line) => line.replace(/^[^：:\s]{1,8}[：:]\s*/, '').trim())
        .join('');
      const spokenChars = (spokenText.match(/[\u4e00-\u9fa5A-Za-z0-9]/g) ?? []).length;
      const maxChars = Math.round(shot.durationSec * 4.5);
      if (spokenChars >= 12 && spokenChars > maxChars) {
        pushIssue({
          id: `qa-dialogue-density-${shot.id}`,
          source: 'rule_engine',
          category: 'density_and_ref_conflict',
          severity: 'high',
          title: `镜头 ${shot.code} 对白密度超载（${spokenChars} 字 / ${shot.durationSec}s）`,
          targetType: 'shot',
          targetId: shot.id,
          targetLabel: `${shot.code} · ${shot.title}`,
          evidence: `本镜仅 ${shot.durationSec} 秒却安排了约 ${spokenChars} 字对白（建议 ≤ ${maxChars} 字），视频生成易出现口型抽动或语速鬼畜。`,
          suggestedFix: '精简本镜台词，或将长对白拆分为两个连续镜头。',
        });
      }
    }

    const actionClauses = shot.action
      .split(/[；;，,。]|随后|接着|然后|再将|再把/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2);
    if (
      (shot.durationSec <= 4 && actionClauses.length >= 4) ||
      (shot.durationSec <= 6 && actionClauses.length >= 5)
    ) {
      pushIssue({
        id: `qa-action-overload-${shot.id}`,
        source: 'rule_engine',
        category: 'density_and_ref_conflict',
        severity: 'warning',
        title: `镜头 ${shot.code} 单镜动作阶段过多（${actionClauses.length} 段 / ${shot.durationSec}s）`,
        targetType: 'shot',
        targetId: shot.id,
        targetLabel: `${shot.code} · ${shot.title}`,
        evidence: `本镜时长 ${shot.durationSec} 秒但动作包含 ${actionClauses.length} 个连续阶段，AI 视频模型易跳帧、快进或手部畸变。`,
        suggestedFix: '每条 3-5 秒短镜保留 1 个核心可见动作，多余动作拆分到下一镜。',
      });
    }

    // 10c. Close-up face leakage when shot is object/hand only
    if (
      (shot.shotScale === 'CU' || shot.shotScale === 'ECU') &&
      shot.eyelineDirection === '无人物' &&
      /(脸形|椭圆脸|下颌|眼神|短发|齐肩|耳钉)/.test(bodyText)
    ) {
      pushIssue({
        id: `qa-cu-face-leak-${shot.id}`,
        source: 'rule_engine',
        category: 'shot_contradiction',
        severity: 'warning',
        title: `镜头 ${shot.code}（${shot.shotScale} 无人物特写）Prompt 误含人脸外貌描述`,
        targetType: 'prompt',
        targetId: shot.id,
        targetLabel: `${shot.code} · Prompt v${shot.activePromptVersion}`,
        evidence: '无人物特写镜头的主 Prompt 中注入了完整人物脸型/发型描写，易导致视频模型强行拉远景别或塞入人脸。',
        suggestedFix: '重新合成 Prompt（已自动过滤纯手部/道具特写的人物脸部描述）。',
        fixPayload: {
          type: 'rebuild_prompt',
          targetId: shot.id,
          patchSummary: `重建 ${shot.code} Prompt 并过滤特写人脸描述`,
        },
      });
    }

    // 10d. Prop state contradiction (e.g. empty/unserved cup vs hot liquid/foam in asset block)
    const shotStateText = `${shot.action} ${shot.composition} ${shot.continuityNotes}`;
    const assetSection = bodyText.match(/【锁定视觉资产】[^\n]*/)?.[0] ?? '';
    if (
      /(空杯|空置|尚未上桌|未上桌|未冲泡)/.test(shotStateText) &&
      /(咖啡液体|奶泡|热气|水汽|拿铁)/.test(assetSection)
    ) {
      pushIssue({
        id: `qa-prop-state-conflict-${shot.id}`,
        source: 'rule_engine',
        category: 'action_continuity_break',
        severity: 'high',
        title: `镜头 ${shot.code} 道具状态与 Prompt 锁定资产描写冲突`,
        targetType: 'prompt',
        targetId: shot.id,
        targetLabel: `${shot.code} · ${shot.title}`,
        evidence: '镜头正文明确为“空杯/尚未上桌/未冲泡”，但 Prompt 资产段仍注入了“咖啡液体/奶泡/热气”。',
        suggestedFix: '为该镜头设置 assetStates 状态覆写（或移除未出场道具引用），然后重建 Prompt。',
      });
    }
  }

  // 11. Total duration budget check against project.targetDurationSec
  if (project.shots.length > 0 && project.targetDurationSec > 0) {
    const totalShotSec = project.shots.reduce((sum, s) => sum + (s.durationSec || 0), 0);
    if (totalShotSec > Math.round(project.targetDurationSec * 1.25)) {
      pushIssue({
        id: `qa-total-duration-${project.id}`,
        source: 'rule_engine',
        category: 'shot_contradiction',
        severity: 'warning',
        title: `全片镜头累计时长（${totalShotSec}s）超出目标时长（${project.targetDurationSec}s）`,
        targetType: 'project',
        targetId: project.id,
        targetLabel: `${project.title} · 共 ${project.shots.length} 镜`,
        evidence: `当前 ${project.shots.length} 个镜头总计 ${totalShotSec} 秒，超过目标 ${project.targetDurationSec} 秒的 125% 上限。`,
        suggestedFix: '精简合并冗余镜头或缩短单镜时长，使成片总时长贴近目标时长。',
      });
    }
  }

  // Retain any previously appended AI review issues that are not resolved
  for (const prev of project.qaIssues) {
    if (prev.source === 'ai_review' && prev.status !== 'resolved') {
      issues.push(prev);
    }
  }

  return issues;
}

/**
 * Applies a human-confirmed QA fix cleanly without silent mutations.
 */
export function applyConfirmedQAFix(project: Project, issueId: string): Project {
  const issue = project.qaIssues.find((i) => i.id === issueId);
  if (!issue || !issue.fixPayload) return project;

  const { type, targetId, value } = issue.fixPayload;
  const now = new Date().toISOString();
  let updated: Project = { ...project, updatedAt: now };

  if (type === 'lock_decision') {
    updated = {
      ...updated,
      bible: {
        ...updated.bible,
        keyDecisions: updated.bible.keyDecisions.map((d) =>
          d.id === targetId ? { ...d, status: '已锁定', updatedAt: now } : d
        ),
      },
    };
  } else if (type === 'align_axis') {
    updated = {
      ...updated,
      shots: updated.shots.map((s) =>
        s.id === targetId
          ? {
              ...s,
              axisSide: 'A侧（标准轴线内）',
              blocking: { ...s.blocking, cameraY: Math.max(60, s.blocking.cameraY) },
            }
          : s
      ),
    };
  } else if (type === 'sync_shot_lighting' && value) {
    updated = {
      ...updated,
      shots: updated.shots.map((s) => (s.id === targetId ? { ...s, lighting: value } : s)),
    };
  } else if (type === 'link_scene_location') {
    updated = {
      ...updated,
      shots: updated.shots.map((s) => {
        if (s.id !== targetId) return s;
        const validIds = s.linkedAssetIds.filter((id) =>
          updated.assets.some((a) => a.id === id)
        );
        const scene = updated.scenes.find((sc) => sc.id === s.sceneId);
        if (scene?.locationAssetId && !validIds.includes(scene.locationAssetId)) {
          validIds.push(scene.locationAssetId);
        }
        return { ...s, linkedAssetIds: validIds };
      }),
    };
  } else if (type === 'normalize_wardrobe' && value) {
    const pairs = value.split('|').map((entry) => entry.split('=>'));
    updated = {
      ...updated,
      shots: updated.shots.map((s) => {
        if (s.id !== targetId) return s;
        let nextAction = s.action;
        let nextComp = s.composition;
        let nextCont = s.continuityNotes;
        for (const [wrong, right] of pairs) {
          if (wrong && right) {
            nextAction = nextAction.replaceAll(wrong, right);
            nextComp = nextComp.replaceAll(wrong, right);
            nextCont = nextCont.replaceAll(wrong, right);
          }
        }
        return {
          ...s,
          action: nextAction,
          composition: nextComp,
          continuityNotes: nextCont,
        };
      }),
    };
  } else if (type === 'fix_shot_contradiction') {
    updated = {
      ...updated,
      shots: updated.shots.map((s) =>
        s.id === targetId ? { ...s, cameraMovement: '手持跟拍' } : s
      ),
    };
  } else if (type === 'rebuild_prompt') {
    updated = {
      ...updated,
      shots: updated.shots.map((s) => {
        if (s.id !== targetId) return s;
        const compiled = synthesizeMasterPrompt(updated, s);
        const nextVersion =
          s.promptVersions.reduce((max, pv) => Math.max(max, pv.version), 0) + 1;
        return {
          ...s,
          activePromptVersion: nextVersion,
          promptVersions: [
            ...s.promptVersions,
            {
              id: `pv-${s.id}-v${nextVersion}`,
              version: nextVersion,
              createdAt: now,
              author: '导演确认 · QA 自动补全',
              note: '响应 QA Prompt 完整性/过期检查并自动重新合成',
              ...compiled,
            },
          ],
        };
      }),
    };
  }

  // Re-run QA engine after the human-confirmed fix so counts & issue list stay exact
  const refreshedIssues = runProductionQA(updated);
  return {
    ...updated,
    qaIssues: refreshedIssues,
    activityLog: [
      {
        id: `act-${Date.now()}`,
        timestamp: now,
        actor: '创作者（人工确认）',
        category: 'qa',
        summary: `已确认并应用 QA 修复：${issue.title}`,
      },
      ...updated.activityLog,
    ],
  };
}
