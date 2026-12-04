"use client";
// The field rows on a review page (Graham, 2026-12-04): only the relevant rows show at first
// (changed, or with comments); "Expand to see all fields" shows every row, "Collapse irrelevant fields" hides the rest
// again. Rows marked with `group-data-[all=true]/rows:block` stay hidden until expanded.
import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";

export default function RowsToggle({ hidden, children }: { hidden: number; children: ReactNode }) {
  const [all, setAll] = useState(false);
  return (
    <div className="group/rows" data-all={all}>
      {children}
      {hidden > 0 && (
        <div className="mt-4 flex justify-center">
          <button type="button" onClick={() => setAll(!all)} className="inline-flex items-center gap-1.5 rounded-full border border-white/50 px-28 py-[6px] max-md:px-6 text-[14px] hover:border-white">
            {all ? "Collapse irrelevant fields" : "Expand to see all fields"}
            {all ? <ChevronUp size={15} aria-hidden /> : <ChevronDown size={15} aria-hidden />}
          </button>
        </div>
      )}
    </div>
  );
}
