export function PageSkeleton({ cards = 4, rows = 4 }: { cards?: number; rows?: number }) {
  return (
    <div className="space-y-6 animate-pulse" aria-busy="true">
      <div className="space-y-2">
        <div className="h-4 w-32 rounded-full bg-[#EFE6D8]" />
        <div className="h-8 w-64 rounded-xl bg-[#E8DFD3]" />
        <div className="h-4 w-96 max-w-full rounded-lg bg-[#EFE6D8]" />
      </div>

      {cards > 0 && (
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: cards }).map((_, i) => (
            <div key={i} className="rounded-2xl border border-[#E8DFD3] bg-white p-5 space-y-3">
              <div className="h-3 w-24 rounded bg-[#EFE6D8]" />
              <div className="h-8 w-20 rounded-lg bg-[#E8DFD3]" />
              <div className="h-3 w-36 rounded bg-[#F6EFE6]" />
            </div>
          ))}
        </div>
      )}

      {rows > 0 && (
        <div className="rounded-2xl border border-[#E8DFD3] bg-white p-6 space-y-3">
          {Array.from({ length: rows }).map((_, i) => (
            <div key={i} className="h-11 rounded-xl bg-[#FAF7F2] border border-[#EFE7DB]" />
          ))}
        </div>
      )}
    </div>
  );
}
