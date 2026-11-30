import React from 'react';
import { convertFileSrc, isTauri } from '@tauri-apps/api/core';
import { Check } from 'lucide-react';
import type { CanvasCandidate } from '../lib/yoyoCanvasClient';

interface CanvasCandidateStripProps {
  candidates: CanvasCandidate[];
  primaryNodeId?: string;
  disabled?: boolean;
  onSelect: (candidate: CanvasCandidate) => void;
}

/** Displays multi-card canvas image candidates so users can switch back to prior versions. */
export function CanvasCandidateStrip({
  candidates,
  primaryNodeId,
  disabled = false,
  onSelect,
}: CanvasCandidateStripProps) {
  if (candidates.length <= 1) return null;

  return (
    <div className="flex items-center gap-2 overflow-x-auto pb-1">
      <span className="text-[11px] text-zinc-500 shrink-0">
        画布抽卡 ({candidates.length})：
      </span>
      {candidates.map((cand, idx) => {
        const isPrimary = primaryNodeId === cand.nodeId;
        const thumbSrc =
          cand.filePath && isTauri() ? convertFileSrc(cand.filePath) : cand.mediaUrl || '';
        const label = cand.seq != null ? `#${String(cand.seq).padStart(2, '0')}` : `卡 ${idx + 1}`;
        return (
          <button
            key={cand.nodeId}
            type="button"
            disabled={disabled}
            onClick={() => onSelect(cand)}
            title={`设为当前参考图：${cand.title || label}`}
            className={`inline-flex items-center gap-1.5 px-2 py-1 rounded border text-[11px] shrink-0 transition-colors disabled:opacity-50 ${
              isPrimary
                ? 'border-emerald-600 bg-emerald-50 text-emerald-800 font-medium'
                : 'border-zinc-200 bg-white text-zinc-600 hover:border-zinc-400'
            }`}
          >
            {thumbSrc && (
              <img
                src={thumbSrc}
                alt={label}
                className="w-7 h-5 rounded-xs object-cover border border-zinc-200"
              />
            )}
            {isPrimary && <Check className="h-3 w-3 shrink-0" />}
            <span>{label}</span>
          </button>
        );
      })}
    </div>
  );
}
