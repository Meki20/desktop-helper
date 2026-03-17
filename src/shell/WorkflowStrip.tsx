import type { ActiveWorkflow } from "@/types/module";

interface Props {
  workflows: ActiveWorkflow[];
  onCancel: (id: string) => void;
  onExpand: (id: string) => void;
}

export default function WorkflowStrip({ workflows, onCancel, onExpand }: Props) {
  if (workflows.length === 0) return null;

  return (
    <div className="flex items-center gap-2 px-6 py-2 overflow-x-auto">
      <span className="text-[10px] uppercase tracking-widest text-fg-3 shrink-0 font-semibold">
        Running
      </span>
      {workflows.map((wf) => {
        const current = wf.steps[wf.currentStep];
        const pct = ((wf.currentStep + 1) / wf.steps.length) * 100;
        return (
          <div
            key={wf.id}
            role="button"
            tabIndex={0}
            onClick={() => onExpand(wf.id)}
            onKeyDown={(e) => { if (e.key === "Enter") onExpand(wf.id); }}
            className="group flex items-center gap-2 pl-3 pr-2 py-1.5 rounded-full bg-card border border-line hover:border-blue/30 transition-all shrink-0 cursor-pointer relative overflow-hidden"
          >
            <div className="absolute bottom-0 left-0 h-[2px] bg-blue rounded-full" style={{ width: `${pct}%` }} />
            <div className="w-1.5 h-1.5 rounded-full bg-blue animate-pulse" />
            <span className="text-[11px] text-fg font-medium">{wf.name}</span>
            <span className="text-[10px] text-fg-3">{current?.label ?? "..."}</span>
            <button
              onClick={(e) => { e.stopPropagation(); onCancel(wf.id); }}
              className="opacity-0 group-hover:opacity-100 p-0.5 text-fg-3 hover:text-red transition-all"
            >
              <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        );
      })}
    </div>
  );
}
