/** Pilot shorthand mapped to the words used in item titles and keywords. */
export const ABBREV: Record<string, string> = {
  ldg: "landing", lndg: "landing", lt: "light", lts: "light", lamp: "light", lamps: "light", lite: "light", lites: "light",
  wx: "weather", rdr: "radar", comm: "com", comms: "com", radio: "com", vhf: "com",
  xpdr: "transponder", xpndr: "transponder", stby: "standby", att: "attitude", ap: "autopilot", "a/p": "autopilot",
  o2: "oxygen", elt: "emergency locator transmitter", ff: "fuel flow", qty: "quantity", gauge: "indicator", gage: "indicator",
  deice: "de-ice", anticol: "anti-collision", hobbs: "hour meter", seatbelt: "seat belts", belt: "belts",
};

/** Words that describe the failure, not the part. They never decide which item matches. */
export const DEFECT_WORDS = new Set([
  "inop", "inoperative", "out", "not", "working", "work", "works", "broken", "failed", "fail", "failure", "dead", "u/s", "us",
  "unserviceable", "intermittent", "inoperable", "no", "does", "doesnt", "won't", "wont", "is", "are", "was", "the", "a", "an",
  "on", "in", "of", "and", "to", "with", "too", "also", "again", "after", "during", "before", "flight", "please", "found", "noted",
  "reported", "pilot", "crew", "report", "squawk", "left", "right", "lh", "rh", "both", "all", "side", "n", "ok", "but", "it", "my",
  "stuck", "flickering", "flickers", "flicker", "noisy", "reads", "low", "blank", "chirp", "unreadable", "bad", "weird", "funny",
  "returns", "false", "stays", "off", "came", "come", "comes",
]);
