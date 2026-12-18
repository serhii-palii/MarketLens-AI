// FILE: web/src/App.tsx
// Application routes: sign-in, the signed-in shell with its screens, and the states before the session is known.
import { LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";
import { Navigate, Route, Routes } from "react-router";
import { AuthProvider, useAuth } from "./auth";
import { AppShell } from "./components/AppShell";
import { LoginPage } from "./pages/LoginPage";
import { CompetitorsPage } from "./pages/CompetitorsPage";
import { FindingPage } from "./pages/FindingPage";
import { OverviewPage } from "./pages/OverviewPage";
import { ReviewListPage } from "./pages/ReviewListPage";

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
      <p className="mt-1 text-sm text-muted">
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
        <p className="flex items-center gap-2 text-sm text-muted" role="status">
          <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
          Contacting the API
        </p>
      </FullPage>
    );

  if (state.kind === "unreachable")
    return (
      <FullPage>
        <h1 className="text-xl font-semibold">MarketLens AI</h1>
        <p className="mt-2 text-sm text-danger" role="alert">
          Could not reach the API: {state.message}. Check your connection and
          try again.
        </p>
        <button
          type="button"
          onClick={retry}
          className="mt-4 self-start rounded-md bg-accent px-3 py-2 text-sm font-medium text-on-accent hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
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
        <Route path="review" element={<ReviewListPage />} />
        <Route path="competitors" element={<CompetitorsPage />} />
        <Route path="review/:analysisId" element={<FindingPage />} />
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
