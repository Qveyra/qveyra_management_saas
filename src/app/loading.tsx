export default function Loading() {
  return (
    <div className="min-h-screen app-canvas px-4 py-5" aria-busy="true" aria-label="Loading page">
      <div className="mx-auto max-w-5xl space-y-5">
        <div className="h-16 rounded-2xl bg-card/80 border border-border animate-pulse" />
        <div className="h-36 rounded-3xl bg-card/80 border border-border animate-pulse" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="h-36 rounded-2xl bg-card/80 border border-border animate-pulse" />
          <div className="h-36 rounded-2xl bg-card/80 border border-border animate-pulse" />
        </div>
      </div>
    </div>
  );
}