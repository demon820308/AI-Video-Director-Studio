import type { Project, QAIssue, Shot } from '../types/studio';
import { evaluatePromptCompleteness, getActivePromptVersion, synthesizeMasterPrompt } from './promptEngine';

export const QA_CATEGORY_LABELS: Record<QAIssue['category'], string> = {
  missing_asset_ref: '资产引用缺失',
  character_wardrobe_conflict: '角色外观或服装冲突',
  scene_spatial_conflict: '场景空间关系冲突',
  action_continuity_break: '动作前后状态不连续',
  axis_eyeline_issue: '轴线、视线或方向问题',
  shot_contradiction: '镜头描述互相矛盾',
  prompt_incomplete: 'Prompt 缺少必要信息',
  unresolved_decision: '未解决的创作决策',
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
  }

  // 7. Prompt completeness check
  for (const shot of project.shots) {
    const activePrompt = getActivePromptVersion(shot);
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
              note: '响应 QA Prompt 完整性检查并自动重新合成',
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
