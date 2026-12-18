/** Fictional sample device and its change plan (PCCP). Sample data only; not for regulatory use. */
export interface PccpBound { id: string; text: string; violation: string; assurance: string }
export interface PccpModification { id: string; title: string; match: string[][]; bounds: PccpBound[] }
export interface Device { id: string; name: string; kNumber: string; indications: string; pccpVersion: string; fictional: true; modifications: PccpModification[] }

export const glucoguide: Device = {
  id: "glucoguide",
  name: "GlucoGuide Dose Advisor",
  kNumber: "KFICT-0001",
  indications: "software that recommends basal and bolus insulin dose adjustments for adults with type 1 diabetes for clinician-set limits",
  pccpVersion: "1",
  fictional: true,
  modifications: [
    {
      id: "M1", title: "Retrain the dosing model on additional data from the authorized data sources", match: [["retrain\\w*"], ["model"]],
      bounds: [
        { id: "B1", text: "Training data come only from authorized sites S1-S5", violation: "\\b(new|additional|other|more)\\s+(\\d+\\s+)?(hospitals?|sites?|clinics?|centers?|data sources?)\\b|\\b\\d+\\s+new\\s+\\w+", assurance: "sites?\\s+S[1-5]\\b|S1\\s*[-\\u2013]\\s*S5|existing\\s+(authorized\\s+)?(sites?|data sources?)" },
        { id: "B2", text: "No change to input features, intended use or indications", violation: "\\bnew\\s+(input|feature|indication|population)s?\\b", assurance: "no change to (the )?(input features|intended use|indications)|same input features" },
        { id: "B3", text: "Model family unchanged (gradient-boosted trees)", violation: "neural network|deep learning|transformer|new architecture", assurance: "gradient[- ]boosted" },
      ],
    },
    {
      id: "M2", title: "Localization of on-screen text", match: [["locali[sz]\\w*|translat\\w*|language strings"]],
      bounds: [{ id: "B1", text: "No change to dose calculation, limits or alerts", violation: "dose calculation|limits|alert", assurance: "no change to dose" }],
    },
  ],
};

export const protocolObligations = ["Hold-out of at least 2,000 patient-days", "Time-in-range non-inferiority margin of -1.0 percentage points", "Hypoglycemia (<54 mg/dL) increase of at most 0.2 percentage points", "Subgroup analysis"];
