import { storage } from "#imports";

export interface StoredAuth {
  token: string;
  email: string;
}

// Shared between the background service worker (writes it, after the auth
// bridge hands off a token) and the popup (reads it, to show connect vs.
// connected state). storage.defineItem gives both a typed accessor and a
// .watch() for reactive UI without polling.
export const authStorage = storage.defineItem<StoredAuth | null>("local:auth", {
  fallback: null,
});
