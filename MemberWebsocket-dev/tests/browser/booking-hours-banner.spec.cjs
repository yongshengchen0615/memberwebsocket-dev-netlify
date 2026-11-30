const { test, expect } = require('playwright/test');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const original = read('booking/index.html');
const start = original.indexOf('<section class="booking-card" data-booking-standard');
const end = original.indexOf('<section class="calendar-shell"', start);
if (start < 0 || end < 0) throw new Error('Booking calendar markup not found');
const noticeAndBanner = original.slice(start, end) + '</section>';
const css = ['theme.css', 'booking/styles.css', 'booking/booking-mobile.css'].map(read).join('\n');

for (const theme of ['light', 'dark']) {
  for (const width of [320, 390, 1280]) {
    test('AC-001/002: booking hours remain readable but visually subtle below notice (' + theme + ', ' + width + 'px)', async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.setContent('<!doctype html><html lang="zh-Hant" data-theme="' + theme + '"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>' + css + '</style></head><body><main id="bookingView" class="app-shell">' + noticeAndBanner + '</main></body></html>');
      await page.locator('#workHoursBadge').evaluate(el => { el.textContent = '09:00–19:00 · 提前 2 天 · 可預約 10 天內'; });
      const notice = page.locator('#bookingNotice');
      const banner = page.locator('.booking-availability-banner');
      const badge = page.locator('#workHoursBadge');
      await expect(notice).toBeVisible();
      await expect(banner).toBeVisible();
      await expect(badge).toContainText('提前 2 天');
      await expect(badge).toContainText('可預約 10 天內');
      const noticeBox = await notice.boundingBox();
      const bannerBox = await banner.boundingBox();
      expect(bannerBox.y).toBeGreaterThanOrEqual(noticeBox.y + noticeBox.height - 1);
      expect(bannerBox.width).toBeGreaterThan(180);
      const metrics = await banner.evaluate(el => {
        const detail = el.querySelector('#workHoursBadge');
        const cs = getComputedStyle(detail);
        return {
          font: parseFloat(cs.fontSize),
          lineHeight: parseFloat(cs.lineHeight),
          textWidth: detail.scrollWidth,
          containerWidth: detail.clientWidth,
          background: getComputedStyle(el).backgroundColor,
          noticeBackground: getComputedStyle(document.querySelector('#bookingNotice')).backgroundColor,
          mutedBackground: (() => {
            const probe = document.createElement('span');
            probe.style.backgroundColor = 'var(--theme-surface-muted)';
            el.appendChild(probe);
            const color = getComputedStyle(probe).backgroundColor;
            probe.remove();
            return color;
          })(),
          borderLeftWidth: parseFloat(getComputedStyle(el).borderLeftWidth),
          titleFont: parseFloat(getComputedStyle(el.querySelector('.booking-availability-title')).fontSize),
        };
      });
      expect(metrics.font).toBeGreaterThanOrEqual(14);
      expect(metrics.font).toBeLessThan(15);
      expect(metrics.lineHeight).toBeGreaterThan(metrics.font);
      expect(metrics.textWidth).toBeLessThanOrEqual(metrics.containerWidth + 1);
      expect(metrics.background).toBe(metrics.mutedBackground);
      expect(metrics.background).not.toBe(metrics.noticeBackground);
      expect(metrics.borderLeftWidth).toBe(0);
      expect(metrics.titleFont).toBeLessThan(metrics.font);
      expect(bannerBox.x + bannerBox.width).toBeLessThanOrEqual(width + 1);
    });
  }
}
