"use client";
// The field rows on a review page (Graham, 2026-12-04): only the relevant rows show at first
// (changed, or with comments); "Expand" at the bottom shows every row, "Collapse" hides the rest
// again. Rows marked with `group-data-[all=true]/rows:block` stay hidden until expanded.
import { useState, type ReactNode } from "react";

export default function RowsToggle({ hidden, children }: { hidden: number; children: ReactNode }) {
  const [all, setAll] = useState(false);
  return (
    <div className="group/rows" data-all={all}>
      {children}
      {hidden > 0 && (
        <button type="button" onClick={() => setAll(!all)} className="mt-4 rounded-full border border-white/50 px-3.5 py-[6px] text-[14px] hover:border-white">
          {all ? "Collapse" : "Expand"}
        </button>
      )}
    </div>
  );
}
