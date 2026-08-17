import Link from "next/link";

export default function MarketingHomePage() {
  return (
    <main className="mx-auto flex max-w-2xl flex-1 flex-col items-center justify-center gap-6 px-6 text-center">
      <h1 className="text-4xl font-semibold tracking-tight">
        Know <em>why</em>, not just who.
      </h1>
      <p className="max-w-md text-zinc-500">
        Connect your Sleeper league. Get start/sit calls grounded in real
        practice reports and snap trends — reasoning that can change from
        Wednesday to Friday as the week's news comes in, not a static
        projection.
      </p>
      <Link
        href="/leagues/connect"
        className="rounded-md bg-zinc-900 px-5 py-2.5 text-sm font-medium text-white dark:bg-white dark:text-zinc-900"
      >
        Connect your league
      </Link>
    </main>
  );
}
