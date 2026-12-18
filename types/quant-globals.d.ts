interface NodeRequire {
  (id: string): any;
  main?: any;
}
declare var require: NodeRequire;
declare var module: { exports: any };
declare var exports: any;
declare var process: any;
declare var __dirname: string;
declare var __filename: string;
declare function importScripts(...urls: string[]): void;

declare var QuantEngine: any;
declare var EngineBettingMath: any;
declare var EngineMath: any;
declare var StatsUtils: any;
declare var BacktestHarness: any;
declare var BacktestReport: any;
declare var EngineSoccer: any;
declare var ArchiveAnalytics: any;
declare var PlayerProps: any;
declare var Calibration: any;
declare var PropCalibration: any;
declare var MlRatings: any;
declare var MLRatings: any;
declare var SimModels: any;
declare var EngineFeatures: any;
declare var EnginePropDistributions: any;
declare var EngineSimulation: any;
declare var EngineGolf: any;
declare var EngineProps: any;
declare var EngineEvaluation: any;
declare var MarketIntegrity: any;
declare var EspnHistoricalOdds: any;
declare var InstitutionalEngine: any;
declare var OddsArchive: any;
declare var DataFeeds: any;
declare var SbrOdds: any;
declare var SharpFeed: any;
declare var SportsDashboard: any;
declare var QuantWorkerCore: any;
declare var QuantWorkerClient: any;
declare var QuantWorker: any;
declare var AppUI: any;
declare var AppUiRender: any;
declare var AppUiRefresh: any;
declare var AppUiHydrate: any;
declare var AppUiIntel: any;
declare var AppUiEventsIo: any;
declare var AppUiLive: any;
declare var AppRenderersLab: any;
declare var RendererCore: any;
declare var ExactPropPmfEvaluator: any;
declare var HaltonQmcEngine: any;
declare var KellyOptimizer: any;
declare var InDashboardUpgradesBridge: any;
declare var LedgerController: any;
declare var LiveEdge: any;
declare var WatchlistAlerts: any;
declare var ModelGovernance: any;
declare var ForwardTest: any;
declare var ResearchAudit: any;
declare var PropCorrelations: any;
declare var Chart: any;

declare module "fs" {
  export function readFileSync(path: string, encoding?: string): any;
  export function existsSync(path: string): boolean;
  export function writeFileSync(path: string, data: any, encoding?: string): void;
  export function readdirSync(path: string): string[];
}

interface Window {
  [key: string]: any;
}

// Legacy dashboard code reads form and event fields after local null guards.
interface Event {
  key?: any;
  waitUntil?: any;
  respondWith?: any;
  request?: any;
  tag?: any;
}
interface EventTarget {
  value?: any;
  checked?: any;
  files?: any;
  id?: any;
  dataset?: any;
  closest?: any;
  classList?: any;
  result?: any;
}
interface Element {
  value?: any;
  checked?: any;
  files?: any;
  options?: any;
  dataset?: any;
  getContext?: any;
  focus?: any;
  click?: any;
}
interface HTMLElement {
  disabled?: any;
}
