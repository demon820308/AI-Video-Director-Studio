import type {
  Asset,
  AssetImageAudit,
  AssetSpecAuditCheck,
  AssetStateVariant,
  AssetSubPart,
  AssetType,
  AssetVisualFactSheet,
  CartridgeAssetGranularityPolicy,
  Episode,
  LlmImageAttachment,
  Project,
  Scene,
  SkillCartridge,
} from '../types/studio';
import { computeDeterministicHash, MINIMAX_H3_SHOT_FIELD_RULE } from './compileEngine';

export interface AssetLockGateResult {
  passed: boolean;
  stale: boolean;
  blockers: string[];
}

export interface VisualProvenanceViolation {
  id: string;
  targetType: 'scene' | 'shot';
  targetId: string;
  targetLabel: string;
  episodeId: string;
  fieldPath: string;
  category: '外貌' | '颜色' | '空间' | '材质' | '事实表缺失';
  ungroundedTerm: string;
  detail: string;
}

export interface SceneSpatialInheritanceIssue {
  id: string;
  kind: 'unbound' | 'missing_location_facts' | 'spatial_drift' | 'cross_scene_drift';
  episodeId: string;
  sceneId: string;
  sceneTitle: string;
  locationAssetId?: string;
  detail: string;
}

export interface AssetGranularityIssue {
  id: string;
  assetId: string;
  assetCode: string;
  assetName: string;
  kind: 'missing_basis' | 'static_subpart_should_fold' | 'prop_granularity_overload';
  detail: string;
}

const AUDIT_DIMENSIONS_BY_TYPE: Record<AssetType, string[]> = {
  character: ['脸型与五官', '发型与发色', '服装版型', '服装颜色'],
  wardrobe: ['发型与发色', '服装版型', '服装颜色'],
  location: ['空间结构与地标', '主光源与光影方向', '左右平面参照与门位'],
  prop: ['基底材质', '尺寸与比例', '磨损与表面特征'],
  visual_ref: ['构图与影调', '色彩与光影规范'],
};

const COLOR_TOKENS = [
  '深炭灰',
  '橄榄绿',
  '米白色',
  '深蓝色',
  '浅蓝色',
  '天蓝色',
  '浅灰色',
  '深灰色',
  '银灰色',
  '亮红色',
  '酒红色',
  '咖啡色',
  '深褐色',
  '藏青色',
  '炭灰',
  '藏青',
  '卡其',
  '米白',
  '米色',
  '深蓝',
  '浅蓝',
  '浅灰',
  '深灰',
  '银灰',
  '银色',
  '深褐',
  '棕色',
  '亮红',
  '酒红',
  '大红',
  '红色',
  '橙色',
  '金黄',
  '金色',
  '黄色',
  '墨绿',
  '翠绿',
  '绿色',
  '紫色',
  '粉色',
  '纯黑',
  '黑色',
  '纯白',
  '白色',
  '霓虹',
  '荧光',
];

const SPATIAL_LANDMARKS = ['落地窗', '雨窗', '窗', '铁门', '大门', '门', '电话亭', '控制台', '楼梯', '阶梯', '吧台', '桌台'];

export function getAuditDimensionsForAssetType(type: AssetType): string[] {
  return AUDIT_DIMENSIONS_BY_TYPE[type] ?? AUDIT_DIMENSIONS_BY_TYPE.prop;
}

export function computeAssetImageHash(
  asset: Pick<Asset, 'referenceImageUrl' | 'referenceStorageKey'>
): string {
  const basis = (asset.referenceStorageKey || '').trim() || (asset.referenceImageUrl || '').trim();
  if (!basis) return 'NO_IMAGE';
  return computeDeterministicHash(basis);
}

export function computeAssetSpecHash(
  asset: Pick<Asset, 'type' | 'summary' | 'attributes'>
): string {
  const sortedAttrs = Object.entries(asset.attributes ?? {})
    .filter(([, v]) => Boolean(v?.trim()))
    .sort(([a], [b]) => a.localeCompare(b));
  return computeDeterministicHash(
    JSON.stringify({
      type: asset.type,
      summary: (asset.summary || '').trim(),
      attributes: sortedAttrs,
    })
  );
}

export function buildAssetImageBaselineRef(asset: Pick<Asset, 'code' | 'version'> & Pick<Asset, 'referenceImageUrl' | 'referenceStorageKey'>): string {
  return `${asset.code} v${asset.version} 定版图实测 (${computeAssetImageHash(asset)})`;
}

export function extractVerifiedDescriptorsFromFacts(facts: AssetVisualFactSheet): string[] {
  const raw: string[] = [];
  if (facts.characterFacts) {
    raw.push(
      facts.characterFacts.faceAndFeatures,
      facts.characterFacts.hairStyleAndColor,
      facts.characterFacts.bodyProportion,
      facts.characterFacts.outfitCutAndColor
    );
  }
  if (facts.locationFacts) {
    raw.push(
      facts.locationFacts.leftRightAnchors,
      facts.locationFacts.doorWindowPositions,
      facts.locationFacts.furnitureOrientation,
      facts.locationFacts.lightSources,
      facts.locationFacts.depthLayout,
      facts.locationFacts.axisBaseline
    );
  }
  if (facts.propFacts) {
    raw.push(
      facts.propFacts.actualSizeRatio,
      facts.propFacts.actualColorFinish,
      facts.propFacts.wearAndDamageLocations,
      facts.propFacts.surfaceText
    );
  }
  return Array.from(
    new Set(
      raw
        .map((item) => item.trim())
        .filter(Boolean)
    )
  );
}

function findColorTokens(text: string): string[] {
  if (!text) return [];
  const found: string[] = [];
  let cursor = text;
  for (const token of COLOR_TOKENS) {
    if (cursor.includes(token)) {
      found.push(token);
      cursor = cursor.split(token).join(' ');
    }
  }
  return found;
}

function colorsCompatible(a: string, b: string): boolean {
  const norm = (s: string) => s.replace(/色$/, '');
  const na = norm(a);
  const nb = norm(b);
  if (na === nb) return true;
  if (na.includes(nb) || nb.includes(na)) return true;
  const groups = [
    ['黑', '纯黑'],
    ['白', '纯白', '米白', '米'],
    ['灰', '深炭灰', '炭灰', '深灰', '浅灰', '银灰', '银'],
    ['蓝', '深蓝', '浅蓝', '天蓝', '藏青'],
    ['绿', '橄榄绿', '墨绿', '翠绿'],
    ['红', '亮红', '酒红', '大红'],
    ['棕', '褐', '深褐', '咖啡', '卡其'],
    ['黄', '金黄', '金'],
  ];
  return groups.some((g) => g.includes(na) && g.includes(nb));
}

function extractLandmarkSide(text: string, landmark: string): 'left' | 'right' | null {
  if (!text || !text.includes(landmark)) return null;
  const escaped = landmark.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let hasLeft = false;
  let hasRight = false;

  // 1. Unambiguous explicit forms: "窗在左" / "门位于右侧" / "左侧落地窗" / "在右侧的门"
  const explicitLeft = new RegExp(
    `(?:${escaped}[^，。；;\\s\\n]{0,3}(?:在|居|偏|位于)左|(?:^|[，。；;、\\s在居偏位于])左(?:侧|边|方)(?:的)?[^，。；;\\s左右]{0,4}${escaped})`
  );
  const explicitRight = new RegExp(
    `(?:${escaped}[^，。；;\\s\\n]{0,3}(?:在|居|偏|位于)右|(?:^|[，。；;、\\s在居偏位于])右(?:侧|边|方)(?:的)?[^，。；;\\s左右]{0,4}${escaped})`
  );
  if (explicitLeft.test(text)) hasLeft = true;
  if (explicitRight.test(text)) hasRight = true;

  // 2. Compact shorthand forms ("左窗右门" vs "窗左门右") when explicit markers didn't match
  if (!hasLeft && !hasRight) {
    const trimmed = text.trim();
    const prefixShorthand = /^[左右]/.test(trimmed);
    const bareLeft = prefixShorthand
      ? new RegExp(`左(?:侧|边|方)?${escaped}`)
      : new RegExp(`${escaped}左`);
    const bareRight = prefixShorthand
      ? new RegExp(`右(?:侧|边|方)?${escaped}`)
      : new RegExp(`${escaped}右`);
    if (bareLeft.test(trimmed)) hasLeft = true;
    if (bareRight.test(trimmed)) hasRight = true;
  }

  if (hasLeft && !hasRight) return 'left';
  if (hasRight && !hasLeft) return 'right';
  return null;
}

/**
 * A1: Detects deterministic conflicts between an asset's text spec (summary/attributes)
 * and its measured visualFacts (e.g. clothing color, hair color, prop material/color, location left/right).
 */
export function detectSpecVsVisualFactConflict(asset: Asset): string[] {
  const facts = asset.visualFacts;
  if (!facts) return [];
  const conflicts: string[] = [];

  if ((asset.type === 'character' || asset.type === 'wardrobe') && facts.characterFacts) {
    const outfitSpec = [
      asset.attributes['服装'],
      asset.attributes['主套装'],
      asset.attributes['上衣'],
      asset.attributes['下装'],
      asset.summary,
    ]
      .filter(Boolean)
      .join(' ');
    const specColors = findColorTokens(outfitSpec);
    const factColors = findColorTokens(facts.characterFacts.outfitCutAndColor);
    if (
      specColors.length > 0 &&
      factColors.length > 0 &&
      !specColors.some((sc) => factColors.some((fc) => colorsCompatible(sc, fc)))
    ) {
      conflicts.push(
        `服装颜色偏离：文字规格为「${specColors.join('、')}」，视觉事实表实测为「${facts.characterFacts.outfitCutAndColor}」`
      );
    }

    const hairSpec = [
      asset.attributes['面部与发型'],
      asset.attributes['外貌特征'],
      asset.attributes['发型'],
    ]
      .filter(Boolean)
      .join(' ');
    const specHairColors = findColorTokens(hairSpec);
    const factHairColors = findColorTokens(facts.characterFacts.hairStyleAndColor);
    if (
      specHairColors.length > 0 &&
      factHairColors.length > 0 &&
      !specHairColors.some((sc) => factHairColors.some((fc) => colorsCompatible(sc, fc)))
    ) {
      conflicts.push(
        `发型发色偏离：文字规格为「${specHairColors.join('、')}」，视觉事实表实测为「${facts.characterFacts.hairStyleAndColor}」`
      );
    }
  }

  if (asset.type === 'location' && facts.locationFacts) {
    const specLayout = [
      asset.attributes['空间布局'],
      asset.attributes['平面关系'],
      asset.summary,
    ]
      .filter(Boolean)
      .join(' ');
    const factLayout = `${facts.locationFacts.leftRightAnchors}；${facts.locationFacts.doorWindowPositions}`;
    for (const lm of SPATIAL_LANDMARKS) {
      const specSide = extractLandmarkSide(specLayout, lm);
      const factSide = extractLandmarkSide(factLayout, lm);
      if (specSide && factSide && specSide !== factSide) {
        conflicts.push(
          `场景左右平面冲突：文字规格将「${lm}」置于${specSide === 'left' ? '左' : '右'}侧，实测事实表为${factSide === 'left' ? '左' : '右'}侧`
        );
        break;
      }
    }
  }

  if (asset.type === 'prop' && facts.propFacts) {
    const propSpec = [
      asset.attributes['材质颜色'],
      asset.attributes['基底材质'],
      asset.summary,
    ]
      .filter(Boolean)
      .join(' ');
    const specColors = findColorTokens(propSpec);
    const factColors = findColorTokens(facts.propFacts.actualColorFinish);
    if (
      specColors.length > 0 &&
      factColors.length > 0 &&
      !specColors.some((sc) => factColors.some((fc) => colorsCompatible(sc, fc)))
    ) {
      conflicts.push(
        `道具外观配色偏离：文字规格为「${specColors.join('、')}」，实测事实表为「${facts.propFacts.actualColorFinish}」`
      );
    }
  }

  return conflicts;
}

/**
 * A1 + A2 + A5 Image Lock Gate evaluator.
 * Blocks locking or Greenlight when reference image is missing, audit failed/stale,
 * visualFacts are incomplete, or location spatial baseline (A5) is missing.
 */
export function evaluateAssetImageLockGate(asset: Asset): AssetLockGateResult {
  const blockers: string[] = [];
  let stale = false;

  if (!asset.referenceAuthority?.trim()) {
    blockers.push('缺少「参考权威说明」');
  }

  const hasImage = Boolean(asset.referenceImageUrl?.trim() || asset.referenceStorageKey?.trim());
  if (!hasImage) {
    blockers.push('尚未生成或上传参考图，无法通过图定版门（A1）');
  }

  const currentImageHash = computeAssetImageHash(asset);
  const currentSpecHash = computeAssetSpecHash(asset);
  const audit = asset.imageAudit;

  if (!audit) {
    blockers.push('尚未执行「图与文字规格逐项对账」（A1）');
  } else {
    if (hasImage && audit.sourceImageHash !== currentImageHash) {
      stale = true;
      blockers.push('参考图已更换，原有对账记录已过期，必须重新看图对账（A1）');
    }
    if (audit.sourceSpecHash !== currentSpecHash) {
      stale = true;
      blockers.push('文字规格已修改，须重新与定版图核对一致（A1）');
    }
    if (audit.status === 'rejected') {
      blockers.push(
        audit.discrepancies.length > 0
          ? `图实对账未通过：${audit.discrepancies.join('；')}`
          : '图实对账判定偏离规格，禁止定版（A1）'
      );
    } else if (audit.status !== 'passed') {
      blockers.push('图实对账尚未通过（当前为待审状态）');
    }

    const failedChecks = audit.checks.filter((c) => !c.matched || !c.observedInImage.trim());
    if (failedChecks.length > 0) {
      blockers.push(
        `存在偏离或未填写实测项：${failedChecks.map((c) => c.dimension).join('、')}`
      );
    }

    const requiredDims = getAuditDimensionsForAssetType(asset.type);
    const coveredDims = new Set(audit.checks.map((c) => c.dimension.trim()));
    const missingDims = requiredDims.filter((d) => !coveredDims.has(d));
    if (missingDims.length > 0) {
      blockers.push(`对账维度缺项：${missingDims.join('、')}`);
    }
  }

  const facts = asset.visualFacts;
  if (!facts) {
    blockers.push('缺少结构化视觉事实表（A2）');
  } else {
    if (!facts.sourceRef?.trim()) {
      blockers.push('视觉事实表缺少出处标引 sourceRef（A2）');
    }
    if (hasImage && facts.sourceImageHash !== currentImageHash) {
      stale = true;
      blockers.push('视觉事实表对应旧图版本，须基于当前参考图重新提取事实表（A2）');
    }
    if ((asset.type === 'character' || asset.type === 'wardrobe') && facts.characterFacts) {
      const cf = facts.characterFacts;
      const missing: string[] = [];
      if (asset.type === 'character' && !cf.faceAndFeatures?.trim()) missing.push('脸型五官');
      if (!cf.hairStyleAndColor?.trim()) missing.push('发型发色');
      if (!cf.bodyProportion?.trim()) missing.push('体态比例');
      if (!cf.outfitCutAndColor?.trim()) missing.push('服装真实颜色与版型');
      if (missing.length > 0) blockers.push(`人物视觉事实表缺项：${missing.join('、')}`);
    } else if (asset.type === 'character' || asset.type === 'wardrobe') {
      blockers.push('缺少人物视觉事实表实测字段（characterFacts）');
    }

    if (asset.type === 'location') {
      const lf = facts.locationFacts;
      if (!lf) {
        blockers.push('缺少场景空间实测事实表（locationFacts，A2/A5）');
      } else {
        const missing: string[] = [];
        if (!lf.leftRightAnchors?.trim()) missing.push('左右参照');
        if (!lf.doorWindowPositions?.trim()) missing.push('门窗方位');
        if (!lf.lightSources?.trim()) missing.push('光源位置');
        if (!lf.axisBaseline?.trim()) missing.push('180°轴线基准');
        if (missing.length > 0) {
          blockers.push(`场景平面关系一次定版缺项（A5）：${missing.join('、')}`);
        }
      }
    }

    if (asset.type === 'prop') {
      const pf = facts.propFacts;
      if (!pf) {
        blockers.push('缺少道具实测视觉事实表（propFacts，A2）');
      } else {
        const missing: string[] = [];
        if (!pf.actualSizeRatio?.trim()) missing.push('尺寸比例');
        if (!pf.actualColorFinish?.trim()) missing.push('颜色与材质');
        if (!pf.wearAndDamageLocations?.trim()) missing.push('磨损位置');
        if (missing.length > 0) blockers.push(`道具视觉事实表缺项：${missing.join('、')}`);
      }
    }
  }

  for (const conflict of detectSpecVsVisualFactConflict(asset)) {
    blockers.push(conflict);
  }

  return {
    passed: blockers.length === 0,
    stale,
    blockers,
  };
}

/**
 * Executes A1 Asset Lock Gate: refuses to mark `已定版` unless image-vs-spec audit
 * and visual fact sheet are complete, aligned, and unconflicted.
 */
export function lockAssetWithGate(
  project: Project,
  assetId: string
): { ok: boolean; error?: string; blockers: string[]; updatedProject: Project } {
  const asset = project.assets.find((a) => a.id === assetId);
  if (!asset) {
    return {
      ok: false,
      error: '未找到待定版资产',
      blockers: ['未找到对应资产'],
      updatedProject: project,
    };
  }

  const gate = evaluateAssetImageLockGate(asset);
  if (!gate.passed) {
    return {
      ok: false,
      error: `图定版门拦截（${asset.code} ${asset.name}）：${gate.blockers.join('；')}`,
      blockers: gate.blockers,
      updatedProject: project,
    };
  }

  const now = new Date().toISOString();
  const updatedAssets = project.assets.map((a) =>
    a.id === assetId
      ? {
          ...a,
          status: '已定版' as const,
          humanConfirmed: true,
          factAuthorityMode: 'image_visual_facts' as const,
          staleReason: undefined,
          version: a.staleReason ? a.version + 1 : a.version,
          updatedAt: now,
        }
      : a
  );

  return {
    ok: true,
    blockers: [],
    updatedProject: {
      ...project,
      updatedAt: now,
      assets: updatedAssets,
      activityLog: [
        {
          id: `act-${Date.now().toString(36)}`,
          timestamp: now,
          actor: '图定版门（A1/A2）',
          category: 'gate',
          summary: `资产 ${asset.code}「${asset.name}」通过图实逐项对账并定版，视觉事实表成为唯一事实源。`,
        },
        ...project.activityLog,
      ],
    },
  };
}

/**
 * Resets lock & marks verification stale whenever an asset's image is replaced.
 */
export function applyAssetImageReplacement(
  asset: Asset,
  nextUrl: string,
  nextStorageKey?: string,
  now = new Date().toISOString()
): Asset {
  const prevBasis = (asset.referenceStorageKey || '').trim() || (asset.referenceImageUrl || '').trim();
  const nextBasis = (nextStorageKey || '').trim() || nextUrl.trim();
  const imageChanged = prevBasis !== nextBasis;
  return {
    ...asset,
    referenceImageUrl: nextUrl,
    ...(nextStorageKey !== undefined ? { referenceStorageKey: nextStorageKey } : {}),
    ...(imageChanged && asset.status === '已定版'
      ? {
          status: '审核中' as const,
          humanConfirmed: false,
          factAuthorityMode: undefined,
          staleReason: '参考图已更新，须重新通过图定版门对账（A1）',
        }
      : {}),
    updatedAt: now,
  };
}

/**
 * A1 remediation: when image deviates from text spec but director decides the image
 * is preferred ("不符则重生或修规格"), updates text spec index from measured visualFacts
 * and marks checks matching the updated spec.
 */
export function syncAssetSpecsFromVisualFacts(asset: Asset): Asset {
  if (!asset.visualFacts) return asset;
  const now = new Date().toISOString();
  const nextAttrs: Record<string, string> = { ...asset.attributes };
  let nextSummary = asset.summary;

  if ((asset.type === 'character' || asset.type === 'wardrobe') && asset.visualFacts.characterFacts) {
    const cf = asset.visualFacts.characterFacts;
    nextAttrs['面部与发型'] = [cf.faceAndFeatures, cf.hairStyleAndColor].filter(Boolean).join('；');
    nextAttrs['体态比例'] = cf.bodyProportion;
    nextAttrs['服装'] = cf.outfitCutAndColor;
    nextSummary = [cf.faceAndFeatures, cf.hairStyleAndColor, cf.outfitCutAndColor]
      .filter(Boolean)
      .join('；');
  } else if (asset.type === 'location' && asset.visualFacts.locationFacts) {
    const lf = asset.visualFacts.locationFacts;
    nextAttrs['空间布局'] = `${lf.leftRightAnchors}；门窗：${lf.doorWindowPositions}`;
    nextAttrs['光源规范'] = lf.lightSources;
    nextAttrs['轴线基准'] = lf.axisBaseline;
    nextSummary = `${lf.leftRightAnchors}；${lf.lightSources}`;
  } else if (asset.type === 'prop' && asset.visualFacts.propFacts) {
    const pf = asset.visualFacts.propFacts;
    nextAttrs['材质颜色'] = pf.actualColorFinish;
    nextAttrs['尺寸比例'] = pf.actualSizeRatio;
    nextAttrs['磨损特征'] = pf.wearAndDamageLocations;
    if (pf.surfaceText) nextAttrs['关键标识'] = pf.surfaceText;
    nextSummary = `${pf.actualSizeRatio}，${pf.actualColorFinish}，${pf.wearAndDamageLocations}`;
  }

  const nextAssetBase: Asset = {
    ...asset,
    summary: nextSummary,
    attributes: nextAttrs,
    updatedAt: now,
  };
  const nextSpecHash = computeAssetSpecHash(nextAssetBase);
  const nextImgHash = computeAssetImageHash(nextAssetBase);
  const dims = getAuditDimensionsForAssetType(asset.type);
  const prevChecks = asset.imageAudit?.checks ?? [];
  const nextChecks: AssetSpecAuditCheck[] = dims.map((dim) => {
    const prev = prevChecks.find((c) => c.dimension === dim);
    const observed =
      prev?.observedInImage?.trim() ||
      (dim.includes('脸')
        ? asset.visualFacts?.characterFacts?.faceAndFeatures
        : dim.includes('发')
        ? asset.visualFacts?.characterFacts?.hairStyleAndColor
        : dim.includes('服装')
        ? asset.visualFacts?.characterFacts?.outfitCutAndColor
        : dim.includes('空间') || dim.includes('左右')
        ? asset.visualFacts?.locationFacts?.leftRightAnchors
        : dim.includes('光源')
        ? asset.visualFacts?.locationFacts?.lightSources
        : dim.includes('材质')
        ? asset.visualFacts?.propFacts?.actualColorFinish
        : dim.includes('尺寸')
        ? asset.visualFacts?.propFacts?.actualSizeRatio
        : dim.includes('磨损')
        ? asset.visualFacts?.propFacts?.wearAndDamageLocations
        : nextSummary) ||
      nextSummary;
    return {
      dimension: dim,
      expectedSpec: observed,
      observedInImage: observed,
      matched: true,
      note: '已按定版图实测事实同步索引规格',
    };
  });

  return {
    ...nextAssetBase,
    imageAudit: {
      status: 'passed',
      checkedAt: now,
      model: asset.imageAudit?.model || 'manual_spec_sync',
      sourceImageHash: nextImgHash,
      sourceSpecHash: nextSpecHash,
      summary: '已按视觉事实表同步文字索引规格，图实完全一致。',
      checks: nextChecks,
      discrepancies: [],
    },
  };
}

/**
 * Helper to construct compliant AssetImageAudit + AssetVisualFactSheet in manual UI or tests.
 */
export function buildManualAuditAndFacts(params: {
  asset: Asset;
  checks: AssetSpecAuditCheck[];
  visualFacts: Omit<AssetVisualFactSheet, 'factSheetVersion' | 'extractedAt' | 'sourceRef' | 'sourceImageHash' | 'verifiedDescriptors'> & {
    sourceRef?: string;
  };
  model?: string;
}): { imageAudit: AssetImageAudit; visualFacts: AssetVisualFactSheet } {
  const { asset, checks, visualFacts: rawFacts, model = 'manual_measured' } = params;
  const now = new Date().toISOString();
  const imgHash = computeAssetImageHash(asset);
  const specHash = computeAssetSpecHash(asset);

  const fullFacts: AssetVisualFactSheet = {
    factSheetVersion: (asset.visualFacts?.factSheetVersion ?? 0) + 1,
    extractedAt: now,
    sourceRef: rawFacts.sourceRef?.trim() || buildAssetImageBaselineRef(asset),
    sourceImageHash: imgHash,
    factSource: rawFacts.factSource,
    ...(rawFacts.characterFacts ? { characterFacts: rawFacts.characterFacts } : {}),
    ...(rawFacts.locationFacts ? { locationFacts: rawFacts.locationFacts } : {}),
    ...(rawFacts.propFacts ? { propFacts: rawFacts.propFacts } : {}),
    verifiedDescriptors: [],
  };
  fullFacts.verifiedDescriptors = extractVerifiedDescriptorsFromFacts(fullFacts);

  const discrepancies = checks
    .filter((c) => !c.matched)
    .map((c) => `${c.dimension}：期望「${c.expectedSpec}」，图实「${c.observedInImage || '未实测'}」`);

  const requiredDims = getAuditDimensionsForAssetType(asset.type);
  const covered = new Set(checks.map((c) => c.dimension.trim()));
  for (const dim of requiredDims) {
    if (!covered.has(dim)) {
      discrepancies.push(`缺少核验维度「${dim}」`);
    }
  }

  const imageAudit: AssetImageAudit = {
    status: discrepancies.length === 0 ? 'passed' : 'rejected',
    checkedAt: now,
    model,
    sourceImageHash: imgHash,
    sourceSpecHash: specHash,
    summary:
      discrepancies.length === 0
        ? `全部 ${checks.length} 项图实对账一致，允许定版。`
        : `拦截：发现 ${discrepancies.length} 处偏离文字规格。`,
    checks,
    discrepancies,
  };

  return { imageAudit, visualFacts: fullFacts };
}

/**
 * A1 & A2 Single Visual Source of Truth Reader:
 * Downstream ALWAYS reads `visualFacts` (and registered stateVariants / subParts) when available.
 * Text specs (`attributes` / `summary`) serve only as index when visualFacts exist.
 */
export function getEffectiveAssetVisualDescription(
  asset: Asset,
  activeStateName?: string
): { sourceLabel: string; lines: string[]; isFactGrounded: boolean } {
  const lines: string[] = [];
  const facts = asset.visualFacts;

  if (activeStateName?.trim()) {
    const matchedVariant = asset.stateVariants?.find(
      (v) => v.stateName.trim() === activeStateName.trim()
    );
    if (matchedVariant) {
      lines.push(`状态[${matchedVariant.stateName}]：${matchedVariant.visualFacts}`);
    } else {
      lines.push(`本镜状态：${activeStateName.trim()}`);
    }
  }

  if (facts) {
    if (facts.characterFacts) {
      const cf = facts.characterFacts;
      if (cf.faceAndFeatures) lines.push(`面容：${cf.faceAndFeatures}`);
      if (cf.hairStyleAndColor) lines.push(`发型：${cf.hairStyleAndColor}`);
      if (cf.bodyProportion) lines.push(`体态：${cf.bodyProportion}`);
      if (cf.outfitCutAndColor) lines.push(`实测服装：${cf.outfitCutAndColor}`);
    }
    if (facts.locationFacts) {
      const lf = facts.locationFacts;
      if (lf.leftRightAnchors) lines.push(`左右参照：${lf.leftRightAnchors}`);
      if (lf.doorWindowPositions) lines.push(`门窗方位：${lf.doorWindowPositions}`);
      if (lf.lightSources) lines.push(`实测光源：${lf.lightSources}`);
      if (lf.axisBaseline) lines.push(`轴线基准：${lf.axisBaseline}`);
    }
    if (facts.propFacts) {
      const pf = facts.propFacts;
      if (pf.actualSizeRatio) lines.push(`实测尺寸：${pf.actualSizeRatio}`);
      if (pf.actualColorFinish) lines.push(`材质色彩：${pf.actualColorFinish}`);
      if (pf.wearAndDamageLocations) lines.push(`磨损位置：${pf.wearAndDamageLocations}`);
      if (pf.surfaceText) lines.push(`表面文字：${pf.surfaceText}`);
    }
    if (asset.subParts && asset.subParts.length > 0) {
      lines.push(
        `子部件：${asset.subParts.map((sp) => `${sp.name}(${sp.visualSpec})`).join('；')}`
      );
    }
    return {
      sourceLabel: facts.sourceRef || `${asset.code} 视觉事实表`,
      lines,
      isFactGrounded: true,
    };
  }

  // Fallback to text index only when visualFacts has not yet been extracted
  const attrLines = Object.entries(asset.attributes ?? {})
    .filter(([, val]) => Boolean(val?.trim()))
    .slice(0, 4)
    .map(([k, v]) => `${k}：${v}`);
  if (attrLines.length > 0) {
    lines.push(...attrLines);
  } else if (asset.summary?.trim()) {
    lines.push(asset.summary.trim());
  }
  return {
    sourceLabel: `${asset.code} 文字索引`,
    lines,
    isFactGrounded: false,
  };
}

/**
 * A2 Provenance Verification Rule:
 * Any concrete appearance, garment/prop color, material, or spatial left/right description
 * in downstream scenes/shots MUST trace back to linked assets' `visualFacts`
 * (or registered `stateVariants` / `subParts` / visualConstitution).
 * Ungrounded terms are rejected as out-of-fact-sheet hallucinations.
 */
export function verifyDownstreamVisualProvenance(
  project: Project,
  targetEpisode?: Episode
): VisualProvenanceViolation[] {
  const violations: VisualProvenanceViolation[] = [];
  const assetById = new Map(project.assets.map((a) => [a.id, a]));
  const episodes = targetEpisode ? [targetEpisode] : project.episodes;
  const globalLightingCorpus = [
    project.visualConstitution?.colorScript,
    project.visualConstitution?.lightingRules,
    project.visualConstitution?.toneAndPacing,
  ]
    .filter(Boolean)
    .join(' ');

  const GARMENT_NOUNS = '大衣|风衣|外套|夹克|衬衫|针织衫|毛衣|西装|西裤|长裤|牛仔裤|连衣裙|裙子|雨衣|围巾|帽|鞋';
  const HAIR_NOUNS = '短发|长发|卷发|微卷发|齐肩|马尾|头发|发丝|碎发|胡须';
  const COLOR_GARMENT_REGEX = new RegExp(
    `(${COLOR_TOKENS.join('|')})[色系]?[^，。；;\\s、]{0,4}(${GARMENT_NOUNS}|${HAIR_NOUNS})`,
    'g'
  );
  const MATERIAL_REGEX = /(铝合金|钛合金|塑料|胡桃木|实木|玻璃|铸铁|陶瓷|黄铜|皮革|尼龙|帆布|不锈钢)/g;

  for (const ep of episodes) {
    const sceneMap = new Map(ep.scenes.map((s) => [s.id, s]));

    for (const shot of ep.shots) {
      const linked = shot.linkedAssetIds
        .map((id) => assetById.get(id))
        .filter((a): a is Asset => Boolean(a));
      const scene = sceneMap.get(shot.sceneId);
      const boundLoc = scene?.locationAssetId ? assetById.get(scene.locationAssetId) : undefined;
      const scopeAssets = boundLoc && !linked.some((a) => a.id === boundLoc.id)
        ? [...linked, boundLoc]
        : linked;

      const groundedAssets = scopeAssets.filter((a) => Boolean(a.visualFacts));
      if (groundedAssets.length === 0) {
        continue;
      }

      const factCorpusParts: string[] = [];
      for (const asset of groundedAssets) {
        const eff = getEffectiveAssetVisualDescription(asset, shot.assetStates?.[asset.id]);
        factCorpusParts.push(...eff.lines);
        factCorpusParts.push(...(asset.visualFacts?.verifiedDescriptors ?? []));
        for (const variant of asset.stateVariants ?? []) {
          if (shot.assetStates?.[asset.id] === variant.stateName || shot.assetStates?.[asset.name] === variant.stateName) {
            factCorpusParts.push(variant.stateName, variant.visualFacts);
          }
        }
        for (const sp of asset.subParts ?? []) {
          factCorpusParts.push(sp.name, sp.visualSpec);
        }
      }
      const factCorpus = factCorpusParts.join(' ');

      const shotText = [shot.action, shot.performance, shot.composition, shot.continuityNotes]
        .filter(Boolean)
        .join(' ');

      // 1. Verify color+garment and color+hair tokens against grounded visualFacts
      for (const match of shotText.matchAll(COLOR_GARMENT_REGEX)) {
        const fullTerm = match[0];
        const colorPart = match[1];
        const nounPart = match[2];
        const hasCharacterFacts = groundedAssets.some(
          (a) => (a.type === 'character' || a.type === 'wardrobe') && a.visualFacts?.characterFacts
        );
        if (!hasCharacterFacts) continue;

        const corpusColors = findColorTokens(factCorpus);
        const colorMatched = corpusColors.some((c) => colorsCompatible(c, colorPart));
        const nounMatched =
          factCorpus.includes(nounPart) ||
          (nounPart.includes('发') && factCorpus.includes('发')) ||
          (/大衣|风衣|外套/.test(nounPart) && /(大衣|风衣|外套)/.test(factCorpus));

        if (!colorMatched || !nounMatched) {
          violations.push({
            id: `prov-app-${ep.id}-${shot.id}-${fullTerm}`,
            targetType: 'shot',
            targetId: shot.id,
            targetLabel: `${ep.id} / ${shot.code}`,
            episodeId: ep.id,
            fieldPath: `${ep.id}.shots.${shot.code}.action`,
            category: nounPart.includes('发') ? '外貌' : '颜色',
            ungroundedTerm: fullTerm,
            detail: `镜头描写「${fullTerm}」在已绑定资产的视觉事实表中找不到出处（事实表实测：${groundedAssets
              .filter((a) => a.type === 'character' || a.type === 'wardrobe')
              .map((a) => `${a.code}:${a.visualFacts?.characterFacts?.outfitCutAndColor || a.visualFacts?.characterFacts?.hairStyleAndColor || ''}`)
              .join('；')}）`,
          });
        }
      }

      // 2. Verify concrete prop/surface material tokens against visualFacts (or scene/constitution lighting)
      for (const matMatch of shotText.matchAll(MATERIAL_REGEX)) {
        const mat = matMatch[1];
        const allowedCorpus = `${factCorpus} ${globalLightingCorpus}`;
        if (!allowedCorpus.includes(mat)) {
          violations.push({
            id: `prov-mat-${ep.id}-${shot.id}-${mat}`,
            targetType: 'shot',
            targetId: shot.id,
            targetLabel: `${ep.id} / ${shot.code}`,
            episodeId: ep.id,
            fieldPath: `${ep.id}.shots.${shot.code}.action`,
            category: '材质',
            ungroundedTerm: mat,
            detail: `镜头材质描写「${mat}」在已绑定资产的视觉事实表及子部件中找不到出处`,
          });
        }
      }

      // 3. Verify shot spatial left/right matches bound location's A5 locationFacts
      if (boundLoc?.visualFacts?.locationFacts) {
        const lf = boundLoc.visualFacts.locationFacts;
        const locCorpus = `${lf.leftRightAnchors}；${lf.doorWindowPositions}`;
        const shotSpatialText = `${shot.spatialRelation}；${shot.composition}；${shot.action}`;
        for (const lm of SPATIAL_LANDMARKS) {
          const locSide = extractLandmarkSide(locCorpus, lm);
          const shotSide = extractLandmarkSide(shotSpatialText, lm);
          if (locSide && shotSide && locSide !== shotSide) {
            violations.push({
              id: `prov-sp-${ep.id}-${shot.id}-${lm}`,
              targetType: 'shot',
              targetId: shot.id,
              targetLabel: `${ep.id} / ${shot.code}`,
              episodeId: ep.id,
              fieldPath: `${ep.id}.shots.${shot.code}.spatialRelation`,
              category: '空间',
              ungroundedTerm: `${lm}在${shotSide === 'left' ? '左' : '右'}`,
              detail: `镜头将地标「${lm}」置于${shotSide === 'left' ? '左' : '右'}侧，与场景 ${boundLoc.code} 视觉事实表（${locSide === 'left' ? '左' : '右'}侧）冲突`,
            });
            break;
          }
        }
      }
    }
  }

  return violations;
}

/**
 * A5: Validates that every scene binds to a valid `location` asset (zero unbound scenes),
 * directly inherits its locked A2/A5 spatial baseline without flipping left/right or redrawing,
 * and maintains cross-scene consistency whenever the same location appears multiple times.
 */
export function validateSceneSpatialInheritance(
  project: Project,
  targetEpisode?: Episode
): SceneSpatialInheritanceIssue[] {
  const issues: SceneSpatialInheritanceIssue[] = [];
  const assetById = new Map(project.assets.map((a) => [a.id, a]));
  const episodes = targetEpisode ? [targetEpisode] : project.episodes;

  // Track first seen orientation per locationAssetId across all episodes for cross-scene consistency
  const baselineByLocationId = new Map<
    string,
    { episodeId: string; sceneId: string; landmarks: Map<string, 'left' | 'right'> }
  >();

  for (const ep of episodes) {
    for (const sc of ep.scenes) {
      const boundLoc = sc.locationAssetId ? assetById.get(sc.locationAssetId) : undefined;
      if (!boundLoc || boundLoc.type !== 'location') {
        issues.push({
          id: `a5-unbound-${ep.id}-${sc.id}`,
          kind: 'unbound',
          episodeId: ep.id,
          sceneId: sc.id,
          sceneTitle: sc.title,
          locationAssetId: sc.locationAssetId,
          detail: sc.locationAssetId
            ? `${ep.id} 场次 ${sc.id}「${sc.title}」绑定的 locationAssetId「${sc.locationAssetId}」不是有效的取景场景资产`
            : `${ep.id} 场次 ${sc.id}「${sc.title}」未绑定定版场景资产（A5 要求绑定零空缺）`,
        });
        continue;
      }

      const lf = boundLoc.visualFacts?.locationFacts;
      if (!lf || !lf.leftRightAnchors?.trim() || !lf.axisBaseline?.trim()) {
        issues.push({
          id: `a5-nofacts-${ep.id}-${sc.id}`,
          kind: 'missing_location_facts',
          episodeId: ep.id,
          sceneId: sc.id,
          sceneTitle: sc.title,
          locationAssetId: boundLoc.id,
          detail: `场景资产 ${boundLoc.code}「${boundLoc.name}」尚未在视觉事实表中一次定版左右参照与轴线基准（A5）`,
        });
        continue;
      }

      const locCorpus = `${lf.leftRightAnchors}；${lf.doorWindowPositions}`;
      for (const lm of SPATIAL_LANDMARKS) {
        const expectedSide = extractLandmarkSide(locCorpus, lm);
        const sceneSide = extractLandmarkSide(sc.spatialLayout, lm);
        if (expectedSide && sceneSide && expectedSide !== sceneSide) {
          issues.push({
            id: `a5-drift-${ep.id}-${sc.id}-${lm}`,
            kind: 'spatial_drift',
            episodeId: ep.id,
            sceneId: sc.id,
            sceneTitle: sc.title,
            locationAssetId: boundLoc.id,
            detail: `${ep.id} 场次 ${sc.id} 的 spatialLayout 将「${lm}」置于${sceneSide === 'left' ? '左' : '右'}侧，篡改了 ${boundLoc.code} 一次定版的平面基准（${expectedSide === 'left' ? '左' : '右'}侧）`,
          });
          break;
        }
      }

      // Cross-scene consistency check for the same locationAssetId
      const currentSceneLandmarks = new Map<string, 'left' | 'right'>();
      for (const lm of SPATIAL_LANDMARKS) {
        const s = extractLandmarkSide(sc.spatialLayout, lm);
        if (s) currentSceneLandmarks.set(lm, s);
      }
      const prevBaseline = baselineByLocationId.get(boundLoc.id);
      if (!prevBaseline) {
        baselineByLocationId.set(boundLoc.id, {
          episodeId: ep.id,
          sceneId: sc.id,
          landmarks: currentSceneLandmarks,
        });
      } else {
        for (const [lm, side] of currentSceneLandmarks.entries()) {
          const prevSide = prevBaseline.landmarks.get(lm);
          if (prevSide && prevSide !== side) {
            issues.push({
              id: `a5-cross-${ep.id}-${sc.id}-${lm}`,
              kind: 'cross_scene_drift',
              episodeId: ep.id,
              sceneId: sc.id,
              sceneTitle: sc.title,
              locationAssetId: boundLoc.id,
              detail: `同场景 ${boundLoc.code} 在 ${prevBaseline.episodeId}/${prevBaseline.sceneId} 与 ${ep.id}/${sc.id} 出现左右方位矛盾（「${lm}」由${prevSide === 'left' ? '左' : '右'}翻转为${side === 'left' ? '左' : '右'}）`,
            });
            break;
          }
        }
      }
    }
  }

  return issues;
}

/**
 * Formats the canonical A5 inherited spatial baseline prefix for a location asset.
 */
export function formatLocationSpatialBaseline(loc: Asset): string {
  const lf = loc.visualFacts?.locationFacts;
  if (!lf) return loc.attributes['空间布局'] || loc.summary || '';
  return [
    lf.leftRightAnchors,
    lf.doorWindowPositions ? `门窗：${lf.doorWindowPositions}` : '',
    lf.axisBaseline ? `轴线：${lf.axisBaseline}` : '',
  ]
    .filter(Boolean)
    .join('；');
}

/**
 * A6: Validates standalone assets against the cartridge's granularity policy
 * ("能独立发生状态变化或能被独立绑定的主体才独立成资产，否则作母资产属性或子部件登记").
 */
export function validateAssetGranularity(
  project: Project,
  cartridge: SkillCartridge | null | undefined
): AssetGranularityIssue[] {
  const issues: AssetGranularityIssue[] = [];
  const policy: CartridgeAssetGranularityPolicy | undefined = cartridge?.assetGranularity;

  const secondaryAssets = project.assets.filter(
    (a) => a.type === 'prop' || a.type === 'wardrobe' || a.type === 'visual_ref'
  );

  const subPartKeywords = (policy?.subPartExamples ?? [
    '纽扣',
    '拉链',
    '鞋带',
    '口袋',
    '领口',
    '固定家具',
    '桌椅',
    '墙面装饰',
  ]).flatMap((ex) => ex.split(/[、，,/（）()]+/).map((s) => s.trim()).filter((s) => s.length >= 2));

  const parentSubPartNames = new Set(
    project.assets.flatMap((a) => (a.subParts ?? []).map((sp) => sp.name.trim().toLowerCase()))
  );

  for (const asset of secondaryAssets) {
    const hasBasis = asset.granularityBasis === 'independent_state' || asset.granularityBasis === 'independent_binding';
    const hasVariants = (asset.stateVariants?.length ?? 0) > 0;
    const isIndependentlyLinkedInShot = project.episodes.some((ep) =>
      ep.shots.some((sh) => sh.linkedAssetIds.includes(asset.id))
    );

    if (parentSubPartNames.has(asset.name.trim().toLowerCase())) {
      issues.push({
        id: `a6-dup-sub-${asset.id}`,
        assetId: asset.id,
        assetCode: asset.code,
        assetName: asset.name,
        kind: 'static_subpart_should_fold',
        detail: `资产 ${asset.code}「${asset.name}」已在母资产子部件（subParts）中登记，不得重复独立建档（A6）`,
      });
      continue;
    }

    if (!hasBasis && !hasVariants) {
      const hitsSubPartKeyword = subPartKeywords.some((kw) => asset.name.includes(kw));
      if (hitsSubPartKeyword || (!isIndependentlyLinkedInShot && asset.type === 'prop')) {
        issues.push({
          id: `a6-basis-${asset.id}`,
          assetId: asset.id,
          assetCode: asset.code,
          assetName: asset.name,
          kind: hitsSubPartKeyword ? 'static_subpart_should_fold' : 'missing_basis',
          detail: hitsSubPartKeyword
            ? `${asset.code}「${asset.name}」命中卡带子部件归类特征且未登记独立状态变体，应折入母资产属性或 subParts（A6）`
            : `${asset.code}「${asset.name}」未声明独立成档判据（能独立发生状态变化 / 能被独立绑定），须补写 granularityBasis 或折入母资产 subParts（A6）`,
        });
      }
    }
  }

  const propAssets = project.assets.filter((a) => a.type === 'prop');
  const maxProps = policy?.maxStandaloneProps ?? 8;
  if (propAssets.length > maxProps) {
    const lastProp = propAssets[propAssets.length - 1];
    issues.push({
      id: `a6-prop-overload-${project.id}`,
      assetId: lastProp.id,
      assetCode: lastProp.code,
      assetName: lastProp.name,
      kind: 'prop_granularity_overload',
      detail: `当前独立道具资产达 ${propAssets.length} 项（超出卡带阈值 ${maxProps}），请合并不可独立变态的小物件至母资产 subParts（A6）`,
    });
  }

  return issues;
}

/**
 * A3: Determines whether the user's configured provider + model supports multimodal vision input.
 * Text-only engines (e.g. deepseek-chat, MiniMax-M2.5, agy CLI, qwen-plus) run on A2 visual fact sheet route.
 */
export function isVisionCapableLlmConfig(config: {
  provider?: string;
  protocol?: string;
  model?: string;
}): { supported: boolean; reason: string } {
  const protocol = (config.protocol || config.provider || '').trim().toLowerCase();
  const model = (config.model || '').trim().toLowerCase();

  if (protocol === 'agy') {
    return {
      supported: false,
      reason: 'Antigravity CLI (agy) 当前仅支持文本输入，拆镜自动走 A2 视觉事实表主路线',
    };
  }

  const explicitlyTextOnly =
    /deepseek|minimax|qwen-(?:plus|max|turbo|long)|glm-4-(?:air|flash|plus)(?!v)|o1-mini|gemini-1\.0-pro/.test(
      model
    );
  if (explicitlyTextOnly) {
    return {
      supported: false,
      reason: `当前模型 ${config.model || protocol} 为纯文本模型，拆镜走 A2 视觉事实表主路线`,
    };
  }

  const explicitlyVision =
    protocol === 'gemini' ||
    /gemini|gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-4-vision|o1|o3|o4|claude-3|claude-sonnet-4|claude-opus-4|claude-haiku-4|vl|vision|pixtral|llava|internvl|glm-4v|minicpm-v/.test(
      model
    );

  if (explicitlyVision) {
    return {
      supported: true,
      reason: `模型 ${config.model || protocol} 支持视觉多模态直喂（A3 增强已启用）`,
    };
  }

  return {
    supported: false,
    reason: `未确认模型 ${config.model || protocol} 支持视觉输入，安全回退为 A2 视觉事实表主路线`,
  };
}

export interface AssetInspectContractInput {
  asset: Pick<Asset, 'id' | 'code' | 'name' | 'type' | 'summary' | 'attributes' | 'referenceAuthority'>;
  projectTitle?: string;
  visualConstitution?: { colorScript?: string; lightingRatio?: string };
}

/**
 * Shared contract for POST /api/assets/inspect (A1 Image Lock Gate + A2 Visual Fact Sheet + A5 Location Baseline).
 */
export function buildAssetInspectPromptContract(input: AssetInspectContractInput): {
  systemInstruction: string;
  prompt: string;
  jsonSchema: Record<string, unknown>;
} {
  const { asset, projectTitle, visualConstitution } = input;
  const dimensions = getAuditDimensionsForAssetType(asset.type);

  const systemInstruction = [
    '你是 AI Video Director Studio 的资产视觉监制与图实核验引擎（负责 A1 图定版门 + A2 视觉事实表 + A5 场景平面一次定版）。',
    '铁律 1（严禁脑补一致）：必须对照附带的参考图原图逐像素审视，再比对文字规格（summary / attributes）。凡图片实际画面与文字规格有出入（如发色/脸型/服装版型/服装颜色/门窗左右方位/光源方向/道具材质/磨损/尺寸比例不符），对应维度 matched 必须为 false，严禁迁就文字规格造假放行！',
    '铁律 2（视觉事实表只写图上实测）：visualFacts 必须完全基于图片上肉眼可见的真实特征填写，不得照抄文字规格中未在图中出现的细节。',
    asset.type === 'location'
      ? '铁律 3（A5 场景平面一次定版）：locationFacts 必须明确写出画面的左右参照物（leftRightAnchors）、门窗左右方位（doorWindowPositions）、家具朝向（furnitureOrientation）、光源位置（lightSources）、纵深走向（depthLayout）与 180° 轴线基准（axisBaseline），供全片拆场直接继承。'
      : '',
    '铁律 4（A4 状态变体建议）：若该资产在剧本中可能出现明确状态切换（如佩戴/摘下、静止/转动、干燥/浸湿），可在 suggestedStateVariants 给出 1–3 条候选状态，每条含 stateName 与 visualFacts。',
  ]
    .filter(Boolean)
    .join('\n');

  const prompt = [
    `项目：${projectTitle || '未命名影片'}`,
    visualConstitution
      ? `项目视觉宪法参考：${JSON.stringify(visualConstitution)}`
      : '',
    `待核验资产：${asset.code} ${asset.name}（type=${asset.type}）`,
    `文字规格摘要：${asset.summary || '（空）'}`,
    `结构化文字规格属性：${JSON.stringify(asset.attributes ?? {})}`,
    `必须逐项核对的维度（checks 必须完整覆盖以下每一项 dimension）：${JSON.stringify(dimensions)}`,
    '请严格只输出一个中文 JSON 对象，包含 overallPassed, summary, checks, visualFacts, suggestedStateVariants。',
  ]
    .filter(Boolean)
    .join('\n\n');

  const jsonSchema: Record<string, unknown> = {
    type: 'OBJECT',
    properties: {
      overallPassed: { type: 'BOOLEAN' },
      summary: { type: 'STRING' },
      checks: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            dimension: { type: 'STRING' },
            expectedSpec: { type: 'STRING' },
            observedInImage: { type: 'STRING' },
            matched: { type: 'BOOLEAN' },
            note: { type: 'STRING' },
          },
          required: ['dimension', 'expectedSpec', 'observedInImage', 'matched'],
        },
      },
      visualFacts: {
        type: 'OBJECT',
        properties: {
          characterFacts: {
            type: 'OBJECT',
            properties: {
              faceAndFeatures: { type: 'STRING' },
              hairStyleAndColor: { type: 'STRING' },
              bodyProportion: { type: 'STRING' },
              outfitCutAndColor: { type: 'STRING' },
            },
          },
          locationFacts: {
            type: 'OBJECT',
            properties: {
              leftRightAnchors: { type: 'STRING' },
              doorWindowPositions: { type: 'STRING' },
              furnitureOrientation: { type: 'STRING' },
              lightSources: { type: 'STRING' },
              depthLayout: { type: 'STRING' },
              axisBaseline: { type: 'STRING' },
            },
          },
          propFacts: {
            type: 'OBJECT',
            properties: {
              actualSizeRatio: { type: 'STRING' },
              actualColorFinish: { type: 'STRING' },
              wearAndDamageLocations: { type: 'STRING' },
              surfaceText: { type: 'STRING' },
            },
          },
        },
      },
      suggestedStateVariants: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            stateName: { type: 'STRING' },
            visualFacts: { type: 'STRING' },
            triggerCondition: { type: 'STRING' },
          },
        },
      },
    },
    required: ['overallPassed', 'summary', 'checks', 'visualFacts'],
  };

  return { systemInstruction, prompt, jsonSchema };
}

export function normalizeAssetInspectResponse(params: {
  asset: Asset;
  rawData: Record<string, unknown>;
  modelLabel: string;
}): {
  imageAudit: AssetImageAudit;
  visualFacts: AssetVisualFactSheet;
  suggestedStateVariants: AssetStateVariant[];
} {
  const { asset, rawData, modelLabel } = params;
  const requiredDims = getAuditDimensionsForAssetType(asset.type);
  const rawChecks = Array.isArray(rawData.checks) ? rawData.checks : [];

  const parsedChecks: AssetSpecAuditCheck[] = rawChecks.map((c) => {
    const rec = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
    return {
      dimension: String(rec.dimension || '').trim(),
      expectedSpec: String(rec.expectedSpec || '').trim(),
      observedInImage: String(rec.observedInImage || '').trim(),
      matched: Boolean(rec.matched),
      ...(typeof rec.note === 'string' && rec.note.trim() ? { note: rec.note.trim() } : {}),
    };
  }).filter((c) => c.dimension);

  // Ensure every required dimension is present
  const byDim = new Map(parsedChecks.map((c) => [c.dimension, c]));
  const normalizedChecks: AssetSpecAuditCheck[] = requiredDims.map((dim) => {
    const found = byDim.get(dim);
    if (found) return found;
    return {
      dimension: dim,
      expectedSpec: asset.summary || '见资产规格',
      observedInImage: '',
      matched: false,
      note: '模型未返回该维度实测结果，已拦截',
    };
  });
  for (const extra of parsedChecks) {
    if (!requiredDims.includes(extra.dimension)) {
      normalizedChecks.push(extra);
    }
  }

  const rawVf = (rawData.visualFacts && typeof rawData.visualFacts === 'object'
    ? rawData.visualFacts
    : {}) as Record<string, unknown>;
  const cfRaw = (rawVf.characterFacts && typeof rawVf.characterFacts === 'object'
    ? rawVf.characterFacts
    : {}) as Record<string, unknown>;
  const lfRaw = (rawVf.locationFacts && typeof rawVf.locationFacts === 'object'
    ? rawVf.locationFacts
    : {}) as Record<string, unknown>;
  const pfRaw = (rawVf.propFacts && typeof rawVf.propFacts === 'object'
    ? rawVf.propFacts
    : {}) as Record<string, unknown>;

  const now = new Date().toISOString();
  const imgHash = computeAssetImageHash(asset);
  const specHash = computeAssetSpecHash(asset);

  const visualFacts: AssetVisualFactSheet = {
    factSheetVersion: (asset.visualFacts?.factSheetVersion ?? 0) + 1,
    extractedAt: now,
    sourceRef: buildAssetImageBaselineRef(asset),
    sourceImageHash: imgHash,
    factSource: 'vision_model',
    ...(asset.type === 'character' || asset.type === 'wardrobe'
      ? {
          characterFacts: {
            faceAndFeatures: String(cfRaw.faceAndFeatures || '').trim(),
            hairStyleAndColor: String(cfRaw.hairStyleAndColor || '').trim(),
            bodyProportion: String(cfRaw.bodyProportion || '').trim(),
            outfitCutAndColor: String(cfRaw.outfitCutAndColor || '').trim(),
          },
        }
      : {}),
    ...(asset.type === 'location'
      ? {
          locationFacts: {
            leftRightAnchors: String(lfRaw.leftRightAnchors || '').trim(),
            doorWindowPositions: String(lfRaw.doorWindowPositions || '').trim(),
            furnitureOrientation: String(lfRaw.furnitureOrientation || '').trim(),
            lightSources: String(lfRaw.lightSources || '').trim(),
            depthLayout: String(lfRaw.depthLayout || '').trim(),
            axisBaseline: String(lfRaw.axisBaseline || '').trim(),
          },
        }
      : {}),
    ...(asset.type === 'prop' || asset.type === 'visual_ref'
      ? {
          propFacts: {
            actualSizeRatio: String(pfRaw.actualSizeRatio || '').trim(),
            actualColorFinish: String(pfRaw.actualColorFinish || '').trim(),
            wearAndDamageLocations: String(pfRaw.wearAndDamageLocations || '').trim(),
            surfaceText: String(pfRaw.surfaceText || '无可读文字').trim(),
          },
        }
      : {}),
    verifiedDescriptors: [],
  };
  visualFacts.verifiedDescriptors = extractVerifiedDescriptorsFromFacts(visualFacts);

  const rawDiscrepancies = normalizedChecks
    .filter((c) => !c.matched || !c.observedInImage)
    .map((c) => `${c.dimension}：期望「${c.expectedSpec}」，图中实测「${c.observedInImage || '未实测'}」`);
  const specConflicts = detectSpecVsVisualFactConflict({ ...asset, visualFacts });
  const allDiscrepancies = Array.from(new Set([...rawDiscrepancies, ...specConflicts]));
  const overallPassed = Boolean(rawData.overallPassed) && allDiscrepancies.length === 0;

  const imageAudit: AssetImageAudit = {
    status: overallPassed ? 'passed' : 'rejected',
    checkedAt: now,
    model: modelLabel,
    sourceImageHash: imgHash,
    sourceSpecHash: specHash,
    summary:
      String(rawData.summary || '').trim() ||
      (overallPassed
        ? '参考图与文字规格逐项一致，已回写视觉事实表。'
        : `图实对账未通过：${allDiscrepancies.join('；')}`),
    checks: normalizedChecks,
    discrepancies: allDiscrepancies,
  };

  const rawVariants = Array.isArray(rawData.suggestedStateVariants)
    ? rawData.suggestedStateVariants
    : [];
  const suggestedStateVariants: AssetStateVariant[] = rawVariants
    .map((v, idx) => {
      const rec = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
      const stateName = String(rec.stateName || '').trim();
      const vFacts = String(rec.visualFacts || '').trim();
      if (!stateName || !vFacts) return null;
      return {
        id: `sv-${asset.id}-${Date.now().toString(36)}-${idx}`,
        stateName,
        visualFacts: vFacts,
        ...(typeof rec.triggerCondition === 'string' && rec.triggerCondition.trim()
          ? { triggerCondition: rec.triggerCondition.trim() }
          : {}),
        sourceRef: visualFacts.sourceRef,
      };
    })
    .filter((x): x is AssetStateVariant => Boolean(x));

  return { imageAudit, visualFacts, suggestedStateVariants };
}

/**
 * Shared prompt & schema contract for POST /api/generate/scenes (consumed by both server.ts & desktopLlmBridge.ts).
 * Incorporates S1 (literaryScript fidelity), S2 (state ledger anchors), S3 (locked budget & twist anchor),
 * S5 (exposition veto), A2 visual facts, and A5 spatial baseline inheritance.
 */
export function buildScenesPromptContract(input: {
  projectTitle?: string;
  episodeId?: string;
  episodeTitle?: string;
  literaryScript?: string;
  inputScript?: string;
  targetDurationSec?: number;
  structurePlanPreview?: unknown;
  stateLedger?: unknown;
  visualConstitution?: unknown;
  routingSheet?: unknown;
  continuitySheet?: unknown;
  assets?: unknown[];
  cartridge?: { soul?: { directorPrompt?: string; expertsBrief?: string } } | null;
  userDirective?: string;
}): {
  systemInstruction: string;
  prompt: string;
  jsonSchema: Record<string, unknown>;
} {
  const {
    projectTitle,
    episodeId,
    episodeTitle,
    literaryScript,
    inputScript,
    targetDurationSec,
    structurePlanPreview,
    stateLedger,
    visualConstitution,
    routingSheet,
    continuitySheet,
    assets,
    cartridge,
    userDirective,
  } = input;

  const faithfulScript = (literaryScript?.trim() || inputScript?.trim() || '').trim();
  const cartridgeSoulPrompt =
    typeof cartridge?.soul?.directorPrompt === 'string' ? cartridge.soul.directorPrompt.trim() : '';
  const cartridgeExpertsBrief =
    typeof cartridge?.soul?.expertsBrief === 'string' ? cartridge.soul.expertsBrief.trim() : '';

  const systemInstruction = [
    cartridgeSoulPrompt
      ? `【当前卡带灵魂·拆场方法论】\n${cartridgeSoulPrompt}`
      : '你是 AI Video Director Studio 的分集剧本统筹与物理拆场专家。',
    cartridgeExpertsBrief ? `【卡带专家团方法论与红线】\n${cartridgeExpertsBrief}` : '',
    '铁律 1（S1 只对编剧定版稿负责 · 原文外实体为零）：拆场唯一忠实对象是编剧部定版稿（literaryScript），禁止以原始种子作为拆场依据！拆解的物理场次结构（场数、场序、空间转换）必须与定版稿一致，且定版稿中推动剧情与情绪的有效角色对白必须原样保留在对应场次的 scriptSegment 中；定版稿中没有的情节、场景、道具、人物、台词严禁新增，新增实体必须为零。',
    '铁律 2（S3 卡带预算配比 + A5 绑定零空缺）：场次数量严格匹配定版稿场次并落在卡带 budget.recommendedScenesMin ~ recommendedScenesMax 区间内；参照 targetDurationSec 与 structurePlanPreview 锁定各场时长配比与反转落点（twistAnchor）。每场必须绑定有效的 locationAssetId（严格取自 type="location" 的 assets[].id，禁止留空！）；referencedAssetIds 与 recommendedCastAssetIds 严格使用提供的 assets[].id。',
    '铁律 3（A5 平面关系继承 + A2 视觉事实表 + S2 状态线台账）：凡已提供 visualFacts.locationFacts 的场景资产，其左右参照、门窗方位与 180° 轴线基准已在资产层一次定版，spatialLayout 必须直接继承且严禁翻转；lightingNote 须与 visualConstitution / routingSheet 对齐，确保能为状态线台账（道具状态、人物佩戴、灯光状态、场景绑定）提供完整初始化依据。',
    '铁律 4（卡带分集扩展字段）：若 cartridge.schema.fields 存在 level="episode" 的字段，请在 episodeExtensionsDraft 中逐一生成对应 key 的值（其中 twistAnchor 必须严格对齐结构层锁定的反转时间落点）。',
    '铁律 5（S5 解说否决 · 只删复述解说、不删正常对白）：拆场时仅剔除纯粹口头复述已被画面/音效实证信息的冗余解说句（并记录在 expositionVetoes 中），绝不得删除推动剧情或人物冲突的正常对白。',
  ]
    .filter(Boolean)
    .join('\n');

  const prompt = [
    `项目：${projectTitle || '未命名影片'} · 分集：${episodeId || 'EP-01'} ${episodeTitle || ''}${
      targetDurationSec ? ` · 目标总时长：${targetDurationSec} 秒` : ''
    }`,
    userDirective ? `统筹额外指令：${userDirective}` : '',
    `【S1 编剧定版稿（唯一拆场忠实对象）】：\n${faithfulScript}`,
    structurePlanPreview
      ? `【S3 结构层预算配比与反转落点参考】：${JSON.stringify(structurePlanPreview)}`
      : '',
    stateLedger ? `【S2/S4 既有状态线台账与设计留白】：${JSON.stringify(stateLedger)}` : '',
    `视觉宪法：${JSON.stringify(visualConstitution ?? {})}`,
    `路由单裁决：${JSON.stringify(routingSheet ?? {})}`,
    `本集《场记单》（跨集连续性记忆）：${JSON.stringify(continuitySheet ?? [])}`,
    `项目已定版资产与视觉事实表（务必读取 visualFacts 并准确引用 id）：${JSON.stringify(assets ?? [])}`,
    cartridge ? `卡带预算与分集扩展字段：${JSON.stringify(cartridge)}` : '',
    '请严格只输出一个中文 JSON 对象，包含 summary, recommendedCastAssetIds, episodeExtensionsDraft, expositionVetoes, scenes（每场必须包含 id, title, intExt, timeOfDay, weather, lightingNote, dramaticGoal, spatialLayout, scriptSegment, locationAssetId, referencedAssetIds, allocatedDurationSec, isTwistAnchorScene）。',
  ]
    .filter(Boolean)
    .join('\n\n');

  const jsonSchema: Record<string, unknown> = {
    type: 'OBJECT',
    properties: {
      summary: { type: 'STRING' },
      recommendedCastAssetIds: { type: 'ARRAY', items: { type: 'STRING' } },
      episodeExtensionsDraft: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            key: { type: 'STRING' },
            value: { type: 'STRING' },
          },
        },
      },
      expositionVetoes: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            sceneId: { type: 'STRING' },
            removedLine: { type: 'STRING' },
            audiovisualEvidence: { type: 'STRING' },
            reason: { type: 'STRING' },
          },
        },
      },
      scenes: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            id: { type: 'STRING' },
            title: { type: 'STRING' },
            locationAssetId: { type: 'STRING' },
            intExt: { type: 'STRING' },
            timeOfDay: { type: 'STRING' },
            weather: { type: 'STRING' },
            lightingNote: { type: 'STRING' },
            dramaticGoal: { type: 'STRING' },
            spatialLayout: { type: 'STRING' },
            scriptSegment: { type: 'STRING' },
            referencedAssetIds: { type: 'ARRAY', items: { type: 'STRING' } },
            allocatedDurationSec: { type: 'NUMBER' },
            isTwistAnchorScene: { type: 'BOOLEAN' },
          },
          required: [
            'id',
            'title',
            'locationAssetId',
            'intExt',
            'timeOfDay',
            'weather',
            'dramaticGoal',
            'spatialLayout',
            'scriptSegment',
          ],
        },
      },
    },
    required: ['scenes'],
  };

  return { systemInstruction, prompt, jsonSchema };
}

/**
 * Shared prompt & schema contract for POST /api/generate/shots (consumed by both server.ts & desktopLlmBridge.ts).
 * Enforces S1–S5 structural discipline + A2/A3/A4/A5 asset grounding.
 */
export function buildShotsPromptContract(input: {
  projectTitle?: string;
  aspectRatio?: string;
  episodeId?: string;
  scene: unknown;
  literaryScript?: string;
  sceneAllocation?: unknown;
  lockedTwistAnchor?: unknown;
  lockedCraftLocks?: unknown;
  clicheImageryBlacklist?: unknown[];
  stateLedger?: unknown;
  visualConstitution?: unknown;
  stylePlaybook?: unknown;
  characterProfiles?: unknown[];
  speakerMap?: { speaker: string; speakerId: string }[];
  routingSheet?: unknown;
  continuitySheet?: unknown;
  assets?: unknown[];
  cartridge?: {
    soul?: {
      directorPrompt?: string;
      promptPolish?: string;
      expertsBrief?: string;
      aestheticDna?: { mediumStyle?: string };
    };
  } | null;
  targetShotCount?: number;
  userDirective?: string;
  hasMultimodalImages?: boolean;
}): {
  systemInstruction: string;
  prompt: string;
  jsonSchema: Record<string, unknown>;
} {
  const {
    projectTitle,
    aspectRatio,
    episodeId,
    scene,
    literaryScript,
    sceneAllocation,
    lockedTwistAnchor,
    lockedCraftLocks,
    clicheImageryBlacklist,
    stateLedger,
    visualConstitution,
    stylePlaybook,
    characterProfiles,
    speakerMap,
    routingSheet,
    continuitySheet,
    assets,
    cartridge,
    targetShotCount,
    userDirective,
    hasMultimodalImages,
  } = input;

  const cartridgeSoulPrompt =
    typeof cartridge?.soul?.directorPrompt === 'string' ? cartridge.soul.directorPrompt.trim() : '';
  const cartridgePromptPolish =
    typeof cartridge?.soul?.promptPolish === 'string' ? cartridge.soul.promptPolish.trim() : '';
  const cartridgeExpertsBrief =
    typeof cartridge?.soul?.expertsBrief === 'string' ? cartridge.soul.expertsBrief.trim() : '';
  const cartridgeMediumStyle =
    typeof cartridge?.soul?.aestheticDna?.mediumStyle === 'string'
      ? cartridge.soul.aestheticDna.mediumStyle.trim()
      : '';

  const systemInstruction = [
    cartridgeSoulPrompt
      ? `【当前卡带灵魂·分镜导演大脑】\n${cartridgeSoulPrompt}`
      : '你是 AI Video Director Studio 的首席导演与分镜调度专家。',
    cartridgeExpertsBrief ? `【卡带专家团方法论与红线】\n${cartridgeExpertsBrief}` : '',
    cartridgePromptPolish ? `【成词润色与校对清单】\n${cartridgePromptPolish}` : '',
    cartridgeMediumStyle ? `【卡带美学与材质基因】${cartridgeMediumStyle}` : '',
    '铁律 0（P2 表演节拍先行 · 拆镜顺序倒置）：每镜必须先填写结构化 performanceBeat（actionChain 肌肉/肢体动作链 + eyeTask 眼任务 + breath 呼吸 + baselineSourceRef 溯源 P1 人物表演基线 + derivedFramingRationale 景别与运镜推导依据），再由该表演节拍推导 shotScale、fovDeg 与 cameraMovement！严禁“悲伤/克制/紧张/平静/犹豫”等纯形容词单独充当 performance 或进入 H3 词；未展开为肌肉/呼吸/视线三件套或未溯源 P1 基线的镜头将直接打回。',
    '铁律 1（D4 镜头语言模板化与枚举严格合规）：',
    '- shotScale 仅可取: EWS / WS / MS / MCU / CU / ECU（同场相邻镜头严禁非法连续同景别，须按景别阶梯拉开）',
    '- fovDeg 仅可取离散档位: 84 / 63 / 47 / 29 / 18 / 12（分别对应 EWS 84° / WS 63° / MS 47° / MCU 29° / CU 18° / ECU 12°）',
    '- cameraMovement 仅可取单镜单一运镜: 固定机位 / 缓慢推轨 / 缓慢拉轨 / 横摇 / 纵摇 / 手持跟拍 / 侧移跟拍 / 升降俯拍（严禁在正文夹带第二运镜或复合运镜；严禁“电影感/大片感/ARRI/RED”等空泛器材词）',
    '- axisSide 仅可取: A侧（标准轴线内） / B侧（跨轴反转） / 中性轴线',
    '- eyelineDirection 仅可取: 向画面右侧 / 向画面左侧 / 直视镜头 / 向下凝视 / 向上仰望',
    '- narrativeGroupType（选填）仅可取: montage / progression / causal / contrast',
    '铁律 2（180° 轴线、出入点与俯视坐标）：同场相邻镜头默认保持「A侧（标准轴线内）」或「中性轴线」；inPoint/outPoint 必须写首末帧具体可见姿态与落点（严禁写“承接上一镜/衔接下一镜”等套话）；blocking 为俯视调度百分比坐标（cameraX/Y、subjectX/Y 取 0-100，axisAngleDeg 取 0-180），须与 subjectPlacement 和 axisSide 一致。',
    '铁律 3（A2 视觉事实表 + A4 状态变体表 + A5 空间基准 + S2 状态线台账）：凡涉及外貌、服装、道具、空间左右参照，一律以 visualFacts 为唯一事实源；linkedAssetIds 必须使用提供的 assets[].id 且场景绑定严禁与本场 locationAssetId 错位；assetStates[assetId] 只能严格填写该资产 stateVariants 中登记过的 stateName。每镜必须在 stateLedgerRefs 中引用本集《状态线台账（stateLedger）》条目 ID，禁止脱离台账临场记忆！',
    '铁律 4（S1 忠于编剧定版稿 + 完整保留角色对白 + S5 解说否决）：每个镜头动作（action）、出现道具与对白（dialogue）必须严格源自编剧定版稿（literaryScript）与本场 scriptSegment，定版稿外不得新增场景/道具/人物/台词；凡本场 scriptSegment 包含角色对话时，必须将台词完整拆分并分配到对应镜头的 dialogue 字段中（无对白的动作/空镜填 ""），并同步写入 minimaxH3PromptEn 的 <d>[Chinese] ...</d> 中，严禁遗漏原剧本对白；仅禁止在 dialogue 中新增纯粹复述声画实证信息的解说词（S5）。',
    '铁律 5（S3 时长配比与反转落点执行）：本场所有镜头的 durationSec 累计必须严格贴合结构层锁定的本场配比时长（sceneAllocation.allocatedSec，全片总偏差超过 ±5% 将被打回），并在指定场次按 lockedTwistAnchor 落点兑现反转。',
    '铁律 6（D2 全局锁定表 + D3 俗套意象黑名单）：严禁在锁定表之外新设 BGM/低鸣配乐或漂移色温（lighting/colorPalette 仅可使用 lockedCraftLocks.colorTempQuota 中的色温与 lightingBaseline 光位）；严禁命中卡带俗套意象黑名单（心跳同频/泪珠特写/慢镜奔跑/钟表倒转等），末尾镜与情绪收尾必须以本片 imagerySystem 已建立的物理意象内部解决。',
    hasMultimodalImages
      ? '铁律 4b（A3 真多模态参考图接地）：本次请求已附带已定版资产参考原图作为视觉 grounding，请对照参考图中的真实外貌、色彩与空间左右关系写分镜。'
      : '',
    MINIMAX_H3_SHOT_FIELD_RULE,
  ]
    .filter(Boolean)
    .join('\n');

  const prompt = [
    `项目：${projectTitle || '未命名影片'}（画幅 ${aspectRatio || '16:9'}） · 分集 ${episodeId || 'EP-01'}`,
    `期望为本场生成的镜头数参考：${targetShotCount || 4} 镜`,
    sceneAllocation ? `【S3 本场锁定配比预算】：${JSON.stringify(sceneAllocation)}` : '',
    lockedTwistAnchor ? `【S3 全片锁定反转落点】：${JSON.stringify(lockedTwistAnchor)}` : '',
    lockedCraftLocks ? `【D2 全局锁定表（音乐策略 / 光位基线 / 色温配额，只引用不新设）】：${JSON.stringify(lockedCraftLocks)}` : '',
    Array.isArray(clicheImageryBlacklist) && clicheImageryBlacklist.length > 0
      ? `【D3 卡带俗套意象黑名单（严禁命中）】：${JSON.stringify(clicheImageryBlacklist)}`
      : '',
    userDirective ? `导演调度指令：${userDirective}` : '',
    literaryScript ? `【S1 编剧定版稿对照】：\n${literaryScript}` : '',
    `目标拆镜场次：\n${JSON.stringify(scene)}`,
    stateLedger ? `【S2/S4 本集状态线台账（每镜须在 stateLedgerRefs 引用条目 ID）】：${JSON.stringify(stateLedger)}` : '',
    `视觉宪法：${JSON.stringify(visualConstitution ?? {})}`,
    stylePlaybook ? `风格 Playbook 约束：${JSON.stringify(stylePlaybook)}` : '',
    Array.isArray(characterProfiles) && characterProfiles.length > 0
      ? `人物档案（Want/Need/弧光/表演基线，表演须溯源）：${JSON.stringify(characterProfiles)}`
      : '',
    speakerMap?.length
      ? `【D1 说话人编号表（(Sx) 按全片首次开口顺序钉死，跨场跨镜不变，minimaxH3PromptEn 的说话人编号必须取自此表）】：${JSON.stringify(speakerMap)}`
      : '',
    `路由单裁决与否决约束：${JSON.stringify(routingSheet ?? {})}`,
    `本集《场记单》连续性事实：${JSON.stringify(continuitySheet ?? [])}`,
    `可用定版资产（含 A2 visualFacts 视觉事实表、A4 stateVariants 合法状态集、A6 subParts；linkedAssetIds 务必使用准确 id）：${JSON.stringify(assets ?? [])}`,
    cartridge ? `卡带预算与导演方法：${JSON.stringify(cartridge)}` : '',
    '请严格只输出一个中文 JSON 对象，包含 summary 和 shots 数组（每镜字段生成顺序必须先定 performanceBeat 表演节拍再推导 shotScale/fovDeg/cameraMovement）。',
  ]
    .filter(Boolean)
    .join('\n\n');

  const jsonSchema: Record<string, unknown> = {
    type: 'OBJECT',
    properties: {
      summary: { type: 'STRING' },
      shots: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            title: { type: 'STRING' },
            narrativeGroupId: { type: 'STRING' },
            narrativeGroupType: { type: 'STRING' },
            narrativePurpose: { type: 'STRING' },
            performanceBeat: {
              type: 'OBJECT',
              description: 'P2 表演节拍先行：先于景别与运镜生成，禁止纯形容词',
              properties: {
                actionChain: { type: 'STRING', description: '肌肉/肢体物理动作链' },
                eyeTask: { type: 'STRING', description: '视线落点与眼任务' },
                breath: { type: 'STRING', description: '呼吸节律（吸气/屏息/呼气）' },
                baselineSourceRef: { type: 'STRING', description: '溯源至 P1 角色表演基线' },
                derivedFramingRationale: { type: 'STRING', description: '由节拍推导景别与运镜依据' },
              },
              required: ['actionChain', 'eyeTask', 'breath'],
            },
            performance: { type: 'STRING' },
            action: { type: 'STRING' },
            emotion: { type: 'STRING' },
            shotScale: { type: 'STRING' },
            fovDeg: { type: 'NUMBER', description: '离散 FOV：84 / 63 / 47 / 29 / 18 / 12' },
            lensDistanceNote: { type: 'STRING' },
            cameraPosition: { type: 'STRING' },
            cameraAngle: { type: 'STRING' },
            cameraMovement: { type: 'STRING' },
            composition: { type: 'STRING' },
            subjectPlacement: { type: 'STRING' },
            spatialRelation: { type: 'STRING' },
            axisSide: { type: 'STRING' },
            eyelineDirection: { type: 'STRING' },
            lighting: { type: 'STRING' },
            colorPalette: { type: 'STRING' },
            visualStyle: { type: 'STRING' },
            inPoint: { type: 'STRING' },
            outPoint: { type: 'STRING' },
            durationSec: { type: 'NUMBER' },
            editTransition: { type: 'STRING' },
            continuityNotes: { type: 'STRING' },
            dialogue: { type: 'STRING' },
            audioNotes: { type: 'STRING' },
            linkedAssetIds: { type: 'ARRAY', items: { type: 'STRING' } },
            minimaxH3PromptEn: { type: 'STRING' },
            assetStates: {
              type: 'ARRAY',
              description: 'A4 状态变体绑定列表（仅当镜头使用某资产的登记状态变体时填写）',
              items: {
                type: 'OBJECT',
                properties: {
                  assetId: { type: 'STRING' },
                  stateName: { type: 'STRING' },
                },
                required: ['assetId', 'stateName'],
              },
            },
            stateLedgerRefs: { type: 'ARRAY', items: { type: 'STRING' } },
            blocking: {
              type: 'OBJECT',
              properties: {
                cameraX: { type: 'NUMBER' },
                cameraY: { type: 'NUMBER' },
                subjectX: { type: 'NUMBER' },
                subjectY: { type: 'NUMBER' },
                secondaryX: { type: 'NUMBER' },
                secondaryY: { type: 'NUMBER' },
                axisAngleDeg: { type: 'NUMBER' },
              },
            },
          },
          required: ['title', 'performanceBeat', 'performance', 'action', 'shotScale', 'fovDeg', 'cameraMovement'],
        },
      },
    },
    required: ['shots'],
  };

  return { systemInstruction, prompt, jsonSchema };
}

/**
 * Unified request validation & contract builder for `/api/generate/scenes`
 * shared by server.ts (Web) and desktopLlmBridge.ts (Tauri Desktop).
 */
export function prepareScenesGenerationContract(body: Record<string, unknown>): {
  episodeId: string;
  contract: { systemInstruction: string; prompt: string; jsonSchema: Record<string, unknown> };
} {
  const {
    projectTitle,
    episodeId,
    episodeTitle,
    literaryScript,
    inputScript,
    targetDurationSec,
    structurePlanPreview,
    stateLedger,
    visualConstitution,
    routingSheet,
    continuitySheet,
    assets,
    cartridge,
    userDirective,
  } = body as Record<string, any>;

  const faithful =
    (typeof literaryScript === 'string' && literaryScript.trim()) ||
    (typeof inputScript === 'string' && inputScript.trim()) ||
    '';
  if (!faithful) {
    throw new Error('缺少编剧部文学剧本定版稿（literaryScript），请先在编剧层定版后再执行 AI 智能拆场（S1）。');
  }

  return {
    episodeId: typeof episodeId === 'string' && episodeId.trim() ? episodeId.trim() : 'EP-01',
    contract: buildScenesPromptContract({
      projectTitle,
      episodeId,
      episodeTitle,
      literaryScript: typeof literaryScript === 'string' ? literaryScript : undefined,
      inputScript: typeof inputScript === 'string' ? inputScript : undefined,
      targetDurationSec,
      structurePlanPreview,
      stateLedger,
      visualConstitution,
      routingSheet,
      continuitySheet,
      assets,
      cartridge,
      userDirective,
    }),
  };
}

/**
 * Unified request validation & contract builder for `/api/generate/shots`
 * shared by server.ts (Web) and desktopLlmBridge.ts (Tauri Desktop).
 */
export function prepareShotsGenerationContract(
  body: Record<string, unknown>,
  validGroundingImagesCount: number
): {
  episodeId: string;
  sceneId: string;
  contract: { systemInstruction: string; prompt: string; jsonSchema: Record<string, unknown> };
} {
  const {
    projectTitle,
    aspectRatio,
    episodeId,
    scene,
    literaryScript,
    sceneAllocation,
    lockedTwistAnchor,
    lockedCraftLocks,
    clicheImageryBlacklist,
    stateLedger,
    visualConstitution,
    stylePlaybook,
    characterProfiles,
    speakerMap,
    routingSheet,
    continuitySheet,
    assets,
    cartridge,
    targetShotCount,
    userDirective,
  } = body as Record<string, any>;

  if (!scene || typeof scene !== 'object' || !scene.id) {
    throw new Error('缺少目标场次 scene 数据，无法执行 AI 拆镜。');
  }

  return {
    episodeId: typeof episodeId === 'string' && episodeId.trim() ? episodeId.trim() : 'EP-01',
    sceneId: String(scene.id),
    contract: buildShotsPromptContract({
      projectTitle,
      aspectRatio,
      episodeId,
      scene,
      literaryScript: typeof literaryScript === 'string' ? literaryScript : undefined,
      sceneAllocation,
      lockedTwistAnchor,
      lockedCraftLocks,
      clicheImageryBlacklist: Array.isArray(clicheImageryBlacklist) ? clicheImageryBlacklist : undefined,
      stateLedger,
      visualConstitution,
      stylePlaybook,
      characterProfiles,
      speakerMap: Array.isArray(speakerMap) ? speakerMap : undefined,
      routingSheet,
      continuitySheet,
      assets,
      cartridge,
      targetShotCount,
      userDirective,
      hasMultimodalImages: validGroundingImagesCount > 0,
    }),
  };
}

export function resolveShotGroundingMode(
  validGroundingImagesCount: number,
  visionFallbackUsed: boolean
): 'multimodal' | 'fact_sheet_fallback' | 'fact_sheet_only' {
  if (validGroundingImagesCount <= 0) return 'fact_sheet_only';
  return visionFallbackUsed ? 'fact_sheet_fallback' : 'multimodal';
}

const ASSET_IMAGE_CACHE_LIMIT = 24;
const ASSET_IMAGE_MAX_DIM = 1024;
const assetImageAttachmentCache = new Map<string, { mimeType: string; base64: string }>();

function cacheAssetImageAttachment(url: string, data: { mimeType: string; base64: string }) {
  if (assetImageAttachmentCache.size >= ASSET_IMAGE_CACHE_LIMIT) {
    const oldestKey = assetImageAttachmentCache.keys().next().value;
    if (oldestKey) assetImageAttachmentCache.delete(oldestKey);
  }
  assetImageAttachmentCache.set(url, data);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return typeof btoa === 'function' ? btoa(binary) : Buffer.from(bytes).toString('base64');
}

async function downscaleImageBlobIfNeeded(
  blob: Blob,
  mimeType: string
): Promise<{ mimeType: string; base64: string } | null> {
  if (
    typeof document === 'undefined' ||
    typeof createImageBitmap !== 'function' ||
    (blob.size < 300 * 1024 && (mimeType === 'image/jpeg' || mimeType === 'image/webp'))
  ) {
    return null;
  }
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(blob);
    const maxDim = Math.max(bitmap.width, bitmap.height);
    if (maxDim <= ASSET_IMAGE_MAX_DIM && blob.size < 300 * 1024) {
      return null;
    }
    const scale = maxDim > ASSET_IMAGE_MAX_DIM ? ASSET_IMAGE_MAX_DIM / maxDim : 1;
    const targetW = Math.max(1, Math.round(bitmap.width * scale));
    const targetH = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, targetW, targetH);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx <= 0) return null;
    return { mimeType: 'image/jpeg', base64: dataUrl.slice(commaIdx + 1) };
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

/**
 * Encodes an Asset's `referenceImageUrl` (data URL or browser-fetchable HTTP/asset URL)
 * into base64 for multimodal LLM vision endpoints (A1/A2 inspection and A3 shot grounding).
 * Downscales large images in browser environments and caches encoded payloads by URL.
 */
export async function loadAssetImageAsAttachment(
  asset: Pick<Asset, 'code' | 'name' | 'type' | 'referenceImageUrl'>,
  labelOverride?: string
): Promise<LlmImageAttachment | null> {
  const url = asset.referenceImageUrl?.trim();
  if (!url) return null;
  const label = labelOverride || `${asset.code} ${asset.name} (${asset.type})`;

  const cached = assetImageAttachmentCache.get(url);
  if (cached) {
    return { label, ...cached };
  }

  const dataMatch = url.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/);
  if (dataMatch) {
    let result = { mimeType: dataMatch[1], base64: dataMatch[2] };
    if (typeof fetch === 'function' && result.base64.length > 400 * 1024) {
      try {
        const blob = await (await fetch(url)).blob();
        const resized = await downscaleImageBlobIfNeeded(blob, result.mimeType);
        if (resized) result = resized;
      } catch {
        // fallback to original data URL payload
      }
    }
    cacheAssetImageAttachment(url, result);
    return { label, ...result };
  }

  if (typeof fetch !== 'function') return null;
  try {
    const resp = await fetch(url);
    if (!resp.ok) return null;
    const buf = await resp.arrayBuffer();
    if (buf.byteLength === 0 || buf.byteLength > 4 * 1024 * 1024) return null;
    const rawMime = resp.headers.get('content-type')?.split(';')[0]?.trim() || '';
    const mimeType = rawMime.startsWith('image/')
      ? rawMime
      : /\.jpe?g(\?|$)/i.test(url)
      ? 'image/jpeg'
      : /\.webp(\?|$)/i.test(url)
      ? 'image/webp'
      : 'image/png';
    const resized =
      typeof Blob !== 'undefined'
        ? await downscaleImageBlobIfNeeded(new Blob([buf], { type: mimeType }), mimeType)
        : null;
    const result = resized ?? { mimeType, base64: bytesToBase64(new Uint8Array(buf)) };
    cacheAssetImageAttachment(url, result);
    return { label, ...result };
  } catch {
    return null;
  }
}
