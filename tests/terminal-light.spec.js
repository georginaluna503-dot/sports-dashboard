const { test, expect } = require("@playwright/test");

function contrast(rgbA, rgbB) {
  const m = (rgb) => String(rgb).match(/[\d.]+/g).slice(0, 3).map(Number);
  const lum = (rgb) => {
    const c = m(rgb).map(v => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const l1 = lum(rgbA), l2 = lum(rgbB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test.describe("Data Retrieval Terminal light mode", () => {
  test("keeps controls, logs, selected text, scrollbars and progress readable", async ({ page }) => {
    const errors = [];
    page.on("pageerror", err => errors.push(err.message));
    await page.route("**/*", route => {
      const u = new URL(route.request().url());
      if (u.hostname === "127.0.0.1" || u.hostname === "localhost") return route.continue();
      return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    });
    await page.goto("/");

    // Simple view hides the terminal; switch to Pro, then turn on Light Mode.
    await page.click("#btnHeaderMenu");
    await page.click("#btnToggleViewMode");
    await page.click("#btnHeaderMenu");
    await page.click("#btnToggleTheme");
    await expect(page.locator("body")).toHaveClass(/light-theme/);
    await expect(page.locator("#dataTerminalPanel")).toBeVisible();

    // Run a refresh so real log rows render in the terminal.
    await page.click("#btnRefreshData");
    await page.waitForFunction(() => document.querySelectorAll("#terminalOutput > div").length > 0, null, { timeout: 15000 });

    const probe = await page.evaluate(() => {
      const out = document.getElementById("terminalOutput");
      const panel = document.getElementById("dataTerminalPanel");
      const header = panel.querySelector(":scope > div:first-child");
      const footer = document.getElementById("terminalCacheFooter");
      const dot = document.getElementById("terminalLiveDot");
      const wrap = document.getElementById("terminalProgressWrap");
      const label = document.getElementById("terminalProgressLabel");
      const pct = document.getElementById("terminalProgressPct");
      const track = document.querySelector("#terminalProgressWrap .terminal-progress-track");
      const bar = document.getElementById("terminalProgressBar");
      const badge = document.getElementById("cacheSizeBadge");
      const tags = [
        ["REQ", "bg-sky-500/20 text-sky-300"],
        ["RES", "bg-indigo-500/20 text-indigo-300"],
        ["PARSE", "bg-emerald-500/20 text-emerald-300"],
        ["CACHE", "bg-amber-500/20 text-amber-300"],
        ["ENGINE", "bg-purple-500/20 text-purple-300"],
        ["WARN", "bg-rose-500/20 text-rose-300"],
        ["OTHER", "bg-slate-800 text-slate-300"]
      ];
      const host = document.createElement("div");
      host.style.cssText = "position:absolute;left:-9999px;top:0";
      out.appendChild(host);
      const tagStyles = tags.map(([name, cls]) => {
        const s = document.createElement("span");
        s.className = "rounded px-1 py-0.5 text-[10px] font-bold " + cls;
        s.textContent = name;
        host.appendChild(s);
        const cs = getComputedStyle(s);
        return { name, color: cs.color, bg: cs.backgroundColor };
      });
      host.remove();
      const entryStyles = Array.from(out.querySelectorAll(":scope > div")).slice(0, 6).map(div => {
        const spans = Array.from(div.querySelectorAll("span"));
        return spans.map(s => ({ text: s.textContent.slice(0, 20), color: getComputedStyle(s).color, bg: getComputedStyle(s).backgroundColor }));
      });
      const sel = getComputedStyle(out, "::selection");
      const rules = Array.from(document.styleSheets).flatMap(ss => {
        try { return Array.from(ss.cssRules).map(r => r.cssText); } catch (_) { return []; }
      });
      return {
        panel: { bg: getComputedStyle(panel).backgroundColor, color: getComputedStyle(panel).color },
        header: { bg: getComputedStyle(header).backgroundColor, color: getComputedStyle(header).color },
        footer: { bg: getComputedStyle(footer).backgroundColor, color: getComputedStyle(footer).color },
        output: { bg: getComputedStyle(out).backgroundColor, color: getComputedStyle(out).color },
        badge: { bg: getComputedStyle(badge).backgroundColor, color: getComputedStyle(badge).color },
        progress: {
          wrapBg: getComputedStyle(wrap).backgroundColor,
          label: getComputedStyle(label).color,
          pct: getComputedStyle(pct).color
        },
        dot: getComputedStyle(dot).backgroundColor,
        track: getComputedStyle(track).backgroundColor,
        trackShadow: getComputedStyle(track).boxShadow,
        barImage: getComputedStyle(bar).backgroundImage,
        selection: { color: sel.color, bg: sel.backgroundColor },
        bodyScrollbarColor: getComputedStyle(document.body).scrollbarColor,
        bodyScrollbarWidth: getComputedStyle(document.body).scrollbarWidth,
        hasLightScrollbarTrack: rules.some(r => /body\.light-theme.*scrollbar-track/.test(r) && /241, 245, 249/.test(r)),
        hasLightSelection: rules.some(r => /body\.light-theme.*selection/.test(r) && /37, 99, 235/.test(r)),
        tagStyles,
        entryStyles
      };
    });

    expect(probe.panel).toEqual({ bg: "rgb(255, 255, 255)", color: "rgb(0, 0, 0)" });
    expect(probe.output).toEqual({ bg: "rgb(255, 255, 255)", color: "rgb(0, 0, 0)" });
    expect(probe.header.bg).toBe("rgb(243, 244, 246)");
    expect(contrast(probe.header.color, probe.header.bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(probe.footer.color, probe.footer.bg)).toBeGreaterThanOrEqual(4.5);

    // All tag chips stay readable; CACHE is amber, not the same red as WARN.
    for (const tag of probe.tagStyles) {
      expect(contrast(tag.color, tag.bg), `${tag.name} contrast`).toBeGreaterThanOrEqual(4.5);
    }
    const cacheTag = probe.tagStyles.find(t => t.name === "CACHE");
    const warnTag = probe.tagStyles.find(t => t.name === "WARN");
    expect(cacheTag.color).not.toBe(warnTag.color);
    expect(cacheTag.color).toBe("rgb(180, 83, 9)");
    expect(warnTag.color).toBe("rgb(185, 28, 28)");

    // Real log rows keep readable timestamp, tag, and message colors.
    expect(probe.entryStyles.length).toBeGreaterThan(0);
    for (const spans of probe.entryStyles) {
      for (const s of spans) {
        if (s.bg && s.bg.startsWith("rgb(")) {
          expect(contrast(s.color, s.bg), `log span ${s.text}`).toBeGreaterThanOrEqual(4.5);
        } else {
          expect(contrast(s.color, probe.output.bg), `log span ${s.text}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    // Cache badge is readable and distinct from the terminal header.
    expect(contrast(probe.badge.color, probe.badge.bg)).toBeGreaterThanOrEqual(4.5);
    expect(probe.badge.bg).not.toBe(probe.header.bg);
    expect(probe.badge.color).toBe("rgb(17, 24, 39)");

    // Live dot and progress indicator are visible on light surfaces.
    expect(probe.dot).toBe("rgb(21, 128, 61)");
    expect(contrast(probe.dot, probe.header.bg)).toBeGreaterThanOrEqual(3);
    expect(contrast(probe.progress.label, probe.progress.wrapBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(probe.progress.pct, probe.progress.wrapBg)).toBeGreaterThanOrEqual(4.5);
    expect(probe.track).toBe("rgb(203, 213, 225)");
    expect(probe.trackShadow).not.toBe("none");
    expect(probe.barImage).toContain("rgb(3, 105, 161)");
    expect(probe.barImage).toContain("rgb(67, 56, 202)");
    expect(probe.barImage).toContain("rgb(21, 128, 61)");
    expect(contrast("rgb(3, 105, 161)", probe.track)).toBeGreaterThanOrEqual(3);

    // Hovering Clear or Hide must not put dark text on a dark background.
    for (const id of ["btnClearTerminal", "btnCloseTerminal"]) {
      const btn = page.locator("#" + id);
      await btn.hover();
      const hovered = await btn.evaluate(el => {
        const cs = getComputedStyle(el);
        return { color: cs.color, bg: cs.backgroundColor };
      });
      expect(hovered.bg).toBe("rgb(229, 231, 235)");
      expect(hovered.color).toBe("rgb(17, 24, 39)");
      expect(contrast(hovered.color, hovered.bg)).toBeGreaterThanOrEqual(4.5);
    }

    // Scrollbar and selected log text have accessible light-theme colors.
    expect(probe.hasLightScrollbarTrack).toBe(true);
    expect(probe.hasLightSelection).toBe(true);
    expect(probe.bodyScrollbarWidth).toBe("thin");
    const sb = (probe.bodyScrollbarColor.match(/[\d.]+/g) || []).map(Number);
    expect(sb.length).toBeGreaterThanOrEqual(6);
    expect(contrast(`rgb(${sb.slice(0, 3).join(", ")})`, `rgb(${sb.slice(3, 6).join(", ")})`)).toBeGreaterThanOrEqual(3);
    if (probe.selection.color && probe.selection.color.startsWith("rgb(")) {
      expect(contrast(probe.selection.color, "rgb(219, 234, 254)")).toBeGreaterThanOrEqual(4.5);
    }

    // Keyboard focus remains visible on terminal controls and log area.
    await page.locator("#btnClearTerminal").focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    const focused = await page.evaluate(() => {
      const el = document.activeElement;
      const cs = getComputedStyle(el);
      return { id: el.id, color: cs.outlineColor, style: cs.outlineStyle, width: cs.outlineWidth };
    });
    expect(focused.id).toBe("terminalOutput");
    expect(focused.style).toBe("solid");
    expect(focused.width).not.toBe("0px");
    expect(focused.color).toBe("rgb(29, 78, 216)");

    // Switching back to dark mode keeps the original dark terminal surface.
    await page.click("#btnHeaderMenu");
    await page.click("#btnToggleTheme");
    await expect(page.locator("body")).not.toHaveClass(/light-theme/);
    const dark = await page.evaluate(() => {
      const panel = document.getElementById("dataTerminalPanel");
      const out = document.getElementById("terminalOutput");
      return { panelBg: getComputedStyle(panel).backgroundColor, outColor: getComputedStyle(out).color };
    });
    expect(dark.panelBg).not.toBe("rgb(255, 255, 255)");
    expect(dark.outColor).not.toBe("rgb(0, 0, 0)");
    expect(errors).toEqual([]);
  });
});
