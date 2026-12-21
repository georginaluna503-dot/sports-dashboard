(function (root) {
  "use strict";

  function downloadTextFile(filename, textContent, mimeType = "text/plain;charset=utf-8") {
    if (typeof document === "undefined" || typeof Blob === "undefined" || typeof URL === "undefined") return false;
    const blob = new Blob([String(textContent ?? "")], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  }

  function downloadJsonFile(filename, payload) {
    return downloadTextFile(filename, JSON.stringify(payload, null, 2), "application/json");
  }

  function escapeCsvCell(val) {
    let s = String(val ?? "");
    // Block spreadsheet formula injection without turning numeric cells
    // such as -110 into text.
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  }

  function formatLedgerCsv(entries = []) {
    const headers = [
      "id", "createdAt", "type", "sport", "league", "gameId", "matchup", "player", "marketKey", "selection",
      "side", "line", "actualValue", "odds", "fairOdds", "modelProb", "evPct", "stakeUnits",
      "sportsbook", "status", "pnlUnits", "closingOdds", "fairClosingProb", "clvPct",
      "market", "eventId", "espnEventId", "lineDisplay", "sourceQuoteAt", "predictionAt", "kickoffAt",
      "outcomeAvailableAt", "engineVersion", "quote", "inputs"
    ];
    const jsonFields = new Set(["quote", "inputs"]);
    const lines = [headers.join(",")];
    for (const e of entries) {
      if (!e || typeof e !== "object") continue;
      lines.push(headers.map(h => {
        let val = h === "market" ? (e.market ?? e.marketKey ?? "") : (e[h] ?? "");
        if (jsonFields.has(h) && val && typeof val === "object") val = JSON.stringify(val);
        return escapeCsvCell(val);
      }).join(","));
    }
    return lines.join("\n");
  }

  function parseCsvRow(line) {
    const cells = [];
    let cur = "", inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQuotes) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') inQuotes = false;
        else cur += ch;
      } else {
        if (ch === '"') inQuotes = true;
        else if (ch === ",") { cells.push(cur); cur = ""; }
        else cur += ch;
      }
    }
    cells.push(cur);
    return cells;
  }

  function parseLedgerCsv(csvText) {
    const lines = String(csvText || "").split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length < 2) return [];
    const headers = parseCsvRow(lines[0]).map(h => h.trim());
    const numFields = new Set([
      "line", "actualValue", "odds", "fairOdds", "modelProb", "evPct", "stakeUnits", "pnlUnits",
      "closingOdds", "fairClosingProb", "clvPct", "sourceQuoteAt", "predictionAt", "kickoffAt", "outcomeAvailableAt"
    ]);
    const jsonFields = new Set(["quote", "inputs"]);
    const out = [];
    for (let i = 1; i < lines.length; i++) {
      const vals = parseCsvRow(lines[i]);
      const obj = {};
      for (let c = 0; c < headers.length; c++) {
        const k = headers[c];
        if (!k) continue;
        let raw = vals[c] ?? "";
        // Undo the formula-injection prefix added by escapeCsvCell.
        if (raw.startsWith("'") && /^'[=+\-@\t\r]/.test(raw) && !/^'-?\d+(\.\d+)?$/.test(raw)) raw = raw.slice(1);
        if (numFields.has(k)) {
          const n = raw === "" ? null : Number(raw);
          obj[k] = Number.isFinite(n) ? n : null;
        } else if (jsonFields.has(k)) {
          if (raw === "") obj[k] = null;
          else {
            try { obj[k] = JSON.parse(raw); } catch (_) { obj[k] = null; }
          }
        } else {
          obj[k] = raw;
        }
      }
      // Older CSV files used marketKey only. Accept it as the market alias.
      if (!obj.market && obj.marketKey) obj.market = obj.marketKey;
      if (!obj.marketKey && obj.market) obj.marketKey = obj.market;
      if (obj.selection || obj.matchup) {
        obj.id = obj.id || `ledger-csv-${Date.now()}-${i}`;
        obj.status = obj.status || "OPEN";
        obj.stakeUnits = Number.isFinite(obj.stakeUnits) && obj.stakeUnits > 0 ? obj.stakeUnits : 1.0;
        out.push(obj);
      }
    }
    return out;
  }

  const api = {
    downloadTextFile,
    downloadJsonFile,
    sanitizeCsvValue: escapeCsvCell,
    formatLedgerCsv,
    exportLedgerToCsv: formatLedgerCsv,
    parseLedgerCsv
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.ImportExportUtils = api;
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : null));
