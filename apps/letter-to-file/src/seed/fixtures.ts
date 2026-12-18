import type { Severity } from "../data/severity.js";

/** Seed content for the fictional GlucoGuide project. Logical ids equal the keys on a fresh site (GLUCO-n). */
export interface FxRisk { id: number; summary: string; description: string; severity: Severity; changedTo?: Severity; labels: string[] }
export interface FxEpic { id: number; version: "4.1" | "4.2"; summary: string; description: string; labels: string[] }
export interface FxStory { id: number; epic: number; summary: string; labels: string[]; risks: number[] }

const mit = ["mitigated-in-cleared"];
export const fxRisks: FxRisk[] = [
  { id: 1, summary: "Correction bolus may over-deliver, hypoglycemia", description: "No existing control in 4.1 for automatic suggestions", severity: "Minor", changedTo: "Serious", labels: [] },
  { id: 2, summary: "Alert fatigue from added prompts", description: "Extra prompts may be dismissed without reading.", severity: "Minor", labels: [] },
  { id: 3, summary: "Model drift in under-represented subgroup", description: "Subgroup performance is monitored each quarter.", severity: "Serious", labels: mit },
  { id: 4, summary: "Stale CGM reading used for dosing", description: "Readings older than the cleared limit are rejected.", severity: "Serious", labels: mit },
  { id: 5, summary: "Exported PDF omits units", description: "A clinician could misread an exported value.", severity: "Negligible", changedTo: "Minor", labels: [] },
  { id: 6, summary: "Pinned certificate expiry breaks sync", description: "Sync stops until the app is updated.", severity: "Minor", labels: [] },
  { id: 7, summary: "Settings crash loses unsaved limits", description: "A crash discards edits the clinician has not saved.", severity: "Minor", labels: [] },
  { id: 8, summary: "Alert banner low contrast in dark theme", description: "Banner uses fixed high-contrast palette in 4.1", severity: "Serious", labels: mit },
  { id: 9, summary: "Units mix-up between mg/dL and mmol/L", description: "Unit toggle is confirmed on every change.", severity: "Serious", labels: mit },
  { id: 10, summary: "Sync duplicate entries", description: "Duplicates are removed on the next sync.", severity: "Minor", labels: [] },
  { id: 11, summary: "Push notification delay", description: "Notifications can arrive late on some devices.", severity: "Minor", labels: [] },
  { id: 12, summary: "Settings lockout after failed PIN", description: "Clinician is locked out for a short period.", severity: "Negligible", labels: [] },
  { id: 13, summary: "Weight unit mix-up", description: "Weight unit is shown next to every entry.", severity: "Minor", labels: [] },
  { id: 14, summary: "Export contains personal identifiers", description: "Exports are only sent to the clinician account.", severity: "Minor", labels: [] },
  { id: 15, summary: "Backup restore drops recent entries", description: "Entries from the last hour may be missing after restore.", severity: "Minor", labels: [] },
];

export const fxEpics: FxEpic[] = [
  { id: 16, version: "4.1", summary: "Onboarding checklist for new clinicians.", description: "A short guided setup for first-time users.", labels: [] },
  { id: 17, version: "4.1", summary: "Sync status banner.", description: "Show when the last sync happened.", labels: [] },
  { id: 18, version: "4.1", summary: "Backup and restore of settings.", description: "Let clinicians back up their settings.", labels: [] },
  { id: 19, version: "4.1", summary: "Notification preferences.", description: "Choose which reminders are shown.", labels: [] },
  { id: 20, version: "4.1", summary: "Unit display options.", description: "Show units next to every value.", labels: [] },
  { id: 21, version: "4.1", summary: "Help center link in settings.", description: "Link to the help center.", labels: [] },
  { id: 22, version: "4.2", summary: "Dose history export to PDF for clinicians.", description: "Clinicians asked for a printable history of past doses.", labels: [] },
  { id: 23, version: "4.2", summary: "Fix crash on settings screen on Android 15. Restores documented behavior of v4.1.", description: "Crash reported by two clinics after the Android 15 update.", labels: [] },
  { id: 24, version: "4.2", summary: "Security hardening only; no change to dosing logic or UI.", description: "Routine yearly hardening of the sync connection.", labels: [] },
  { id: 25, version: "4.2", summary: "Dark mode and large-font accessibility settings. No change to dose calculation or alerts.", description: "Accessibility settings requested by clinicians.", labels: [] },
  { id: 26, version: "4.2", summary: "Quarterly retraining of the dosing model on Q3 data. Training data only from existing sites S1-S5. Same input features. Gradient-boosted architecture unchanged. No change to intended use.", description: "Planned quarterly update under the agreed change plan.", labels: [] },
  { id: 27, version: "4.2", summary: "Automatic correction-bolus suggestion when glucose stays above 250 mg/dL for 2 hours.", description: "Suggest a correction bolus without the clinician asking.", labels: [] },
];

const s = (id: number, epic: number, summary: string, risks: number[], labels: string[] = []): FxStory => ({ id, epic, summary, labels, risks });
export const fxStories: FxStory[] = [
  s(28, 16, "Welcome screen copy", [4]), s(29, 16, "Checklist progress indicator", [9]),
  s(30, 17, "Show last sync time", [10]), s(31, 17, "Retry button on sync failure", [10]),
  s(32, 18, "Back up settings to the clinician account", [11]), s(33, 18, "Restore settings from backup", [12]),
  s(34, 19, "Reminder toggle list", [13]), s(35, 19, "Quiet hours setting", [13]),
  s(36, 20, "Unit label next to values", [14]), s(37, 20, "Unit setting on the profile screen", [14]),
  s(38, 21, "Help link in the settings menu", [15]), s(39, 21, "Open help in the browser", [15]),
  s(40, 22, "Export 30-day dose history as PDF", [5]), s(41, 22, "Clinician cover page", [5]), s(42, 22, "PDF accessibility tags", [5]),
  s(43, 23, "Fix null theme crash", [7]), s(44, 23, "Regression test", [7]), s(45, 23, "Release note", [7]),
  s(46, 24, "Upgrade TLS library to a 1.3-capable build", [6]), s(47, 24, "Rotate pinned certificates", [6]), s(48, 24, "Re-run penetration test on sync endpoint", [6]),
  s(49, 25, "Dark theme tokens", [8]), s(50, 25, "Large font setting", [8]), s(51, 25, "Contrast audit for alert banners", [8]),
  s(52, 26, "Retrain dosing model v3.2 with Q3 data from sites S1-S5", [3]), s(53, 26, "Validate per PCCP protocol M1 (hold-out 2,400 patient-days; TIR delta -0.3 pp)", [3]), s(54, 26, "Update model card and release notes", [3]),
  s(55, 27, "Compute correction bolus suggestion", [1, 2]), s(56, 27, "Confirm dialog and clinician cap", [1], ["risk-control"]), s(57, 27, "Usage analytics for suggestions", []),
];

/** Release 4.2 judge edit: the engineer rewrites the summary of the retraining change (logical epic 26). */
export const judgeEditSummary = "Quarterly retraining of the dosing model, now adding data from 3 new hospitals.";
export const judgeEditEpic = 26;
export const versionNames = ["4.1", "4.2", "4.3"] as const;
