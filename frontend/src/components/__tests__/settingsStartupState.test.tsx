// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

// Exercise the real AuthProvider and Settings page together. Only Supabase
// transport, navigation, animation and unrelated profile loading are stubbed.
const h = vi.hoisted(() => ({
  getSession: vi.fn(), signOut: vi.fn(), preferences: vi.fn(),
  router: { replace: vi.fn() },
  callback: null as null | ((event: string, session: unknown) => void),
  profile: { first_name: "Alice", last_name: "Smith" },
}));
vi.mock("next/navigation", () => ({ useRouter: () => h.router }));
vi.mock("framer-motion", () => ({
  motion: { div: ({ children }: { children: ReactNode }) => <div>{children}</div> },
}));
vi.mock("@/hooks/useProfile", () => ({ useProfile: () => ({ profile: h.profile }) }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({
  auth: {
    getSession: h.getSession, signOut: h.signOut,
    onAuthStateChange: (cb: typeof h.callback) => {
      h.callback = cb;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    },
  },
  from: () => ({ select: () => ({ eq: () => ({ single: h.preferences }) }) }),
}) }));

import { AuthProvider } from "@/context/AuthContext";
import SettingsPage from "@/app/settings/page";

const session = (token = "test-token") => ({ access_token: token, user: { id: "A", email: "test@example.com" } });
const renderPage = () => render(<AuthProvider><SettingsPage /></AuthProvider>);
function pendingSession() {
  let resolve!: (value: unknown) => void;
  h.getSession.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  return (value: unknown) => resolve(value);
}
beforeEach(() => {
  h.getSession.mockReset().mockResolvedValue({ data: { session: session() }, error: null });
  h.signOut.mockReset().mockResolvedValue(undefined);
  h.preferences.mockReset().mockResolvedValue({ data: null, error: null });
  h.router.replace.mockReset();
  h.callback = null;
});
afterEach(cleanup);

describe("Settings startup with the real session lifecycle", () => {
  it("stays on Settings while a refresh restores the existing session", async () => {
    const resolve = pendingSession();
    renderPage();
    expect(h.router.replace).not.toHaveBeenCalled();
    expect(screen.queryByPlaceholderText("First name")).toBeNull();
    expect(h.preferences).not.toHaveBeenCalled();
    await act(async () => { resolve({ data: { session: session() }, error: null }); });
    expect(await screen.findByPlaceholderText("First name")).toBeTruthy();
    expect(h.router.replace).not.toHaveBeenCalled();
    expect(h.signOut).not.toHaveBeenCalled();
  });

  it("redirects to the existing sign-in destination only after signed-out resolution", async () => {
    const resolve = pendingSession();
    renderPage();
    expect(h.router.replace).not.toHaveBeenCalled();
    await act(async () => { resolve({ data: { session: null }, error: null }); });
    expect(h.router.replace).toHaveBeenCalledExactlyOnceWith("/auth");
    expect(screen.queryByPlaceholderText("First name")).toBeNull();
    expect(h.preferences).not.toHaveBeenCalled();
  });

  it.each(["rejected", "returned error", "malformed"])("preserves signed-out handling when initialization is %s", async failure => {
    if (failure === "rejected") h.getSession.mockRejectedValueOnce(new Error("offline"));
    else h.getSession.mockResolvedValueOnce(failure === "returned error"
      ? { data: { session: session() }, error: { message: "unavailable" } }
      : { data: { session: { user: { id: "A" } } }, error: null });
    renderPage();
    await waitFor(() => expect(h.router.replace).toHaveBeenCalledExactlyOnceWith("/auth"));
    expect(screen.queryByPlaceholderText("First name")).toBeNull();
    expect(h.preferences).not.toHaveBeenCalled();
    expect(h.signOut).not.toHaveBeenCalled();
  });

  it("keeps the page during token refresh", async () => {
    renderPage();
    await screen.findByPlaceholderText("First name");
    await act(async () => { h.callback!("TOKEN_REFRESHED", session("new-token")); });
    expect(screen.getByPlaceholderText("First name")).toBeTruthy();
    expect(h.router.replace).not.toHaveBeenCalled();
    expect(h.signOut).not.toHaveBeenCalled();
  });

  it("still redirects and hides the form after a genuine sign-out event", async () => {
    renderPage();
    await screen.findByPlaceholderText("First name");
    await act(async () => { h.callback!("SIGNED_OUT", null); });
    expect(h.router.replace).toHaveBeenCalledExactlyOnceWith("/auth");
    expect(screen.queryByPlaceholderText("First name")).toBeNull();
  });

  it("does not let a stale initial result redirect a newer restored session", async () => {
    const resolve = pendingSession();
    renderPage();
    await act(async () => { h.callback!("SIGNED_IN", session()); });
    await act(async () => { resolve({ data: { session: null }, error: null }); });
    expect(screen.getByPlaceholderText("First name")).toBeTruthy();
    expect(h.router.replace).not.toHaveBeenCalled();
  });
});
