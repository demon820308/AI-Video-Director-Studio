import type {
  CheckpointRecord,
  Episode,
  PipelineStageId,
  Project,
  QAIssue,
  Shot,
  ShotTake,
  SkillCartridge,
} from '../types/studio';
import { getStageDefinition } from './pipelineManifest';
import {
  compileShotPrompt,
  computeDeterministicHash,
  deriveNegativeConstraints,
  getActivePromptVersion,
  isPromptStale,
} from './compileEngine';

export interface ArtifactValidationError {
  fieldPath: string;
  message: string;
}

/**
 * Defense Line 1: Stage Artifact Validation (PRD 3.6).
 * Reports exact field-path errors; never uses silent fallback normalization to pass broken data.
 */
export function validateStageArtifact(
  project: Project,
  stageId: PipelineStageId,
  episode?: Episode
): ArtifactValidationError[] {
  const errors: ArtifactValidationError[] = [];

  if (stageId === 'project_setup') {
    if (!project.title.trim()) errors.push({ fieldPath: 'project.title', message: '项目名称不能为空' });
    if (!project.synopsis.trim()) errors.push({ fieldPath: 'project.synopsis', message: '项目梗概不能为空' });
  } else if (stageId === 'routing') {
    if (project.routingTags.confidence === 'low' && !project.routingTags.userConfirmed) {
      errors.push({
        fieldPath: 'project.routingTags.userConfirmed',
        message: '低置信度标签必须经人工裁定确认，禁止静默选用',
      });
    }
  } else if (stageId === 'tone_direction') {
    if (!project.selectedToneId || !project.selectedToneLocked) {
      errors.push({
        fieldPath: 'project.selectedToneLocked',
        message: '定调方向必须由人工拍板并锁定',
      });
    }
  } else if (stageId === 'visual_constitution') {
    if (!project.visualConstitution.colorScript.trim()) {
      errors.push({ fieldPath: 'visualConstitution.colorScript', message: '色彩脚本不能为空' });
    }
    if (!project.visualConstitution.lightingRatio.trim()) {
      errors.push({ fieldPath: 'visualConstitution.lightingRatio', message: '光比档位不能为空' });
    }
    if (!project.visualConstitution.locked) {
      errors.push({ fieldPath: 'visualConstitution.locked', message: '视觉宪法尚未人工定稿锁定' });
    }
  } else if (stageId === 'episode_intake_breakdown' && episode) {
    if (!episode.inputScript.trim()) {
      errors.push({ fieldPath: `${episode.id}.inputScript`, message: '本集输入剧情不能为空' });
    }
    if (!episode.castConfirmed) {
      errors.push({ fieldPath: `${episode.id}.castConfirmed`, message: '本集出场表尚未人工确认' });
    }
    if (episode.scenes.length === 0) {
      errors.push({ fieldPath: `${episode.id}.scenes`, message: '本集至少需要拆出 1 个物理场次' });
    }
  } else if (stageId === 'director_storyboard' && episode) {
    for (const shot of episode.shots) {
      if (!shot.action.trim()) {
        errors.push({
          fieldPath: `${episode.id}.shots.${shot.code}.action`,
          message: `镜头 ${shot.code} 缺少动作与表演描述`,
        });
      }
      if (shot.durationSec <= 0) {
        errors.push({
          fieldPath: `${episode.id}.shots.${shot.code}.durationSec`,
          message: `镜头 ${shot.code} 时长必须大于 0`,
        });
      }
    }
  }

  return errors;
}

/**
 * Defense Line 2 & 3: Neutral Governance QA Engine executing Cartridge-registered rules + Memory audit + Dailies review (PRD 3.6).
 * Critical findings without a concrete suggestedFix are automatically downgraded to `warning` by code!
 */
export function runGovernanceQA(
  project: Project,
  cartridge: SkillCartridge | null
): QAIssue[] {
  const prevById = new Map(project.qaIssues.map((i) => [i.id, i]));
  const issues: QAIssue[] = [];

  const pushIssue = (raw: Omit<QAIssue, 'status' | 'downgradedFromCritical'>) => {
    const existing = prevById.get(raw.id);
    let severity = raw.severity;
    let downgradedFromCritical = false;
    if (severity === 'critical' && !raw.suggestedFix.trim()) {
      severity = 'warning';
      downgradedFromCritical = true;
    }
    issues.push({
      ...raw,
      severity,
      downgradedFromCritical,
      status: existing?.status === 'acknowledged' ? 'acknowledged' : 'open',
    });
  };

  if (!cartridge) {
    pushIssue({
      id: `qa-bare-machine-${project.id}`,
      ruleId: 'machine-bare-no-cartridge',
      source: 'rule_engine',
      category: '筹备期插带状态',
      severity: 'warning',
      title: '当前项目处于裸机立项模式（尚未插入卡带）',
      fieldPath: 'project.cartridgeId',
      targetType: 'project',
      targetId: project.id,
      targetLabel: '项目插带状态',
      evidence: '未插带状态下仅提供通用机器能力，未装载类型路由、预算与专属 QA 规则。',
      suggestedFix: '前往「筹备期与开机总门」从收纳包正式插入一套已发布卡带并钉死版本。',
    });
  }

  const assetIds = new Set(project.assets.map((a) => a.id));
  const colorKeywords = ['橄榄绿', '深炭灰', '炭灰', '卡其', '米色', '红', '白', '蓝', '绿', '黑', '黄'];

  for (const rule of cartridge?.qaRules ?? []) {
    if (rule.checkType === 'required_extension_field' && rule.targetFieldKey) {
      if (rule.targetFieldLevel === 'project') {
        const val = project.typeExtensions?.[rule.targetFieldKey] ?? '';
        if (!val.trim()) {
          pushIssue({
            id: `qa-ext-proj-${rule.targetFieldKey}`,
            ruleId: rule.id,
            source: 'cartridge_rule',
            category: rule.category,
            severity: rule.severity,
            title: rule.title,
            fieldPath: `project.typeExtensions.${rule.targetFieldKey}`,
            targetType: 'project',
            targetId: project.id,
            targetLabel: `卡带结构字段 · ${rule.targetFieldKey}`,
            evidence: rule.description,
            suggestedFix: '前往「筹备期」或「分集统筹」补全该卡带声明的必填结构字段。',
          });
        }
      } else if (rule.targetFieldLevel === 'episode') {
        for (const ep of project.episodes) {
          const val = ep.typeExtensions?.[rule.targetFieldKey] ?? '';
          if (!val.trim()) {
            pushIssue({
              id: `qa-ext-ep-${ep.id}-${rule.targetFieldKey}`,
              ruleId: rule.id,
              source: 'cartridge_rule',
              category: rule.category,
              severity: rule.severity,
              title: `${ep.id}：${rule.title}`,
              fieldPath: `${ep.id}.typeExtensions.${rule.targetFieldKey}`,
              targetType: 'episode',
              targetId: ep.id,
              episodeId: ep.id,
              targetLabel: `${ep.id} · ${ep.title}`,
              evidence: rule.description,
              suggestedFix: `前往「分集统筹与拆场」补充 ${ep.id} 的「${rule.targetFieldKey}」结构字段。`,
            });
          }
        }
      }
      continue;
    }

    if (rule.checkType === 'memory_audit') {
      const pendingCount = project.memory.pendingProposals.filter((p) => p.status === 'pending').length;
      const conflictCount = project.memory.pendingProposals.filter(
        (p) => p.status === 'pending' && Boolean(p.conflictWithFactId)
      ).length;
      if (pendingCount > 0) {
        pushIssue({
          id: `qa-memory-pending-${project.id}`,
          ruleId: rule.id,
          source: 'memory_audit',
          category: rule.category,
          severity: conflictCount > 0 ? 'critical' : 'warning',
          title:
            conflictCount > 0
              ? `记忆账本存在 ${conflictCount} 条锁定冲突提案（总待确认 ${pendingCount} 条）`
              : `记忆账本存在 ${pendingCount} 条待人工确认入账提案`,
          fieldPath: 'project.memory.pendingProposals',
          targetType: 'memory',
          targetId: project.id,
          targetLabel: '项目记忆账本',
          evidence:
            conflictCount > 0
              ? '部分杀青抽取状态与已锁定记忆发生冲突，已拦截等待导演裁决。'
              : '存在未入账的状态/空间记忆提案，可能影响下集场记单准确性。',
          suggestedFix: '前往「项目记忆与场记单」逐条核对出处并确认入账或否决。',
        });
      }
      continue;
    }

    for (const ep of project.episodes) {
      const sceneMap = new Map(ep.scenes.map((s) => [s.id, s]));

      if (rule.checkType === 'duration_budget_deviation' && cartridge && ep.shots.length > 0) {
        const totalSec = ep.shots.reduce((acc, sh) => acc + sh.durationSec, 0);
        const target = Math.max(15, project.targetDurationSec);
        const pct = Math.round((totalSec / target) * 100);
        if (pct > cartridge.budget.durationDeviationWarnPct) {
          pushIssue({
            id: `qa-budget-dur-${ep.id}`,
            ruleId: rule.id,
            source: 'cartridge_rule',
            category: rule.category,
            severity: pct > cartridge.budget.durationDeviationCriticalPct ? 'critical' : 'warning',
            title: `${ep.id} 累计时长 ${totalSec}s 超出目标 ${target}s（${pct}%）`,
            fieldPath: `${ep.id}.shots.durationSec`,
            targetType: 'episode',
            targetId: ep.id,
            episodeId: ep.id,
            targetLabel: `${ep.id} · 时长预算`,
            evidence: `卡带「${cartridge.manifest.name}」预算阈值为 ${cartridge.budget.durationDeviationWarnPct}% 警告 / ${cartridge.budget.durationDeviationCriticalPct}% 高危。`,
            suggestedFix: '压缩过渡镜头时长或合并重复叙事镜头，使其回归目标预算区间。',
          });
        }
        continue;
      }

      if (rule.checkType === 'undeclared_variation') {
        const darkConstitution = /夜|低键|冷灰蓝|暗/.test(project.visualConstitution.colorScript);
        for (const sc of ep.scenes) {
          const deviates =
            darkConstitution && /日光|正午|晴朗明亮/.test(`${sc.lightingNote} ${sc.timeOfDay}`);
          if (deviates && !sc.declaredVariation?.trim()) {
            pushIssue({
              id: `qa-undeclared-var-${ep.id}-${sc.id}`,
              ruleId: rule.id,
              source: 'cartridge_rule',
              category: rule.category,
              severity: 'warning',
              title: `${ep.id} 场景 ${sc.id} 光线偏离视觉宪法且未声明变奏`,
              fieldPath: `${ep.id}.scenes.${sc.id}.declaredVariation`,
              targetType: 'scene',
              targetId: sc.id,
              episodeId: ep.id,
              targetLabel: `${ep.id} / ${sc.id} · ${sc.title}`,
              evidence: `场次光线「${sc.lightingNote}」偏离全片视觉宪法基调，且未填写声明变奏理由。`,
              suggestedFix: '若为有意戏剧反差，请补写「声明变奏」；否则回调光线与视觉宪法对齐。',
              fixPayload: {
                type: 'declare_scene_variation',
                targetId: sc.id,
                episodeId: ep.id,
                patchSummary: '补充场景级声明变奏说明',
                value: '导演有意设计的光影反差变奏场次',
              },
            });
          }
        }
        continue;
      }

      if (rule.checkType === 'missing_asset_ref') {
        for (const shot of ep.shots) {
          const missing = shot.linkedAssetIds.filter((id) => !assetIds.has(id));
          if (missing.length > 0 || shot.linkedAssetIds.length === 0) {
            pushIssue({
              id: `qa-asset-ref-${ep.id}-${shot.id}`,
              ruleId: rule.id,
              source: 'cartridge_rule',
              category: rule.category,
              severity: missing.length > 0 ? 'critical' : 'warning',
              title:
                missing.length > 0
                  ? `${ep.id} ${shot.code} 引用了不存在的资产 ID`
                  : `${ep.id} ${shot.code} 尚未关联任何定版资产`,
              fieldPath: `${ep.id}.shots.${shot.code}.linkedAssetIds`,
              targetType: 'shot',
              targetId: shot.id,
              episodeId: ep.id,
              targetLabel: `${ep.id} / ${shot.code}`,
              evidence:
                missing.length > 0
                  ? `失效引用：${missing.join(', ')}`
                  : '镜头未关联角色/场景/道具资产，下游生成易产生视觉漂移。',
              suggestedFix: '清理失效引用并关联所属场次对应的锁定场景与主体资产。',
              fixPayload: {
                type: 'link_scene_location',
                targetId: shot.id,
                episodeId: ep.id,
                patchSummary: '自动关联所属场景资产并清理失效引用',
              },
            });
          }
        }
      }

      if (rule.checkType === 'wardrobe_conflict') {
        const subjectAssets = project.assets.filter(
          (a) => a.type === 'character' || a.type === 'wardrobe'
        );
        for (const shot of ep.shots) {
          const shotText = `${shot.action} ${shot.performance} ${shot.composition} ${shot.continuityNotes}`;
          for (const asset of subjectAssets) {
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
                id: `qa-wardrobe-${ep.id}-${shot.id}-${asset.id}`,
                ruleId: rule.id,
                source: 'cartridge_rule',
                category: rule.category,
                severity: 'critical',
                title: `${ep.id} ${shot.code} 服装描述与定版资产 ${asset.code} 冲突`,
                fieldPath: `${ep.id}.shots.${shot.code}.action`,
                targetType: 'shot',
                targetId: shot.id,
                episodeId: ep.id,
                targetLabel: `${ep.id} / ${shot.code}`,
                evidence: `资产 ${asset.name} 锁定服装为「${lockedWardrobe}」，但镜头中出现「${mentionedColor}」大衣/风衣描述。`,
                suggestedFix: `将镜头服装统一修正为资产 ${asset.code} 锁定的「${expectedColor}」。`,
                fixPayload: {
                  type: 'normalize_wardrobe',
                  targetId: shot.id,
                  episodeId: ep.id,
                  patchSummary: `将服装配色统一为 ${expectedColor}`,
                  value: `${mentionedColor}色=>${expectedColor}|${mentionedColor}=>${expectedColor}`,
                },
              });
            }
          }
        }
      }

      if (rule.checkType === 'scene_lighting_conflict') {
        for (const shot of ep.shots) {
          const sc = sceneMap.get(shot.sceneId);
          if (!sc) continue;
          const isNight = /夜|午夜|凌晨|深夜/.test(sc.timeOfDay);
          const hasDaylight = /正午阳光|烈日|白天强光|清晨阳光/.test(`${shot.lighting} ${shot.visualStyle}`);
          if (isNight && hasDaylight) {
            pushIssue({
              id: `qa-light-${ep.id}-${shot.id}`,
              ruleId: rule.id,
              source: 'cartridge_rule',
              category: rule.category,
              severity: 'critical',
              title: `${ep.id} ${shot.code} 光线时间与场景 ${sc.id} 冲突`,
              fieldPath: `${ep.id}.shots.${shot.code}.lighting`,
              targetType: 'shot',
              targetId: shot.id,
              episodeId: ep.id,
              targetLabel: `${ep.id} / ${shot.code}`,
              evidence: `场景 ${sc.id} 为「${sc.timeOfDay}」，但镜头光线写为「${shot.lighting}」。`,
              suggestedFix: `同步场景 ${sc.id} 光线规范：「${sc.lightingNote}」。`,
              fixPayload: {
                type: 'sync_shot_lighting',
                targetId: shot.id,
                episodeId: ep.id,
                patchSummary: '同步所属场景光线设定',
                value: sc.lightingNote,
              },
            });
          }
        }
      }

      if (rule.checkType === 'axis_eyeline_flip' || rule.checkType === 'action_continuity_break') {
        const byScene = new Map<string, Shot[]>();
        for (const sh of ep.shots) {
          const list = byScene.get(sh.sceneId) ?? [];
          list.push(sh);
          byScene.set(sh.sceneId, list);
        }
        for (const [sceneId, sceneShots] of byScene.entries()) {
          const sorted = [...sceneShots].sort((a, b) => a.order - b.order);
          for (let i = 1; i < sorted.length; i += 1) {
            const prev = sorted[i - 1];
            const curr = sorted[i];
            if (
              rule.checkType === 'axis_eyeline_flip' &&
              ((prev.axisSide === 'A侧（标准轴线内）' && curr.axisSide === 'B侧（跨轴反转）') ||
                (prev.axisSide === 'B侧（跨轴反转）' && curr.axisSide === 'A侧（标准轴线内）'))
            ) {
              pushIssue({
                id: `qa-axis-${ep.id}-${curr.id}`,
                ruleId: rule.id,
                source: 'cartridge_rule',
                category: rule.category,
                severity: 'critical',
                title: `${ep.id} ${curr.code} 相对前镜 ${prev.code} 存在 180° 越轴风险`,
                fieldPath: `${ep.id}.shots.${curr.code}.axisSide`,
                targetType: 'shot',
                targetId: curr.id,
                episodeId: ep.id,
                targetLabel: `${ep.id} / ${curr.code}`,
                evidence: `同属场景 ${sceneId}：前镜为「${prev.axisSide}」，本镜直接反转至「${curr.axisSide}」。`,
                suggestedFix: `将 ${curr.code} 回调至「A侧（标准轴线内）」保持空间与视线连贯。`,
                fixPayload: {
                  type: 'align_axis',
                  targetId: curr.id,
                  episodeId: ep.id,
                  patchSummary: '将镜头回调至 A侧（标准轴线内）',
                },
              });
            }
            if (rule.checkType === 'action_continuity_break') {
              const prevRemoved = /摘下耳机|放下耳机/.test(`${prev.action} ${prev.outPoint}`);
              const currWearing = /戴着耳机|耳机罩在耳/.test(`${curr.action} ${curr.inPoint}`);
              if (prevRemoved && currWearing) {
                pushIssue({
                  id: `qa-action-${ep.id}-${curr.id}`,
                  ruleId: rule.id,
                  source: 'cartridge_rule',
                  category: rule.category,
                  severity: 'warning',
                  title: `${ep.id} ${curr.code} 与前镜 ${prev.code} 存在穿戴/道具动作断裂`,
                  fieldPath: `${ep.id}.shots.${curr.code}.inPoint`,
                  targetType: 'shot',
                  targetId: curr.id,
                  episodeId: ep.id,
                  targetLabel: `${ep.id} / ${curr.code}`,
                  evidence: `前镜出点（${prev.outPoint}）与本镜入点动作冲突。`,
                  suggestedFix: '修正本镜入点动作描述，保持道具持握与穿戴状态连贯。',
                });
              }
            }
          }
        }
      }

      if (rule.checkType === 'shot_spec_contradiction') {
        for (const shot of ep.shots) {
          const text = `${shot.cameraPosition} ${shot.composition} ${shot.action}`;
          if (shot.cameraMovement === '固定机位' && /(高速跟拍|快速推轨|剧烈晃动手持)/.test(text)) {
            pushIssue({
              id: `qa-contradict-${ep.id}-${shot.id}`,
              ruleId: rule.id,
              source: 'cartridge_rule',
              category: rule.category,
              severity: 'critical',
              title: `${ep.id} ${shot.code} 固定机位与动态跟拍描述矛盾`,
              fieldPath: `${ep.id}.shots.${shot.code}.cameraMovement`,
              targetType: 'shot',
              targetId: shot.id,
              episodeId: ep.id,
              targetLabel: `${ep.id} / ${shot.code}`,
              evidence: 'cameraMovement 为「固定机位」，但动作文本描述了高速跟拍/推轨。',
              suggestedFix: '将运镜方式统一为「手持跟拍」或修正动作文本。',
              fixPayload: {
                type: 'fix_shot_contradiction',
                targetId: shot.id,
                episodeId: ep.id,
                patchSummary: '将运镜规格统一为「手持跟拍」',
              },
            });
          }
        }
      }

      if (rule.checkType === 'prompt_stale_or_incomplete') {
        for (const shot of ep.shots) {
          const staleCheck = isPromptStale(project, ep, shot, cartridge);
          const active = getActivePromptVersion(shot);
          const missingConstraint =
            !active ||
            !active.negativeConstraints.trim() ||
            !active.continuityConstraints.trim();
          if (staleCheck.stale || missingConstraint) {
            pushIssue({
              id: `qa-prompt-${ep.id}-${shot.id}`,
              ruleId: rule.id,
              source: 'cartridge_rule',
              category: rule.category,
              severity: missingConstraint ? 'critical' : 'warning',
              title: missingConstraint
                ? `${ep.id} ${shot.code} 生效 Prompt 缺少负面或连续性约束`
                : `${ep.id} ${shot.code} 生效 Prompt 已过期（sourceHash 失步）`,
              fieldPath: `${ep.id}.shots.${shot.code}.promptVersions`,
              targetType: 'prompt',
              targetId: shot.id,
              episodeId: ep.id,
              targetLabel: `${ep.id} / ${shot.code} · v${shot.activePromptVersion}`,
              evidence: missingConstraint
                ? '生效版本缺少必填的负面约束或连续性锁定。'
                : `分镜字段已变更（当前哈希 ${staleCheck.currentHash} ≠ 生效词哈希 ${staleCheck.promptHash}）。`,
              suggestedFix: '运行确定性编译器重新生成同步版本并派生完整负面约束。',
              fixPayload: {
                type: 'recompile_prompt',
                targetId: shot.id,
                episodeId: ep.id,
                patchSummary: `确定性重编译 ${shot.code} Master Prompt`,
              },
            });
          }
        }
      }

      if (rule.checkType === 'negative_overload' && cartridge) {
        for (const shot of ep.shots) {
          const derived = deriveNegativeConstraints(project, shot, cartridge);
          if (derived.items.length > cartridge.budget.negativeConstraintMaxCount + 2) {
            pushIssue({
              id: `qa-neg-overload-${ep.id}-${shot.id}`,
              ruleId: rule.id,
              source: 'cartridge_rule',
              category: rule.category,
              severity: 'warning',
              title: `${ep.id} ${shot.code} 负面约束条目过载（${derived.items.length} 条）`,
              fieldPath: `${ep.id}.shots.${shot.code}.manualNegativeAdditions`,
              targetType: 'prompt',
              targetId: shot.id,
              episodeId: ep.id,
              targetLabel: `${ep.id} / ${shot.code}`,
              evidence: `超出卡带预算上限（${cartridge.budget.negativeConstraintMaxCount} 条），可能导致模型指令稀释。`,
              suggestedFix: '精简手填附加负面项，保留最关键的防漂移约束。',
            });
          }
        }
      }

      if (rule.checkType === 'dailies_unreviewed_or_rejected') {
        for (const shot of ep.shots) {
          const takes = ep.takes.filter((t) => t.shotId === shot.id);
          const latestTake = takes.sort((a, b) => b.takeNumber - a.takeNumber)[0];
          if (latestTake && latestTake.reviewStatus === 'rejected') {
            pushIssue({
              id: `qa-take-rejected-${ep.id}-${shot.id}`,
              ruleId: rule.id,
              source: 'dailies_review',
              category: rule.category,
              severity: 'critical',
              title: `${ep.id} ${shot.code} 毛片 Take #${latestTake.takeNumber} 审片被打回重拍`,
              fieldPath: `${ep.id}.takes.${latestTake.id}`,
              targetType: 'take',
              targetId: shot.id,
              episodeId: ep.id,
              targetLabel: `${ep.id} / ${shot.code} · Take #${latestTake.takeNumber}`,
              evidence: `打回原因：${latestTake.rejectionReason || '未满足分镜契约或视觉宪法'}`,
              suggestedFix: '修正分镜或重跑外部生成后登记新 Take 并再次审片。',
            });
          }
        }
      }
    }
  }

  // Always check unresolved Key Decisions in Visual Constitution
  for (const dec of project.visualConstitution.keyDecisions) {
    if (dec.status === '待决策') {
      pushIssue({
        id: `qa-decision-${dec.id}`,
        ruleId: 'machine-unresolved-decision',
        source: 'rule_engine',
        category: '未解决的创作决策',
        severity: 'warning',
        title: `视觉宪法存在待拍板决策：${dec.topic}`,
        fieldPath: `visualConstitution.keyDecisions.${dec.id}`,
        targetType: 'decision',
        targetId: dec.id,
        targetLabel: `视觉宪法 · ${dec.topic}`,
        evidence: `决策「${dec.decision}」仍为待决策状态。`,
        suggestedFix: '经人工确认后将该决策标记为已锁定。',
        fixPayload: {
          type: 'lock_decision',
          targetId: dec.id,
          patchSummary: `锁定决策「${dec.topic}」`,
        },
      });
    }
  }

  for (const prev of project.qaIssues) {
    if (prev.source === 'ai_review' && prev.status !== 'resolved') {
      issues.push(prev);
    }
  }

  return issues;
}

/**
 * Applies a human-confirmed QA fix cleanly (PRD 8: AI/QA never silently mutates data).
 */
export function applyConfirmedQAFix(
  project: Project,
  cartridge: SkillCartridge | null,
  issueId: string
): Project {
  const issue = project.qaIssues.find((i) => i.id === issueId);
  if (!issue || !issue.fixPayload) return project;

  const { type, targetId, episodeId, value } = issue.fixPayload;
  const now = new Date().toISOString();
  let updated: Project = { ...project, updatedAt: now };

  const mapEpisode = (fn: (ep: Episode) => Episode) => ({
    ...updated,
    episodes: updated.episodes.map((ep) =>
      !episodeId || ep.id === episodeId ? fn(ep) : ep
    ),
  });

  if (type === 'lock_decision') {
    updated = {
      ...updated,
      visualConstitution: {
        ...updated.visualConstitution,
        keyDecisions: updated.visualConstitution.keyDecisions.map((d) =>
          d.id === targetId ? { ...d, status: '已锁定', updatedAt: now } : d
        ),
      },
    };
  } else if (type === 'align_axis') {
    updated = mapEpisode((ep) => ({
      ...ep,
      shots: ep.shots.map((s) =>
        s.id === targetId
          ? {
              ...s,
              axisSide: 'A侧（标准轴线内）',
              blocking: { ...s.blocking, cameraY: Math.max(62, s.blocking.cameraY) },
            }
          : s
      ),
    }));
  } else if (type === 'sync_shot_lighting' && value) {
    updated = mapEpisode((ep) => ({
      ...ep,
      shots: ep.shots.map((s) => (s.id === targetId ? { ...s, lighting: value } : s)),
    }));
  } else if (type === 'link_scene_location') {
    updated = mapEpisode((ep) => ({
      ...ep,
      shots: ep.shots.map((s) => {
        if (s.id !== targetId) return s;
        const valid = s.linkedAssetIds.filter((id) => updated.assets.some((a) => a.id === id));
        const sc = ep.scenes.find((scene) => scene.id === s.sceneId);
        if (sc?.locationAssetId && !valid.includes(sc.locationAssetId)) {
          valid.unshift(sc.locationAssetId);
        }
        return { ...s, linkedAssetIds: valid };
      }),
    }));
  } else if (type === 'normalize_wardrobe' && value) {
    const pairs = value.split('|').map((entry) => entry.split('=>'));
    updated = mapEpisode((ep) => ({
      ...ep,
      shots: ep.shots.map((s) => {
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
        return { ...s, action: nextAction, composition: nextComp, continuityNotes: nextCont };
      }),
    }));
  } else if (type === 'fix_shot_contradiction') {
    updated = mapEpisode((ep) => ({
      ...ep,
      shots: ep.shots.map((s) => (s.id === targetId ? { ...s, cameraMovement: '手持跟拍' } : s)),
    }));
  } else if (type === 'declare_scene_variation' && value) {
    updated = mapEpisode((ep) => ({
      ...ep,
      scenes: ep.scenes.map((sc) =>
        sc.id === targetId ? { ...sc, declaredVariation: value } : sc
      ),
    }));
  } else if (type === 'recompile_prompt') {
    updated = mapEpisode((ep) => ({
      ...ep,
      shots: ep.shots.map((s) => {
        if (s.id !== targetId) return s;
        const compiled = compileShotPrompt(updated, ep, s, cartridge);
        const nextVer = s.promptVersions.reduce((m, pv) => Math.max(m, pv.version), 0) + 1;
        return {
          ...s,
          staleReason: undefined,
          activePromptVersion: nextVer,
          promptVersions: [
            ...s.promptVersions,
            {
              id: `pv-${s.id}-v${nextVer}`,
              version: nextVer,
              createdAt: now,
              author: '确定性编译器（人工确认）',
              note: '响应 QA 检查重新确定性编译同步版本',
              sourceHash: compiled.sourceHash,
              isManualOverride: false,
              masterPrompt: compiled.masterPrompt,
              negativeConstraints: compiled.negativeConstraints,
              continuityConstraints: compiled.continuityConstraints,
            },
          ],
        };
      }),
    }));
  }

  return {
    ...updated,
    qaIssues: runGovernanceQA(updated, cartridge),
    activityLog: [
      {
        id: `act-${Date.now().toString(36)}`,
        timestamp: now,
        actor: '创作者（QA 确认）',
        category: 'qa',
        summary: `已人工确认并应用修复：${issue.title}`,
      },
      ...updated.activityLog,
    ],
  };
}

/**
 * Dailies / Take Review Engine (PRD v1.1 Section 3.6 & 5.2).
 * Evaluates a returned take against Shot Contract (axis, eyeline, asset consistency) and
 * Visual Constitution (palette/lighting alignment).
 * Any hard defect rejects the take and increments stage revision count (capped at 3).
 */
export function evaluateAndRecordTakeReview(
  project: Project,
  cartridge: SkillCartridge | null,
  episodeId: string,
  takeId: string
): {
  status: 'approved' | 'rejected';
  reasons: string[];
  escalateToHuman: boolean;
  updatedProject: Project;
} {
  const episode = project.episodes.find((ep) => ep.id === episodeId);
  const take = episode?.takes.find((t) => t.id === takeId);
  const shot = episode?.shots.find((s) => s.id === take?.shotId);

  if (!episode || !take || !shot) {
    throw new Error('未找到对应的分集、镜头或毛片 Take。');
  }

  const reasons: string[] = [];
  if (take.axisObserved !== shot.axisSide) {
    reasons.push(`越轴穿帮：毛片实测为「${take.axisObserved}」，违背分镜契约「${shot.axisSide}」`);
  }
  if (take.eyelineObserved !== shot.eyelineDirection) {
    reasons.push(`视线不匹配：毛片实测「${take.eyelineObserved}」，违背分镜契约「${shot.eyelineDirection}」`);
  }
  if (!take.assetConsistent) {
    reasons.push('资产穿帮：人物服装/道具状态与定版参考权威不一致');
  }
  if (!take.paletteAligned) {
    reasons.push('偏离视觉宪法：色板、光比或色温与定稿宪法不符');
  }

  const status: 'approved' | 'rejected' = reasons.length === 0 ? 'approved' : 'rejected';
  const currentRev = episode.stageRevisions.dailies_review ?? 0;
  const nextRev = status === 'rejected' ? currentRev + 1 : currentRev;
  const maxRev = getStageDefinition('dailies_review').maxRevisions;
  const escalateToHuman = nextRev >= maxRev && status === 'rejected';
  const now = new Date().toISOString();

  const updatedBase: Project = {
    ...project,
    updatedAt: now,
    episodes: project.episodes.map((ep) =>
      ep.id !== episodeId
        ? ep
        : {
            ...ep,
            stageRevisions: { ...ep.stageRevisions, dailies_review: nextRev },
            takes: ep.takes.map((t) =>
              t.id === takeId
                ? {
                    ...t,
                    reviewStatus: status,
                    rejectionReason: reasons.length > 0 ? reasons.join('；') : undefined,
                    reviewedAt: now,
                  }
                : t
            ),
          }
    ),
    activityLog: [
      {
        id: `act-${Date.now().toString(36)}`,
        timestamp: now,
        actor: '审片校验通道',
        category: 'dailies',
        summary:
          status === 'approved'
            ? `${episode.id} ${shot.code} Take #${take.takeNumber} 审片通过（轴线/视线/资产/宪法全匹配）。`
            : `${episode.id} ${shot.code} Take #${take.takeNumber} 审片打回重拍（第 ${nextRev}/${maxRev} 次）：${reasons.join('；')}${
                escalateToHuman ? '【已达上限，升级人工介入】' : ''
              }`,
      },
      ...project.activityLog,
    ],
  };

  return {
    status,
    reasons,
    escalateToHuman,
    updatedProject: {
      ...updatedBase,
      qaIssues: runGovernanceQA(updatedBase, cartridge),
    },
  };
}

/**
 * Single Unified Checkpoint Write Gateway (PRD v1.1 Section 3.6).
 * Hard error if attempting to write `completed` on a `gated` stage without `humanApproved: true`.
 * Old checkpoints are archived append-only into `checkpointHistory`.
 */
export function writeCheckpoint(
  project: Project,
  params: {
    stageId: PipelineStageId;
    episodeId?: string;
    status: CheckpointRecord['status'];
    completedUnits: string[];
    humanApproved: boolean;
    notes?: string;
  }
): Project {
  const stageDef = getStageDefinition(params.stageId);
  if (stageDef.checkpointPolicy === 'gated' && params.status === 'completed' && !params.humanApproved) {
    throw new Error(
      `硬错误拦截：阶段「${stageDef.label}」为 gated 人工关卡，未获人工批准严禁写入 completed 检查点。`
    );
  }

  const now = new Date().toISOString();
  const prevSame = project.checkpoints.find(
    (c) => c.stageId === params.stageId && c.episodeId === params.episodeId
  );

  const record: CheckpointRecord = {
    id: `CKP-${Date.now().toString(36).toUpperCase()}`,
    level: stageDef.level,
    episodeId: params.episodeId,
    stageId: params.stageId,
    status: params.status,
    artifactHash: computeDeterministicHash(
      JSON.stringify({
        stageId: params.stageId,
        episodeId: params.episodeId,
        completedUnits: params.completedUnits,
        updatedAt: project.updatedAt,
      })
    ),
    completedUnits: params.completedUnits,
    humanApproved: params.humanApproved,
    revisionCount: (prevSame?.revisionCount ?? 0) + (params.status === 'needs_revision' ? 1 : 0),
    notes: params.notes,
    writtenAt: now,
  };

  const remaining = project.checkpoints.filter(
    (c) => !(c.stageId === params.stageId && c.episodeId === params.episodeId)
  );

  return {
    ...project,
    currentStage: params.stageId,
    updatedAt: now,
    checkpoints: [record, ...remaining],
    checkpointHistory: prevSame ? [prevSame, ...project.checkpointHistory] : project.checkpointHistory,
  };
}
