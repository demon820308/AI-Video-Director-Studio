import { ChevronDown } from 'lucide-react';
import type { ComfyNodeSummary } from '../types/studio';

interface ComfyNodeHoverCardProps {
  node: ComfyNodeSummary;
  comfyUrl: string;
  onSelectInput?: (nodeId: string, inputName: string) => void;
}

export function ComfyNodeHoverCard({ node, comfyUrl, onSelectInput }: ComfyNodeHoverCardProps) {
  const imageInput = node.inputs.find(
    (i) => !i.isLink && i.name === 'image' && i.valuePreview.trim().length > 0,
  );
  const baseUrl = comfyUrl.replace(/\/+$/, '');
  const thumbUrl =
    imageInput && node.classType.toLowerCase().includes('loadimage')
      ? `${baseUrl}/view?filename=${encodeURIComponent(imageInput.valuePreview)}&type=input`
      : null;

  const linkInputs = node.inputs.filter((i) => i.isLink);
  const widgetInputs = node.inputs.filter((i) => !i.isLink);

  return (
    <div className="w-full rounded-xl border border-[#3F3F46] bg-[#1E1E22] text-[#E4E4E7] shadow-2xl overflow-hidden text-xs">
      {/* Nodes 2.0 Header */}
      <div
        className="px-3.5 py-2.5 flex items-center justify-between gap-2 border-b border-[#2E2E34]"
        style={node.bgcolor ? { backgroundColor: node.bgcolor } : undefined}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <ChevronDown className="h-3.5 w-3.5 text-[#A1A1AA] shrink-0" />
          <span className="font-medium truncate text-[#F4F4F5]">
            {node.title || node.displayName}
          </span>
        </div>
        <span className="text-[10px] text-[#A1A1AA] font-mono truncate max-w-[120px]">
          {node.classType}
        </span>
      </div>

      <div className="p-3 space-y-2.5">
        {/* Inputs (Left) & Outputs (Right) */}
        {(linkInputs.length > 0 || node.outputs.length > 0) && (
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1 min-w-0">
              {linkInputs.map((inp) => (
                <div key={inp.name} className="flex items-center gap-1.5 text-[11px] text-[#A1A1AA]">
                  <span className="h-2 w-2 rounded-full bg-[#A1A1AA] shrink-0" />
                  <span className="truncate">{inp.name}</span>
                </div>
              ))}
            </div>
            <div className="space-y-1 text-right ml-auto">
              {node.outputs.map((out, idx) => (
                <div key={`${out}-${idx}`} className="flex items-center justify-end gap-1.5 text-[11px] text-[#D4D4D8]">
                  <span>{out}</span>
                  <span className="h-2 w-2 rounded-full bg-[#A1A1AA] shrink-0" />
                </div>
              ))}
            </div>
          </div>
        )}

        {thumbUrl && (
          <div className="rounded-lg border border-[#34343B] bg-[#141417] p-1.5 flex items-center gap-2">
            <img
              src={thumbUrl}
              alt={imageInput?.valuePreview}
              className="h-12 w-12 object-cover rounded"
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).style.display = 'none';
              }}
            />
            <span className="text-[11px] text-[#D4D4D8] font-mono truncate">
              {imageInput?.valuePreview}
            </span>
          </div>
        )}

        {/* Widgets (Nodes 2.0 label + rounded dark pill) */}
        <div className="space-y-1.5">
          {widgetInputs.map((inp) => (
            <div
              key={inp.name}
              onClick={() => onSelectInput?.(node.nodeId, inp.name)}
              className={`grid grid-cols-12 items-center gap-2 rounded-md px-1 py-0.5 ${
                onSelectInput ? 'hover:bg-[#2A2A32] cursor-pointer' : ''
              }`}
            >
              <span className="col-span-4 text-[11px] text-[#A1A1AA] truncate">
                {inp.name}
              </span>
              <div className="col-span-8 rounded-md bg-[#2B2B31] border border-[#383840] px-2.5 py-1 text-[11px] text-[#F4F4F5] font-mono truncate">
                {inp.valuePreview || '""'}
              </div>
            </div>
          ))}
        </div>

        {/* Footer: #ID pill + downstream links */}
        <div className="pt-1 flex flex-wrap items-center justify-between gap-2">
          <span className="px-2 py-0.5 rounded-full bg-[#2B2B31] text-[#A1A1AA] text-[10px] font-mono">
            #{node.nodeId}
          </span>
          {node.downstream.length > 0 && (
            <span className="text-[10px] text-emerald-400 font-mono truncate max-w-[200px]">
              {node.downstream[0]}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
