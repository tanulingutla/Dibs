import { useEffect, useState, type MouseEvent } from "react";

/** Tiny client-side routing for the public pages (/, /signup, /signin, /privacy, /terms). */
const EVENT = "dibs:navigate";

export function usePath(): string {
  const [path, setPath] = useState(() => location.pathname.replace(/\/$/, "") || "/");
  useEffect(() => {
    const update = () => setPath(location.pathname.replace(/\/$/, "") || "/");
    window.addEventListener("popstate", update);
    window.addEventListener(EVENT, update);
    return () => {
      window.removeEventListener("popstate", update);
      window.removeEventListener(EVENT, update);
    };
  }, []);
  return path;
}

export function go(path: string) {
  history.pushState(null, "", path);
  window.dispatchEvent(new Event(EVENT));
  window.scrollTo(0, 0);
}

/** onClick for <a href>: navigate in-app (keeps normal behaviour for new-tab clicks). */
export const navigate = (path: string) => (e: MouseEvent) => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  go(path);
};
