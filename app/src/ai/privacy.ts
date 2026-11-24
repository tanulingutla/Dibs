import { useSyncExternalStore } from "react";

/**
 * "Private mode": every AI call is forced to InferenceMode.ONLY_ON_DEVICE.
 * Stored per device (it describes this browser's capability and the user's choice here).
 */
const KEY = "earlybird.privateMode";
const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

let current = read();

export function getPrivateMode(): boolean {
  return current;
}

export function setPrivateMode(on: boolean) {
  current = on;
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    /* storage blocked: keep in memory */
  }
  listeners.forEach((l) => l());
}

export function usePrivateMode(): [boolean, (on: boolean) => void] {
  const value = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getPrivateMode,
  );
  return [value, setPrivateMode];
}
