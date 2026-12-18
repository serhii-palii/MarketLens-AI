// FILE: web/src/useLoad.ts
// Runs one request when a screen opens or its inputs change, and reports loading, ready, or error.
import { useEffect, useState } from "react";
import { ApiError } from "./api-client";
import { useAuth } from "./auth";

export type Load<T> =
  | { kind: "loading" }
  | { kind: "ready"; value: T }
  | { kind: "error"; message: string; status: number | null };

// Signs the user out when the API says the session has ended. Data that is already on screen stays visible while it
// reloads, so a reload does not flash an empty screen.
export function useLoad<T>(
  load: (signal: AbortSignal) => Promise<T>,
  deps: readonly unknown[],
): Load<T> {
  const { expire } = useAuth();
  const [state, setState] = useState<Load<T>>({ kind: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    setState((current) =>
      current.kind === "ready" ? current : { kind: "loading" },
    );
    load(controller.signal)
      .then((value) => setState({ kind: "ready", value }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) {
          expire();
          return;
        }
        setState({
          kind: "error",
          message: error instanceof Error ? error.message : "Unknown error.",
          status: error instanceof ApiError ? error.status : null,
        });
      });
    return () => controller.abort();
    // The caller lists exactly the inputs that should restart the request.
  }, deps);

  return state;
}
