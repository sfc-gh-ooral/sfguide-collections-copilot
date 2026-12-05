// 404 inside the app frame: a short note and the way back to the queue.
import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="panel max-w-lg mx-auto mt-10 p-6 text-center">
      <h1 className="text-[22px] font-bold">Page not found</h1>
      <p className="text-sm muted mt-2">That page isn&apos;t part of the Recovery Desk. The portfolio and today&apos;s queue are a click away.</p>
      <div className="flex flex-wrap justify-center gap-2 mt-5">
        <Link href="/" className="btn no-underline">Portfolio</Link>
        <Link href="/queue/" className="btn btn-primary no-underline">Today&apos;s queue</Link>
      </div>
    </div>
  );
}
