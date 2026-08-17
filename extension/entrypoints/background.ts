import { authStorage } from "@/lib/authStorage";
import { WEB_APP_URL } from "@/lib/config";

interface AuthBridgeMessage {
  type: "fourth-and-long:auth";
  token: string;
  email: string;
}

function isAuthBridgeMessage(msg: unknown): msg is AuthBridgeMessage {
  return (
    typeof msg === "object" &&
    msg !== null &&
    (msg as { type?: unknown }).type === "fourth-and-long:auth" &&
    typeof (msg as { token?: unknown }).token === "string" &&
    typeof (msg as { email?: unknown }).email === "string"
  );
}

export default defineBackground(() => {
  // The web-app-to-extension auth handoff: /extension/connect (only
  // reachable signed in) mints a token via /api/extension/auth and sends it
  // here. externally_connectable in wxt.config.ts restricts which origins
  // are even allowed to reach this listener at all, but sender.url is
  // checked again here too, since onMessageExternal fires for any allowed
  // origin, not just our own specific page.
  browser.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
    if (!sender.url || !sender.url.startsWith(WEB_APP_URL)) {
      sendResponse({ success: false, error: "Untrusted sender." });
      return;
    }
    if (!isAuthBridgeMessage(message)) {
      sendResponse({ success: false, error: "Unrecognized message." });
      return;
    }

    authStorage.setValue({ token: message.token, email: message.email }).then(() => {
      sendResponse({ success: true });
    });
    return true; // keep the message channel open for the async sendResponse above
  });
});
