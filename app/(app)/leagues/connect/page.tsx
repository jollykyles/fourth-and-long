import Link from "next/link";

export default function ChoosePlatformPage() {
  return (
    <main className="mx-auto flex max-w-xl flex-col gap-6 px-6 py-16">
      <h1 className="text-2xl font-semibold">Where's your league?</h1>
      <div className="flex flex-col gap-3">
        <Link
          href="/leagues/connect/sleeper"
          className="rounded-md border border-zinc-200 px-4 py-4 text-left hover:border-zinc-400 dark:border-zinc-800 dark:hover:border-zinc-600"
        >
          <span className="font-medium">Sleeper</span>
          <p className="mt-1 text-sm text-zinc-500">Just needs your league ID — no login required.</p>
        </Link>
        <Link
          href="/leagues/connect/espn"
          className="rounded-md border border-zinc-200 px-4 py-4 text-left hover:border-zinc-400 dark:border-zinc-800 dark:hover:border-zinc-600"
        >
          <span className="font-medium">ESPN</span>
          <p className="mt-1 text-sm text-zinc-500">Needs two values from your browser session (no official login for apps).</p>
        </Link>
      </div>
    </main>
  );
}
