// FILE: web/src/auth.tsx
// Sign-in state for the owner workspace: checks the session on load and exposes sign-in, sign-out, and expiry.
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { fetchSession, login, logout } from "./api-client";

export type AuthState =
  | { kind: "checking" }
  | { kind: "signed_out" }
  | { kind: "signed_in" }
  | { kind: "unreachable"; message: string };

interface AuthContextValue {
  state: AuthState;
  // Throws an ApiError when the key is wrong or sign-in is blocked.
  signIn: (accessKey: string) => Promise<void>;
  signOut: () => Promise<void>;
  // Called when the API says the session is no longer valid.
  expire: () => void;
  retry: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ kind: "checking" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState({ kind: "checking" });
    fetchSession(controller.signal)
      .then((authenticated) =>
        setState({ kind: authenticated ? "signed_in" : "signed_out" }),
      )
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          kind: "unreachable",
          message: error instanceof Error ? error.message : "Unknown error.",
        });
      });
    return () => controller.abort();
  }, [attempt]);

  const value = useMemo<AuthContextValue>(
    () => ({
      state,
      signIn: async (accessKey) => {
        await login(accessKey);
        setState({ kind: "signed_in" });
      },
      signOut: async () => {
        // The local state changes even if the request fails, so the screen never stays signed in by mistake.
        await logout().catch(() => undefined);
        setState({ kind: "signed_out" });
      },
      expire: () => setState({ kind: "signed_out" }),
      retry: () => setAttempt((count) => count + 1),
    }),
    [state],
  );

  return <AuthContext value={value}>{children}</AuthContext>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside an AuthProvider.");
  return value;
}
