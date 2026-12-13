(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.ComplianceCredits = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function esc(v) {
    return String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  const DATA_AND_MODEL_CREDITS = [
    {
      category: "Live Scores, Standings & Game Packages",
      name: "ESPN Public & Supplemental APIs",
      url: "https://www.espn.com/",
      details: "Site API v2 (scoreboards, teams, summaries), Standings API v2, Core API v2/v3 (odds, props, futures, calendars, leaders), Web API v3 (player gamelogs & season stats), CDN API (?xhr=1), and Now API news wire."
    },
    {
      category: "Team SRS & Market Modeling",
      name: "BetBetter Analytics",
      url: "https://betbetter.world/",
      details: "Simple Rating System (SRS) power ratings, game predictions, and player prop model benchmarks."
    },
    {
      category: "Player Prop Lines",
      name: "PrizePicks Public Board",
      url: "https://www.prizepicks.com/",
      details: "Optional user-imported or synced player projection lines evaluated against ESPN empirical player distributions."
    },
    {
      category: "Quantitative & Simulation Engine",
      name: "Institutional Sports Quant Engine",
      url: "",
      details: "Logit-blended Elo + Pythagorean + SRS ensemble, FISTA Convex QP + Spectral PSD correlation projection, Student-t / Gaussian Copula joint-prop simulation, GBDT (XGBoost/LightGBM-style) out-of-fold early stopping, 1,600-trial antithetic Monte Carlo golf field simulation, Shin & multi-way no-vig devigging, and temperature/Platt probability calibration."
    }
  ];

  const INTERNATIONAL_LEGAL_DISCLAIMER = {
    title: "International Legal Disclaimer & Informational Use Notice",
    updated: "2026-12-10",
    paragraphs: [
      "This dashboard and all embedded quantitative models, fair-value probabilities, Kelly stake sizing outputs, and projections are provided strictly for informational, educational, and statistical research purposes. Nothing on this platform constitutes financial, investment, legal, or wagering advice, nor a solicitation or recommendation to place any wager.",
      "Sports analytics, historical backtests, and Monte Carlo simulations carry inherent model risk and variance. Past calibration performance does not guarantee future outcomes. Live odds, lines, and injury statuses sourced from third-party public feeds may be delayed, incomplete, or subject to change without notice.",
      "Sports betting and fantasy gaming are regulated or prohibited in various jurisdictions worldwide. You are solely responsible for verifying and complying with all applicable local, state, provincial, and national laws and minimum age requirements (18+ or 21+ depending on jurisdiction) in your territory (including the United States, Canada, United Kingdom, European Union, Australia, Latin America, and Asia-Pacific) before participating in any regulated gaming activity."
    ]
  };

  const INTERNATIONAL_GAMBLING_HOTLINES = [
    {
      region: "United States",
      organization: "National Council on Problem Gambling (NCPG)",
      contact: "1-800-GAMBLER (1-800-426-2537) · Text 800GAM",
      url: "https://www.ncpgambling.org/"
    },
    {
      region: "Canada",
      organization: "Responsible Gambling Council & ConnexOntario",
      contact: "1-866-531-2600 (ON) · Provincial Helplines",
      url: "https://www.responsiblegambling.org/"
    },
    {
      region: "Canada (Ontario)",
      organization: "ConnexOntario",
      contact: "1-866-531-2600 (24/7 Free & Confidential)",
      url: "https://www.connexontario.ca/"
    },
    {
      region: "United Kingdom",
      organization: "GamCare (National Gambling Helpline)",
      contact: "0808 8020 133 (24/7 Freephone)",
      url: "https://www.gamcare.org.uk/"
    },
    {
      region: "United Kingdom",
      organization: "GambleAware",
      contact: "Free Support & Self-Help Resources",
      url: "https://www.begambleaware.org/"
    },
    {
      region: "Ireland",
      organization: "Problem Gambling Ireland",
      contact: "089 241 5401 · Free Confidential Support",
      url: "https://www.problemgambling.ie/"
    },
    {
      region: "Australia",
      organization: "Gambling Help Online",
      contact: "1800 858 858 (24/7 National Helpline)",
      url: "https://www.gamblinghelponline.org.au/"
    },
    {
      region: "New Zealand",
      organization: "Gambling Helpline NZ",
      contact: "0800 654 655 · Text 8006",
      url: "https://www.gamblinghelpline.co.nz/"
    },
    {
      region: "Global / Multi-Language",
      organization: "Gambling Therapy (Gordon Moody)",
      contact: "24/7 Online Multilingual Support",
      url: "https://www.gamblingtherapy.org/"
    },
    {
      region: "International",
      organization: "Gamblers Anonymous International",
      contact: "Worldwide Peer Support & Meetings",
      url: "https://www.gamblersanonymous.org/"
    },
    {
      region: "Spain",
      organization: "FEJAR",
      contact: "900 200 225 (Línea de Ayuda)",
      url: "https://fejar.org/"
    },
    {
      region: "Germany",
      organization: "Check dein Spiel (BZgA)",
      contact: "0800 1 37 27 00 (Kostenlos & Anonym)",
      url: "https://www.check-dein-spiel.de/"
    },
    {
      region: "France",
      organization: "Joueurs Info Service",
      contact: "09 74 75 13 13",
      url: "https://www.joueurs-info-service.fr/"
    },
    {
      region: "Brazil / LATAM",
      organization: "Jogadores Anônimos Brasil",
      contact: "Apoio e Grupos de Ajuda",
      url: "https://www.jogadoresanonimos.com.br/"
    }
  ];

  function renderComplianceSection(container) {
    if (!container) return;
    const creditsHtml = DATA_AND_MODEL_CREDITS.map(c => `
      <div class="rounded-xl border border-slate-800 bg-slate-900/60 p-3">
        <div class="text-[10px] font-bold uppercase tracking-wider text-sky-400">${esc(c.category)}</div>
        <div class="mt-0.5 text-xs font-semibold text-white">
          ${c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener noreferrer" class="underline decoration-sky-500/40 hover:text-sky-300">${esc(c.name)}</a>` : esc(c.name)}
        </div>
        <p class="mt-1 text-[11px] leading-relaxed text-slate-400">${esc(c.details)}</p>
      </div>
    `).join("");

    const disclaimerHtml = INTERNATIONAL_LEGAL_DISCLAIMER.paragraphs.map(p => `
      <p class="text-[11px] leading-relaxed text-slate-300">${esc(p)}</p>
    `).join("");

    const hotlinesHtml = INTERNATIONAL_GAMBLING_HOTLINES.map(h => `
      <a href="${esc(h.url)}" target="_blank" rel="noopener noreferrer" class="group flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-900/60 p-3 transition hover:border-emerald-500/40 hover:bg-slate-800/60">
        <div>
          <div class="flex items-center justify-between gap-2">
            <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">${esc(h.region)}</span>
            <span class="text-[10px] text-sky-400 group-hover:underline">Visit Site ↗</span>
          </div>
          <div class="mt-1.5 text-xs font-semibold text-white group-hover:text-emerald-300">${esc(h.organization)}</div>
        </div>
        <div class="mt-1.5 text-[11px] text-slate-400 tabular-nums">${esc(h.contact)}</div>
      </a>
    `).join("");

    container.innerHTML = `
      <div class="space-y-5">
        <div class="rounded-2xl border border-[#2F3139] bg-[#1E1F25] p-4">
          <div class="border-b border-[#2F3139] pb-2.5">
            <h2 class="text-sm font-semibold text-white">Data Sources &amp; Quantitative Model Credits</h2>
            <p class="text-xs text-slate-400">Attribution for third-party sports feeds, rating systems, and mathematical modeling engines.</p>
          </div>
          <div class="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">${creditsHtml}</div>
        </div>

        <div class="rounded-2xl border border-amber-500/30 bg-amber-950/15 p-4">
          <div class="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/20 pb-2.5">
            <h2 class="text-sm font-semibold text-amber-200">${esc(INTERNATIONAL_LEGAL_DISCLAIMER.title)}</h2>
            <span class="text-[10px] text-amber-300/80">18+ / 21+ Where Permitted</span>
          </div>
          <div class="mt-3 space-y-2">${disclaimerHtml}</div>
        </div>

        <div class="rounded-2xl border border-emerald-500/25 bg-[#1E1F25] p-4">
          <div class="border-b border-[#2F3139] pb-2.5">
            <h2 class="text-sm font-semibold text-white">International Responsible Gaming &amp; Gambling Assistance Hotlines</h2>
            <p class="text-xs text-slate-400">Free, confidential support organizations worldwide. Click any card to open the official assistance portal.</p>
          </div>
          <div class="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">${hotlinesHtml}</div>
        </div>
      </div>
    `;
  }

  function renderFooterBanner(container) {
    if (!container) return;
    container.innerHTML = `
      <div class="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-3 px-4 py-3 text-[11px] text-slate-400">
        <div class="flex flex-wrap items-center gap-2">
          <span class="font-semibold text-slate-300">Data &amp; Model Credits:</span>
          <a href="https://www.espn.com/" target="_blank" rel="noopener noreferrer" class="underline decoration-slate-700 hover:text-sky-300">ESPN APIs</a>
          <span>·</span>
          <a href="https://betbetter.world/" target="_blank" rel="noopener noreferrer" class="underline decoration-slate-700 hover:text-sky-300">BetBetter SRS</a>
          <span>·</span>
          <span>Quant Engine (Elo / FISTA QP / Copula / MC)</span>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <span class="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">18+/21+ Informational Only</span>
          <span>Need help?</span>
          <a href="https://www.ncpgambling.org/" target="_blank" rel="noopener noreferrer" class="text-emerald-400 underline hover:text-emerald-300">US: 1-800-GAMBLER</a>
          <span>·</span>
          <a href="https://www.gamcare.org.uk/" target="_blank" rel="noopener noreferrer" class="text-emerald-400 underline hover:text-emerald-300">UK: GamCare</a>
          <span>·</span>
          <a href="https://www.gamblingtherapy.org/" target="_blank" rel="noopener noreferrer" class="text-emerald-400 underline hover:text-emerald-300">Global: Gambling Therapy</a>
          <span>·</span>
          <button type="button" id="btnOpenComplianceSources" class="rounded bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-sky-300 hover:bg-slate-700">Full Legal &amp; Hotlines</button>
        </div>
      </div>
    `;
  }

  return Object.freeze({
    DATA_AND_MODEL_CREDITS,
    INTERNATIONAL_LEGAL_DISCLAIMER,
    INTERNATIONAL_GAMBLING_HOTLINES,
    renderComplianceSection,
    renderFooterBanner
  });
});
