import type { FeedResponse, MarketEvent } from "./types";

// Headline mentions only. These keys never enter the security registry, graph or scores.
export const organizations = [
  "Anthropic", "Applied Compute", "OpenAI", "Palo Alto Networks",
] as const;
export function namedOrganizations(e: MarketEvent): string[] {
  return organizations.filter(name => new RegExp("\\b" + name + "\\b", "i").test(e.title)
    && !e.companies_direct?.some(c => c.toLowerCase() === name.toLowerCase() ||
      (name === "Palo Alto Networks" && c === "PANW")));
}

export function sourceArticle(feed: FeedResponse, event: MarketEvent) {
  for (const ev of event.evidence ?? []) {
    const match = feed.items?.find(item => item.id && item.url && item.url === ev.url &&
      item.title === ev.title && item.source === ev.source);
    if (match) return match;
  }
  return undefined;
}

// Each question identifies a document or observable change. None assumes a
// development has occurred, or that the report already answers the question.
export function nextCheck(e: MarketEvent): string | null {
  const title = e.title;
  // A request to stop chip sales is a policy question, even if the headline
  // omits the word "license". Sales alone says nothing about guidance.
  const chipRestrictions = /\b(chips?|semiconductors?|accelerators?)\b/i.test(title)
    && /\b(halt|ban|restrict|block|suspend|stop|end|curb)\b/i.test(title)
    && /\b(sales|exports?|licen[cs]es?|shipments?)\b/i.test(title)
    && /\b(senators?|lawmakers?|government|regulators?|congress|administration|officials?)\b/i.test(title);
  if (chipRestrictions || /\bexport (?:licen[cs]es?|licensing|controls?|restrictions?|curbs?|bans?)\b/i.test(title))
    return "Has the licensing authority acted? Check its decision for the products, markets and effective dates covered.";
  if (/\b(treasury announces|treasury auction)\b/i.test(title))
    return "How strong was demand? Check the auction results for the yield and bid-to-cover ratio.";
  if (/\b(financing|loan agreement|debt (?:sale|issue|deal|offering)|bond (?:sale|issue|deal|offering)|refinanc\w+)\b/i.test(title))
    return "What funding is committed? Check the terms for borrowing costs, maturities and conditions.";
  if (/\b(ipo|trading debut|public debut|wall street debut|opens trading)\b/i.test(title)
      && !/\b(ipo pipeline|employees?|donations?|philanthrop\w*|markets wrap)\b/i.test(title))
    return "How much capital will the issuer receive? Compare the final offering terms with the prospectus.";
  if (e.event_type === "ma" || /\b(take-private|takeover|merger|acqui(?:re[sd]?|sition)|buyout)\b/i.test(title))
    return "Which deal terms are binding? Check the parties’ filings for consideration, approvals and closing conditions.";
  if (/\b(earnings|quarterly results|guidance|profit warnings?|quarterly (?:profits?|revenues?|sales))\b/i.test(title))
    return "What changed in the company’s outlook? Compare the results and guidance with the previous release.";
  if (/\b(data cent(?:er|re)s?|power demand|grid|electricity)\b/i.test(title)
      && /\b(build\w*|projects?|capacity|megawatts?|contracts?|power supply|expansion)\b/i.test(title))
    return "How much capacity is contracted? Check project disclosures for power commitments and delivery dates.";
  if (/\b(inflation|job openings|jobs report|payrolls|cpi|gdp|interest rates?)\b/i.test(title))
    return "Does the official release change the trend? Compare the latest figure with the revised prior period.";
  if (/\b(oil|crude|opec|gas prices)\b/i.test(title))
    return "Do inventory and shipment figures show a change in physical supply?";
  if (/\b(sanctions?|tariffs?|legislation|bipartisan bill|proposed rules?)\b/i.test(title))
    return "Which measures have taken effect? Check the official text for scope, timing and exemptions.";
  if (/\b(fomc|fed|federal open market committee|central bank)\b/i.test(title))
    return "Which policy steps were approved? Compare the central bank’s statement with its previous decision.";
  if (/\b(in talks|nears|plans|seeks)\b.*\b(raise|sell|buy|deal|sale|fund)\b/i.test(title))
    return "Have the parties signed an agreement? Check their announcements for the final terms and timetable.";
  if (/\b(layoffs?|job cuts?|cut\b.*\bjobs)\b/i.test(title))
    return "Which roles and locations are affected? Check the company’s timetable and any disclosed restructuring costs.";
  if (/\b(alleged|accused|short-seller|legal challenge)\b/i.test(title))
    return "Has the company responded? Compare the original allegations with any formal findings.";
  if (/\b(chips?|semiconductors?|ai buildout|accelerators?)\b/i.test(title)
      && /\b(orders?|delivery|supply|capacity|shipments?|backlog)\b/i.test(title))
    return "Which orders or delivery dates have been disclosed? Look for commitments in customer and supplier updates.";
  if (e.evidence?.some(doc => doc.kind === "sec_filing"))
    return "What changed from the previous filing? Check the dated disclosure and its exhibits.";
  return null;
}
