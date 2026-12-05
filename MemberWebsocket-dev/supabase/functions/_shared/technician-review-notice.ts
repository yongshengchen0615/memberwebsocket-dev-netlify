import { buildLineFlexNotice, type LineFlexNoticeOptions } from "./line-flex.ts";
import { memberSystemFooter } from "./business-scope.ts";

// Keep Deno/TypeScript rendering at the Edge entry point. The portable platform
// handler also runs in the Node/Chromium integration environment.
export function renderTechnicianReviewNotice(
  text: string,
  options: LineFlexNoticeOptions,
  tenant: { siteTitle?: string; name?: string },
) {
  return buildLineFlexNotice(text, {
    ...options,
    footer: memberSystemFooter({ site_title: tenant.siteTitle, name: tenant.name }),
  });
}
