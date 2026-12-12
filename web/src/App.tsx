// FILE: web/src/App.tsx
// Application routes: sign-in, the signed-in shell with its screens, and the states before the session is known.
import { LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";
import { Navigate, Route, Routes } from "react-router";
import { AuthProvider, useAuth } from "./auth";
import { AppShell } from "./components/AppShell";
import { LoginPage } from "./pages/LoginPage";
import { OverviewPage } from "./pages/OverviewPage";

function FullPage({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-6 py-12">
      {children}
    </main>
  );
}

function NotFound() {
  return (
    <div>
      <h1 className="text-xl font-semibold">Page not found</h1>
      <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
        There is nothing at this address.
      </p>
    </div>
  );
}

function AppRoutes() {
  const { state, retry } = useAuth();

  if (state.kind === "checking")
    return (
      <FullPage>
        <p
          className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400"
          role="status"
        >
          <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
          Contacting the API
        </p>
      </FullPage>
    );

  if (state.kind === "unreachable")
    return (
      <FullPage>
        <h1 className="text-xl font-semibold">MarketLens AI</h1>
        <p className="mt-2 text-sm text-red-700 dark:text-red-400" role="alert">
          Could not reach the API: {state.message}. Check your connection and
          try again.
        </p>
        <button
          type="button"
          onClick={retry}
          className="mt-4 self-start rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
        >
          Try again
        </button>
      </FullPage>
    );

  const signedIn = state.kind === "signed_in";
  return (
    <Routes>
      <Route
        path="/login"
        element={signedIn ? <Navigate to="/" replace /> : <LoginPage />}
      />
      <Route
        element={signedIn ? <AppShell /> : <Navigate to="/login" replace />}
      >
        <Route index element={<OverviewPage />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}

export function App() {
  return (
    <AuthProvider>
      <AppRoutes />
    </AuthProvider>
  );
}
