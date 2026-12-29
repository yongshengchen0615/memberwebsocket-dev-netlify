import { buildLineFlexNotice } from "../_shared/line-flex.ts";

export function buildDirectEventAwardFlex(ticketTitle: unknown, expiry: unknown, footer: string) {
  // Keep a merchant-supplied name inside one text line, not in a parser heading.
  const cleaned = String(ticketTitle ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim();
  const title = Array.from(cleaned).slice(0, 120).join("") || "活動票券";
  let expiryLine = "";
  if (typeof expiry === "string" && /(?:Z|[+-]\d{2}(?::?\d{2})?)$/i.test(expiry) && Number.isFinite(Date.parse(expiry))) {
    const date = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).format(new Date(expiry));
    expiryLine = "\n有效期限：" + date;
  }
  const message = buildLineFlexNotice(
    "票券名稱：" + title + "\n來源：管理員發放" + expiryLine + "\n請到活動票券查看。",
    { title:"收到活動票券", eyebrow:"活動票券", footer },
  );
  return { ...message, altText: "收到活動票券｜" + title + "｜管理員發放" };
}
