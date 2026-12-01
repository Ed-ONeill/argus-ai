// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const mocks = vi.hoisted(() => ({
  auth: { user: { id: "A", user_metadata: {} } as { id: string; user_metadata: object } | null },
  metadata: vi.fn(), write: vi.fn(), refetch: vi.fn(), replace: vi.fn(),
  profile: { first_name: "Alice", last_name: "Smith" },
}));
vi.mock("@/context/AuthContext", () => ({ useAuth: () => mocks.auth }));
vi.mock("@/hooks/useProfile", () => ({ useProfile: () => ({ profile: mocks.profile, refetch: mocks.refetch }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: mocks.replace }) }));
vi.mock("framer-motion", () => ({
  AnimatePresence: ({ children }: { children: ReactNode }) => children,
  motion: { div: ({ children }: { children: ReactNode }) => <div>{children}</div> },
}));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({
  auth: { updateUser: mocks.metadata },
  from: (table: string) => ({
    upsert: (payload: Record<string, unknown>) => ({ select: () => ({ single: () => mocks.write(table, payload) }) }),
    select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }),
  }),
}) }));

import { OnboardingFlow } from "../onboarding/OnboardingFlow";
import SettingsPage from "@/app/settings/page";

const success = (table: string, payload: Record<string, unknown>) => Promise.resolve({
  data: table === "profiles" ? { id: payload.id } : { user_id: payload.user_id }, error: null,
});
beforeEach(() => {
  localStorage.clear();
  mocks.auth.user = { id: "A", user_metadata: {} };
  mocks.metadata.mockReset().mockResolvedValue({ error: null });
  mocks.write.mockReset().mockImplementation(success);
  mocks.refetch.mockReset();
});
afterEach(cleanup);

function enterName() {
  fireEvent.change(screen.getByPlaceholderText("First name"), { target: { value: "Alice" } });
  fireEvent.change(screen.getByPlaceholderText("Last name"), { target: { value: "Smith" } });
}
async function summary(selectSector = false) {
  fireEvent.click(screen.getByRole("button", { name: /Configure my profile/ }));
  if (selectSector) fireEvent.click(screen.getByRole("button", { name: "Energy" }));
  for (let i = 0; i < 4; i++) fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByRole("button", { name: /Open Morning Brief/ })).toBeTruthy();
}

describe("onboarding only completes after acknowledged persistence", () => {
  it.each(["metadata", "profile", "transport", "empty"])("keeps name entries and permits retry after %s failure", async failure => {
    const done = vi.fn();
    render(<OnboardingFlow nameOnly onComplete={done} onRefetchProfile={mocks.refetch} />);
    enterName();
    if (failure === "metadata") mocks.metadata.mockResolvedValueOnce({ error: { message: "denied" } });
    else if (failure === "transport") mocks.write.mockRejectedValueOnce(new Error("offline"));
    else mocks.write.mockResolvedValueOnce({ data: null, error: failure === "empty" ? null : { message: "denied" } });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    await screen.findByRole("alert");
    expect(done).not.toHaveBeenCalled();
    expect(mocks.refetch).not.toHaveBeenCalled();
    expect((screen.getByPlaceholderText("First name") as HTMLInputElement).value).toBe("Alice");
    if (failure !== "metadata") expect(mocks.metadata).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
    expect(mocks.write.mock.calls.every(([table]) => table === "profiles")).toBe(true);
  });

  it.each(["preferences", "completion", "zero rows"])("does not dismiss or mark local success after %s fails", async failure => {
    const done = vi.fn();
    render(<OnboardingFlow onComplete={done} onRefetchProfile={mocks.refetch} />);
    await summary(true);
    mocks.write.mockImplementation((table, payload) => {
      if ((failure === "preferences" && table === "user_preferences") ||
          (failure !== "preferences" && table === "profiles")) {
        return Promise.resolve({ data: null, error: failure === "zero rows" ? null : { message: "denied" } });
      }
      return success(table, payload);
    });
    fireEvent.click(screen.getByRole("button", { name: /Open Morning Brief/ }));
    await screen.findByRole("alert");
    expect(done).not.toHaveBeenCalled();
    expect(localStorage.getItem("argus_onboarding_v1")).toBeNull();
    if (failure === "preferences") expect(mocks.write.mock.calls.map(([t]) => t)).toEqual(["user_preferences"]);
    mocks.write.mockImplementation(success);
    fireEvent.click(screen.getByRole("button", { name: /Open Morning Brief/ }));
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
    expect(mocks.write).toHaveBeenLastCalledWith("profiles", { id: "A", onboarding_completed: true });
  });

  it("preserves untouched preferences and writes explicit selections only", async () => {
    const done = vi.fn();
    render(<OnboardingFlow onComplete={done} />);
    await summary(true);
    fireEvent.click(screen.getByRole("button", { name: /Open Morning Brief/ }));
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    const payload = mocks.write.mock.calls.find(([t]) => t === "user_preferences")![1];
    expect(payload).toEqual({ user_id: "A", followed_sectors: ["Energy"], updated_at: expect.any(String) });
  });

  it("acknowledges the profile before a metadata update can hide the name prompt", async () => {
    let resolve!: (value: unknown) => void;
    mocks.write.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    const done = vi.fn();
    const view = render(<OnboardingFlow nameOnly onComplete={done} />);
    enterName();
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    expect(mocks.metadata).not.toHaveBeenCalled();
    // Model the parent removing its name prompt as soon as metadata changes.
    mocks.metadata.mockImplementationOnce(async () => {
      view.unmount();
      return { error: null };
    });
    await act(async () => { resolve({ data: { id: "A" }, error: null }); });
    expect(mocks.write).toHaveBeenCalledTimes(1);
    expect(mocks.write).toHaveBeenCalledWith("profiles", expect.objectContaining({ id: "A", first_name: "Alice" }));
    expect(mocks.metadata).toHaveBeenCalledTimes(1);
  });

  it("blocks duplicate saves and stops a pending save after the account changes", async () => {
    let resolve!: (value: unknown) => void;
    mocks.metadata.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    const done = vi.fn();
    const view = render(<OnboardingFlow nameOnly onComplete={done} />);
    enterName();
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    fireEvent.click(screen.getByRole("button", { name: "Saving…" }));
    await waitFor(() => expect(mocks.metadata).toHaveBeenCalledTimes(1));
    expect(mocks.write).toHaveBeenCalledTimes(1);
    mocks.auth.user = { id: "B", user_metadata: {} };
    view.rerender(<OnboardingFlow nameOnly onComplete={done} />);
    await act(async () => { resolve({ error: null }); });
    expect(mocks.write).toHaveBeenCalledTimes(1);
    expect(done).not.toHaveBeenCalled();
    expect((screen.getByPlaceholderText("First name") as HTMLInputElement).value).toBe("");
  });

  it("does not report completion when signed out", async () => {
    mocks.auth.user = null;
    const done = vi.fn();
    render(<OnboardingFlow nameOnly onComplete={done} />);
    enterName();
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    expect(screen.getByRole("alert").textContent).toContain("sign in");
    expect(done).not.toHaveBeenCalled();
    expect(mocks.metadata).not.toHaveBeenCalled();
  });
});

describe("Settings profile save", () => {
  it.each(["returned error", "transport", "zero rows"])("shows a retryable error for %s and preserves entered names", async failure => {
    render(<SettingsPage />);
    const input = screen.getByPlaceholderText("First name");
    fireEvent.change(input, { target: { value: "New name" } });
    const form = input.closest("form")!;
    if (failure === "transport") mocks.write.mockRejectedValueOnce(new Error("offline"));
    else mocks.write.mockResolvedValueOnce({ data: null, error: failure === "zero rows" ? null : { message: "denied" } });
    fireEvent.submit(form);
    await within(form).findByText(/couldn't save your profile/);
    expect(mocks.refetch).not.toHaveBeenCalled();
    expect((input as HTMLInputElement).value).toBe("New name");
    expect(within(form).getByRole("button", { name: "Save changes" }).hasAttribute("disabled")).toBe(false);
    fireEvent.submit(form);
    await within(form).findByText("Profile updated.");
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
  });
});
