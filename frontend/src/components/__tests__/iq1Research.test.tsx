// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ResearchTools, StoryTools } from "@/components/saved/ResearchTools";
import { WatchBrief } from "@/components/saved/WatchBrief";
import type { FeedResponse } from "@/lib/types";

const db = vi.hoisted(() => ({ user: "test-owner", offline: false, rows: new Map<string, Record<string, unknown>>() }));
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: db.user } }) }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    from: (table: string) => ({
      select: () => ({ eq: (_field: string, id: string) => {
        const data = Array.from(db.rows.entries()).filter(([k]) => k.startsWith(table + "/" + id + "/")).map(([,v]) => v);
        return { data, error: null, order: async () => ({ data, error: null }) };
      } }),
      upsert: async (r: Record<string, unknown>) => {
        if (db.offline) return { error: new Error("offline") };
        db.rows.set([table, r.user_id, r.item_id ?? r.key].join("/"), r);
        return { error: null };
      },
      delete: () => ({ eq: (_: string, user: string) => ({ eq: async (_field: string, id: string) => {
        db.rows.delete([table, user, id].join("/"));
        return { error: null };
      } }) }),
    }),
  }),
}));
const doc = { source: "Wire", title: "Nvidia reports earnings", url: "https://example.org/nvda" };
const feed = { generated_at: "2026-12-14T17:00:00Z", items: [{ ...doc, id: "report" }],
  events: [{ id: "event", title: doc.title, companies_direct: ["NVDA"], evidence: [doc] }] } as unknown as FeedResponse;
function session(data = feed) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><ResearchTools>
    <StoryTools feed={data} id="event" />
    <WatchBrief feed={data} items={[]} />
  </ResearchTools></QueryClientProvider>);
}
beforeEach(() => { localStorage.clear(); db.user = "test-owner"; db.rows.clear(); db.offline = false; });
afterEach(cleanup);

it("saves an article, watches a company and resumes a question after a cold reload, scoped to the original owner", async () => {
  const first = session();
  fireEvent.click(await screen.findByText("Save report"));
  await screen.findByText("Remove bookmark");
  fireEvent.click(await screen.findByText("Watch NVDA"));
  fireEvent.click(await screen.findByText("Review current evidence"));
  fireEvent.change(screen.getByLabelText("Next question to investigate"), { target: { value: "Did guidance change?" } });
  fireEvent.click(screen.getByText("Save review"));
  await screen.findByText("Did guidance change?", { exact: false });
  expect(db.rows.size).toBe(3);
  first.unmount();
  const second = session();
  await screen.findByText(/Previously recorded/);
  expect(screen.getByText("Remove bookmark")).toBeTruthy();
  expect(screen.getByText(/Did guidance change/)).toBeTruthy();
  second.unmount();
  db.user = "other-owner";
  session();
  await screen.findByText("Watch NVDA");
  expect(screen.queryByText(/Did guidance change/)).toBeNull();
  expect(screen.getByText("Save report")).toBeTruthy();
  cleanup();
  db.user = "test-owner";
  session();
  fireEvent.click(await screen.findByText("Delete review"));
  fireEvent.click(screen.getByText("Keep review"));
  expect(db.rows.size).toBe(3);
  fireEvent.click(screen.getByText("Delete review"));
  fireEvent.click(screen.getByText("Delete review permanently"));
  await waitFor(() => expect(screen.queryByText(/Did guidance change/)).toBeNull());
  expect(db.rows.size).toBe(2);
  fireEvent.click(screen.getAllByText("Watching NVDA")[0]);
  await screen.findByText("Watch NVDA");
  expect(db.rows.size).toBe(1);
});

it("shows mutation failures and permits retry without displaying false success", async () => {
  db.offline = true;
  session();
  fireEvent.click(await screen.findByText("Save report"));
  await screen.findByText(/Couldn’t update this bookmark/);
  fireEvent.click(await screen.findByText("Watch NVDA"));
  await screen.findByText(/Couldn’t update your watchlist/);
  expect(db.rows.size).toBe(0);
  db.offline = false;
  fireEvent.click(screen.getByText("Save report"));
  await screen.findByText("Remove bookmark");
  fireEvent.click(screen.getByText("Remove bookmark"));
  await waitFor(() => expect(db.rows.size).toBe(0));
});

it("allows an organization to be watched without assigning a security or mistaking a stale feed for silence", async () => {
  session({ ...feed, is_stale: true });
  fireEvent.change(await screen.findByLabelText("Find a company to watch"), { target: { value: "Anthropic" } });
  fireEvent.click(screen.getByText("Watch Anthropic"));
  await screen.findByText("Comparison unavailable");
  expect(db.rows.has("research_state/test-owner/monitor:Anthropic")).toBe(true);
  expect((screen.getByText("Review current evidence") as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByText(/No matching headline/)).toBeNull();
});
