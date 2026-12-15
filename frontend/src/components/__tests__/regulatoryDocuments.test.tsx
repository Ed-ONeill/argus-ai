// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { RegulatoryDocuments } from "@/components/feed/RegulatoryDocuments";

const { get, auth } = vi.hoisted(() => ({ get: vi.fn(), auth: vi.fn() }));
vi.mock("@/context/AuthContext", () => ({ useAuth: auth }));
vi.mock("@/lib/api", () => ({ apiGet: get }));

function show(signedIn = true) {
  auth.mockReturnValue({authReady:true, accessToken: signedIn ? "fixture" : null});
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><RegulatoryDocuments /></QueryClientProvider>);
}
afterEach(() => {cleanup(); vi.resetAllMocks();});

const first = {title:"Proposed order", at:"2026-12-09T12:00:00Z", url:"https://www.ftc.gov/news-events/news/press-releases/order"};
const sample = [
  {key:"ftc_releases", date_field:"published", status:"ok", documents:[first, {...first, title:"Earlier release", url:first.url+"-two"}]},
  {key:"cma_news", date_field:"updated", status:"ok", documents:[{title:"Merger decision", at:"2026-12-14T07:00:38Z", url:"https://www.gov.uk/government/news/merger"}]},
  {key:"cma_cases", date_field:"updated", status:"ok", documents:[{title:"Merger inquiry", at:"2026-12-15T10:30:08Z", url:"https://www.gov.uk/cma-cases/merger"}]},
];

it("keeps the case record distinct from the decision and exposes original links", async () => {
  get.mockResolvedValue(sample);
  show();
  const link = await screen.findByRole("link", {name:"Proposed order"});
  expect(get).toHaveBeenCalledWith("/feed/regulators/");
  expect(link.getAttribute("href")).toBe(first.url);
  expect(link.getAttribute("rel")).toContain("noopener");
  expect(screen.getByText("Published Dec 9, 2026")).toBeTruthy();
  expect(screen.getByText("Updated Dec 14, 2026")).toBeTruthy();
  expect(screen.getByText("Updated Dec 15, 2026")).toBeTruthy();
  expect(screen.getAllByRole("link")).toHaveLength(3);
  fireEvent.click(screen.getByRole("button",{name:"More documents"}));
  expect(screen.getByText("Earlier release")).toBeTruthy();
  fireEvent.click(screen.getByRole("button",{name:"Show fewer"}));
  expect(screen.queryByText("Earlier release")).toBeNull();
});

it("marks a stale channel, keeps the other source and suppresses unsafe links", async () => {
  get.mockResolvedValue([{...sample[0], documents:[{...first,url:"https://www.ftc.gov.example.com/news-events/news/press-releases/x"}]},
    {...sample[1], status:"stale"},sample[2]]);
  show();
  expect(await screen.findByText(/Refresh failed/)).toBeTruthy();
  expect(screen.getByText("Documents unavailable")).toBeTruthy();
  expect(screen.getAllByRole("link")).toHaveLength(2);
});

it("handles a separate regulator endpoint outage", async () => {
  get.mockRejectedValue(new Error("Unavailable"));
  show();
  expect(await screen.findByText(/temporarily unavailable/)).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
});

it("makes no request without a session", () => {
  show(false);
  expect(get).not.toHaveBeenCalled();
  expect(screen.queryByRole("region")).toBeNull();
});
