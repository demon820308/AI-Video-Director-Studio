import type { Episode, Project, Shot, ShotTake } from '../types/studio';
import { getActivePromptVersion } from '../machine/compileEngine';

export type StudioMode = 'simple' | 'pro';

export const STORAGE_KEY_STUDIO_MODE = 'ai_video_director_studio_mode';

export function loadStudioMode(): StudioMode {
  try {
    if (typeof localStorage === 'undefined') return 'pro';
    const raw = localStorage.getItem(STORAGE_KEY_STUDIO_MODE);
    return raw === 'simple' || raw === 'pro' ? raw : 'pro';
  } catch {
    return 'pro';
  }
}

export function saveStudioMode(mode: StudioMode): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY_STUDIO_MODE, mode);
  } catch {
    // ignore storage quota errors
  }
}

const UNSUPPORTED_BINARY_EXT = /\.(docx?|pdf|pages|wps|odt|rtf|xlsx?|pptx?|zip|rar|7z)$/i;

export function decodeScriptBytes(
  bytes: Uint8Array,
  fileName = ''
): { title: string; content: string } {
  if (UNSUPPORTED_BINARY_EXT.test(fileName)) {
    throw new Error(
      '暂不支持直接解析 Word/PDF 二进制文件，请另存为 .txt / .md / .fountain 纯文本，或直接复制粘贴剧本正文。'
    );
  }
  if (
    bytes.length >= 4 &&
    ((bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) ||
      (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) ||
      (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0))
  ) {
    throw new Error('检测到二进制文档（如 docx/pdf），请另存为 .txt 或 .md 纯文本剧本后再上传。');
  }
  const sampleLen = Math.min(bytes.length, 2048);
  for (let i = 0; i < sampleLen; i++) {
    if (bytes[i] === 0) {
      throw new Error('该文件不是纯文本剧本，请上传 UTF-8 / GBK 编码的 .txt、.md 或 .fountain 文件。');
    }
  }

  let text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  if (text.includes('\uFFFD')) {
    try {
      text = new TextDecoder('gb18030').decode(bytes);
    } catch {
      // keep utf-8 fallback if gb18030 is unavailable
    }
  }
  const content = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!content) {
    throw new Error('上传的剧本文件内容为空。');
  }
  const baseTitle = fileName
    .replace(/^.*[\\/]/, '')
    .replace(/\.[^.]+$/, '')
    .trim();
  return { title: baseTitle, content };
}

export async function readUploadedScriptFile(
  file: File
): Promise<{ title: string; content: string }> {
  const buf = await file.arrayBuffer();
  return decodeScriptBytes(new Uint8Array(buf), file.name);
}

export function summarizeScriptSynopsis(scriptText: string, maxLen = 180): string {
  const compact = scriptText
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^(?:#+|---+|\*\*\*+)$/.test(l))
    .slice(0, 6)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return compact.length > maxLen ? `${compact.slice(0, maxLen)}…` : compact;
}

export function areAllAssetsGenerated(project: Project): boolean {
  return (
    project.assets.length > 0 &&
    project.assets.every((a) => Boolean(a.referenceImageUrl || a.referenceStorageKey))
  );
}

export function isEpisodeStoryboardComplete(episode: Episode | undefined): boolean {
  if (!episode || episode.shots.length === 0) return false;
  const scenesToShot = episode.scenes.slice(0, 12);
  const allScenesCovered =
    scenesToShot.length === 0 ||
    scenesToShot.every((sc) => episode.shots.some((sh) => sh.sceneId === sc.id));
  return (
    allScenesCovered &&
    episode.shots.every((sh) => Boolean(getActivePromptVersion(sh)?.masterPrompt?.trim()))
  );
}

export function getShotVideoTakes(episode: Episode, shotId: string): ShotTake[] {
  return episode.takes.filter(
    (t) => t.shotId === shotId && (t.kind === 'video' || Boolean(t.videoUrl))
  );
}

export function getActiveShotVideoTake(episode: Episode, shot: Shot): ShotTake | undefined {
  const videoTakes = getShotVideoTakes(episode, shot.id);
  if (videoTakes.length === 0) return undefined;
  if (shot.selectedTakeNodeId) {
    const matched = videoTakes.find((t) => t.nodeId === shot.selectedTakeNodeId);
    if (matched) return matched;
  }
  return videoTakes[videoTakes.length - 1];
}

/** Keeps project synopsis and episode script separate without copying synopsis into inputScript. */
export function resolveSimpleStoryInputs(
  synopsis: string,
  scriptDraft?: string
): { synopsis: string; scriptDraft: string } {
  const cleanSynopsis = synopsis.trim();
  const cleanScript = (scriptDraft ?? '').trim();
  return {
    synopsis: cleanSynopsis || (cleanScript ? summarizeScriptSynopsis(cleanScript) : ''),
    scriptDraft: cleanScript,
  };
}

/** Combines distinct project synopsis and episode script for AI prep so neither overrides the other. */
export function composePrepInput(synopsis: string, scriptDraft?: string): string {
  const cleanSynopsis = synopsis.trim();
  const cleanScript = (scriptDraft ?? '').trim();
  if (cleanSynopsis && cleanScript && cleanSynopsis !== cleanScript) {
    return `【项目剧情梗概】\n${cleanSynopsis}\n\n【本集剧本原文】\n${cleanScript}`;
  }
  return cleanScript || cleanSynopsis;
}
