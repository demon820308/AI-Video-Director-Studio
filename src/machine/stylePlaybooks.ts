import type { IntakeBudgetEstimate, SkillCartridge, StylePlaybook } from '../types/studio';

export const STYLE_PLAYBOOK_STORAGE_KEY = 'avds_style_playbooks_v1';

export const BUILTIN_STYLE_PLAYBOOKS: StylePlaybook[] = [
  {
    id: 'pb-clean-pro',
    name: '干净专业',
    paletteHex: ['#1E293B', '#F8FAFC', '#38BDF8', '#94A3B8'],
    lightingKeywords: ['柔光主调', '高清晰度', '中性白平衡'],
    pacing: 'moderate',
    consistencyAnchors: ['冷灰', '银蓝', '柔光', '干净', '中性'],
    typographyNote: '克制无衬线字幕，留白充足',
  },
  {
    id: 'pb-warm-narrative',
    name: '暖调叙事',
    paletteHex: ['#78350F', '#F59E0B', '#FEF3C7', '#292524'],
    lightingKeywords: ['暖钨丝灯', '金色逆光', '柔和阴影'],
    pacing: 'slow',
    consistencyAnchors: ['暖琥珀', '木质', '暖光', '金黄', '暖调'],
    typographyNote: '衬线或人文手写体片名，低对比暖白字幕',
  },
];

export function loadStylePlaybooks(): StylePlaybook[] {
  try {
    if (typeof localStorage === 'undefined') return [...BUILTIN_STYLE_PLAYBOOKS];
    const raw = localStorage.getItem(STYLE_PLAYBOOK_STORAGE_KEY);
    if (!raw) return [...BUILTIN_STYLE_PLAYBOOKS];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...BUILTIN_STYLE_PLAYBOOKS];
    const custom = parsed.filter(
      (item): item is StylePlaybook =>
        Boolean(item && typeof item === 'object' && typeof item.id === 'string' && typeof item.name === 'string')
    );
    const byId = new Map<string, StylePlaybook>();
    for (const pb of BUILTIN_STYLE_PLAYBOOKS) byId.set(pb.id, pb);
    for (const pb of custom) byId.set(pb.id, pb);
    return Array.from(byId.values());
  } catch {
    return [...BUILTIN_STYLE_PLAYBOOKS];
  }
}

export function saveStylePlaybook(playbook: StylePlaybook): StylePlaybook[] {
  const all = loadStylePlaybooks();
  const idx = all.findIndex((p) => p.id === playbook.id);
  const next = idx >= 0 ? all.map((p, i) => (i === idx ? playbook : p)) : [...all, playbook];
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STYLE_PLAYBOOK_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore storage quota errors
  }
  return next;
}

export function draftStylePlaybookFromVisualStyle(visualStyle: string): StylePlaybook {
  const text = visualStyle.trim() || '自然写实';
  const isWarm = /(暖|钨丝|胶片|琥珀|黄昏|复古|橙|金)/.test(text);
  const isFast = /(快切|动作|凌厉|紧张|高燃|赛博)/.test(text);
  return {
    id: `pb-draft-${Date.now().toString(36)}`,
    name: `草案 · ${text.slice(0, 12)}`,
    paletteHex: isWarm
      ? ['#78350F', '#D97706', '#FEF3C7', '#1C1917']
      : ['#0F172A', '#38BDF8', '#E2E8F0', '#475569'],
    lightingKeywords: isWarm ? ['暖色主光', '自然逆光'] : ['中性柔光', '清晰轮廓光'],
    pacing: isFast ? 'fast' : isWarm ? 'slow' : 'moderate',
    consistencyAnchors: isWarm ? ['暖调', '琥珀', '胶片'] : ['冷灰', '写实', '中性'],
  };
}

const WARM_TOKENS = ['暖', '琥珀', '金', '橙', '棕', '钨丝'];
const COOL_TOKENS = ['冷', '蓝', '青', '银', '冰', '灰'];
const CLASH_NEON_TOKENS = ['霓虹', '荧光', '赛博紫', '品红', '高饱和红'];

/**
 * Checks whether a shot's colorPalette contradicts the project's active StylePlaybook anchors.
 */
export function detectStylePlaybookColorConflict(
  shotColorPalette: string,
  playbook: StylePlaybook
): { conflicted: boolean; reason?: string } {
  const paletteText = shotColorPalette.trim();
  if (!paletteText || playbook.consistencyAnchors.length === 0) {
    return { conflicted: false };
  }
  const hitAnchor = playbook.consistencyAnchors.some(
    (anchor) => anchor.trim() && paletteText.includes(anchor.trim())
  );
  if (hitAnchor) {
    return { conflicted: false };
  }

  const anchorJoined = playbook.consistencyAnchors.join(' ');
  const pbIsWarm = WARM_TOKENS.some((t) => anchorJoined.includes(t));
  const pbIsCool = COOL_TOKENS.some((t) => anchorJoined.includes(t));
  const shotHasNeon = CLASH_NEON_TOKENS.some((t) => paletteText.includes(t));
  const shotHasCool = COOL_TOKENS.some((t) => paletteText.includes(t));
  const shotHasWarm = WARM_TOKENS.some((t) => paletteText.includes(t));

  if (shotHasNeon && !CLASH_NEON_TOKENS.some((t) => anchorJoined.includes(t))) {
    return {
      conflicted: true,
      reason: '镜头色彩包含霓虹/高饱和撞色，与当前 Playbook 一致性锚点无交集',
    };
  }
  if (pbIsWarm && !pbIsCool && shotHasCool && !shotHasWarm) {
    return {
      conflicted: true,
      reason: 'Playbook 为暖调锚点，但本镜色彩偏向冷青/冰蓝',
    };
  }
  if (pbIsCool && !pbIsWarm && shotHasWarm && !shotHasCool) {
    return {
      conflicted: true,
      reason: 'Playbook 为冷调/中性锚点，但本镜色彩偏向高暖色系',
    };
  }

  return { conflicted: false };
}

/**
 * Deterministic intake workload estimate (scenes, shots, LLM rounds).
 * Strictly avoids fabricating currency amounts (PRD 5.1).
 */
export function computeIntakeBudgetEstimate(
  targetDurationSec: number,
  cartridge?: SkillCartridge | null
): IntakeBudgetEstimate {
  const sec = Number.isFinite(targetDurationSec) && targetDurationSec > 0 ? targetDurationSec : 120;
  const minScenes = cartridge
    ? cartridge.budget.recommendedScenesMin
    : Math.max(2, Math.min(8, Math.round(sec / 35)));
  const maxScenes = cartridge
    ? cartridge.budget.recommendedScenesMax
    : Math.max(minScenes + 1, Math.min(12, Math.round(sec / 20)));
  const clipMax = cartridge?.budget.defaultClipMaxSec ?? 8;
  const shotMin = Math.max(minScenes * 2, Math.round(sec / Math.max(3, Math.min(8, clipMax))));
  const shotMax = Math.max(shotMin + 2, Math.round(sec / 2.5));
  return {
    sceneRange: `${minScenes}-${maxScenes} 场`,
    shotRange: `${shotMin}-${shotMax} 镜`,
    llmCallRounds: 4 + maxScenes,
  };
}
