export interface ComfyNodeInputSummary {
  name: string;
  valueType: "string" | "number" | "boolean" | "link" | "unknown";
  isLink: boolean;
  linkedFrom?: string | null;
  valuePreview?: string;
}

export interface ComfyNodeSummary {
  nodeId: string;
  classType: string;
  displayName: string;
  title?: string | null;
  bgcolor?: string | null;
  inputs: ComfyNodeInputSummary[];
  outputs: string[];
  downstream: string[];
}

interface ComfyNodeHoverCardProps {
  node: ComfyNodeSummary;
  comfyUrl: string;
  onSelectInput?: (nodeId: string, inputName: string) => void;
}

export function ComfyNodeHoverCard({ node, comfyUrl, onSelectInput }: ComfyNodeHoverCardProps) {
  const imageInput = node.inputs.find(
    (i) => !i.isLink && i.name === "image" && (i.valuePreview ?? "").trim().length > 0,
  );
  const baseUrl = comfyUrl.replace(/\/+$/, "");
  const thumbUrl =
    imageInput && node.classType.toLowerCase().includes("loadimage")
      ? `${baseUrl}/view?filename=${encodeURIComponent(imageInput.valuePreview ?? "")}&type=input`
      : null;

  const linkInputs = node.inputs.filter((i) => i.isLink);
  const widgetInputs = node.inputs.filter((i) => !i.isLink);

  return (
    <div className="w-full overflow-hidden rounded-xl border border-[#3F3F46] bg-[#1E1E22] text-xs text-[#E4E4E7] shadow-2xl">
      <div
        className="flex items-center justify-between gap-2 border-b border-[#2E2E34] px-3.5 py-2.5"
        style={node.bgcolor ? { backgroundColor: node.bgcolor } : undefined}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <svg className="h-3.5 w-3.5 shrink-0 text-[#A1A1AA]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="m6 9 6 6 6-6" />
          </svg>
          <span className="truncate font-medium text-[#F4F4F5]">{node.title || node.displayName}</span>
        </div>
        <span className="max-w-[120px] truncate font-mono text-[10px] text-[#A1A1AA]">{node.classType}</span>
      </div>

      <div className="space-y-2.5 p-3">
        {(linkInputs.length > 0 || node.outputs.length > 0) && (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              {linkInputs.map((inp) => (
                <div key={inp.name} className="flex items-center gap-1.5 text-[11px] text-[#A1A1AA]">
                  <span className="h-2 w-2 shrink-0 rounded-full bg-[#A1A1AA]" />
                  <span className="truncate">{inp.name}</span>
                </div>
              ))}
            </div>
            <div className="ml-auto space-y-1 text-right">
              {node.outputs.map((out, idx) => (
                <div key={`${out}-${idx}`} className="flex items-center justify-end gap-1.5 text-[11px] text-[#D4D4D8]">
                  <span>{out}</span>
                  <span className="h-2 w-2 shrink-0 rounded-full bg-[#A1A1AA]" />
                </div>
              ))}
            </div>
          </div>
        )}

        {thumbUrl && (
          <div className="flex items-center gap-2 rounded-lg border border-[#34343B] bg-[#141417] p-1.5">
            <img
              src={thumbUrl}
              alt={imageInput?.valuePreview}
              className="h-12 w-12 rounded object-cover"
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).style.display = "none";
              }}
            />
            <span className="truncate font-mono text-[11px] text-[#D4D4D8]">{imageInput?.valuePreview}</span>
          </div>
        )}

        <div className="space-y-1.5">
          {widgetInputs.map((inp) => (
            <div
              key={inp.name}
              onClick={() => onSelectInput?.(node.nodeId, inp.name)}
              className={`grid grid-cols-12 items-center gap-2 rounded-md px-1 py-0.5 ${
                onSelectInput ? "cursor-pointer hover:bg-[#2A2A32]" : ""
              }`}
            >
              <span className="col-span-4 truncate text-[11px] text-[#A1A1AA]">{inp.name}</span>
              <div className="col-span-8 truncate rounded-md border border-[#383840] bg-[#2B2B31] px-2.5 py-1 font-mono text-[11px] text-[#F4F4F5]">
                {inp.valuePreview || '""'}
              </div>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <span className="rounded-full bg-[#2B2B31] px-2 py-0.5 font-mono text-[10px] text-[#A1A1AA]">
            #{node.nodeId}
          </span>
          {node.downstream.length > 0 && (
            <span className="max-w-[200px] truncate font-mono text-[10px] text-emerald-400">
              {node.downstream[0]}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
