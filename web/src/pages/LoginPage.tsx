// FILE: web/src/pages/LoginPage.tsx
// Sign-in form for the private owner workspace.
import { LoaderCircle } from "lucide-react";
import { useState, type FormEvent } from "react";
import { ApiError } from "../api-client";
import { useAuth } from "../auth";

function messageFor(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return "That key is not correct.";
    if (error.status === 429)
      return "Too many failed attempts today. Try again tomorrow.";
    if (error.status === 503) return "Sign-in is not set up on this server.";
    return "The request was not accepted. Reload the page and try again.";
  }
  return "Could not reach the server. Check your connection and try again.";
}

export function LoginPage() {
  const { signIn } = useAuth();
  const [accessKey, setAccessKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || accessKey === "") return;
    setBusy(true);
    setError(null);
    try {
      await signIn(accessKey);
    } catch (caught) {
      // The key is cleared after a failure so it does not linger on screen.
      setAccessKey("");
      setError(messageFor(caught));
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-6 py-12">
      <h1 className="text-2xl font-semibold">MarketLens AI</h1>
      <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
        Sign in to the private workspace.
      </p>

      <form
        onSubmit={(event) => void submit(event)}
        className="mt-6 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
      >
        <label htmlFor="access-key" className="block text-sm font-medium">
          Owner access key
        </label>
        <input
          id="access-key"
          name="accessKey"
          type="password"
          autoComplete="off"
          required
          value={accessKey}
          onChange={(event) => setAccessKey(event.target.value)}
          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-indigo-600 dark:border-slate-700 dark:bg-slate-950"
        />
        <div
          role="alert"
          className="min-h-5 pt-2 text-sm text-red-700 dark:text-red-400"
        >
          {error}
        </div>
        <button
          type="submit"
          disabled={busy || accessKey === ""}
          className="mt-2 flex w-full items-center justify-center gap-2 rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-60"
        >
          {busy && (
            <LoaderCircle
              size={14}
              className="animate-spin"
              aria-hidden="true"
            />
          )}
          Sign in
        </button>
      </form>
    </main>
  );
}
