import { useEffect, useState } from "react";

// ESPN's fantasy app is a single-page app — navigating from the draft room
// to a team's roster (or between leagues) by clicking around inside the app
// changes the URL via the History API, not a real browser navigation. Web
// extension content scripts only inject on real navigations, so without
// this, an already-mounted panel just keeps showing whatever was true at
// the moment it first loaded.
//
// Patching history.pushState/replaceState from this (isolated-world)
// content script does NOT intercept calls made in the page's own main-world
// JS — confirmed by direct testing, the worlds are more separated than
// that for this API. The reliable mechanism is chrome.webNavigation.
// onHistoryStateUpdated, which observes History-API navigation at the
// browser level regardless of which JS world triggered it; the background
// script (entrypoints/background.ts) relays it here as a runtime message.
// popstate is also handled directly since it's a real DOM event dispatched
// by the browser itself (covers back/forward navigation).
interface SpaNavigationMessage {
  type: "fourth-and-long:spa-navigation";
  url: string;
}

function isSpaNavigationMessage(msg: unknown): msg is SpaNavigationMessage {
  return typeof msg === "object" && msg !== null && (msg as { type?: unknown }).type === "fourth-and-long:spa-navigation";
}

export function useEspnUrlParam(name: string): string | null {
  const [value, setValue] = useState<string | null>(() => new URL(location.href).searchParams.get(name));

  useEffect(() => {
    const update = () => setValue(new URL(location.href).searchParams.get(name));

    window.addEventListener("popstate", update);

    function onMessage(message: unknown) {
      if (isSpaNavigationMessage(message)) update();
    }
    browser.runtime.onMessage.addListener(onMessage);

    update();
    return () => {
      window.removeEventListener("popstate", update);
      browser.runtime.onMessage.removeListener(onMessage);
    };
  }, [name]);

  return value;
}
