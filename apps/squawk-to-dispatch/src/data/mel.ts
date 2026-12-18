import type { Category, MelItem } from "../engine/types.js";

type Row = [id: string, ata4: string, title: string, inst: number, req: [number, number, number, number], cat: Category, keywords: string, extra?: Partial<MelItem>];

const proc = (title: string): string => `Comply with the approved list's conditions for ${title}; mark the item inoperative.`;

const rows: Row[] = [
  ["33-01", "3342", "Landing lights", 2, [0, 1, 0, 0], "C", "ldg lt, landing lamp, landing light, taxi and landing, ldg light", { oProc: "(O) Night: at least one landing light must be operative. Label the inoperative light switch INOP. Confirm the remaining light before each night departure." }],
  ["33-02", "3343", "Taxi light", 1, [0, 0, 0, 0], "C", "taxi lamp, taxi lt, ramp light, taxiing light"],
  ["33-03", "3340", "Navigation (position) lights", 3, [0, 2, 0, 0], "C", "nav light, nav lt, position light, wingtip light, tail light, nav lights flickering"],
  ["33-04", "3341", "Anti-collision (strobe) lights", 2, [1, 1, 1, 1], "B", "strobe, beacon, anti col, anticollision, flasher, tail strobe, wingtip strobe"],
  ["33-05", "3350", "Cargo compartment lights", 4, [0, 0, 0, 0], "D", "cargo light, cargo bay light, hold light, pod light, cargo door light"],
  ["22-01", "2210", "Autopilot", 1, [0, 0, 0, 0], "C", "a/p, autopilot disconnect, ap, autopilot chirp, auto pilot", { conflicts: ["34-01"], restriction: { when: "singlePilot", blocks: true, text: "Autopilot required for single-pilot IFR" } }],
  ["23-01", "2310", "VHF COM #2", 2, [1, 1, 1, 1], "C", "com 2, comm 2, radio 2, second radio, vhf 2, static on com, noisy radio, unreadable radio"],
  ["25-01", "2560", "Emergency locator transmitter", 1, [0, 0, 0, 0], "B", "elt, emergency beacon, locator beacon, elt light"],
  ["28-01", "2840", "Fuel quantity indicators", 2, [1, 1, 1, 1], "C", "fuel gauge, fuel qty, fuel quantity, fuel level, fuel indicator, fuel reads low", { restriction: { when: "night", blocks: false, text: "Verify fuel by visual check before each flight" } }],
  ["30-01", "3010", "Pitot heat", 1, [0, 0, 1, 1], "C", "pitot, pitot heater, pitot heat light, pitot tube heat, airspeed heat"],
  ["30-03", "3060", "Propeller de-ice", 1, [0, 0, 0, 1], "C", "prop deice, prop heat, propeller anti ice, prop boots"],
  ["31-01", "3110", "Flight hour meter", 1, [0, 0, 0, 0], "D", "hour meter, hobbs, hobbs meter, flight time meter, hour meter stuck"],
  ["34-01", "3420", "Standby attitude indicator", 1, [0, 0, 1, 0], "C", "standby horizon, backup attitude, stby att, standby gyro, artificial horizon", { conflicts: ["22-01"] }],
  ["34-05", "3440", "Weather radar", 1, [0, 0, 0, 0], "C", "wx radar, wx rdr, weather rdr, radar blank, radar no returns, storm scope", { restriction: { when: "ifr", blocks: false, text: "No dispatch into known thunderstorm areas" } }],
  ["52-01", "5210", "Cargo door warning light", 1, [0, 0, 0, 0], "A", "door light, door warning, door annunciator, cargo door caution, door ajar light", { aIntervalDays: 2 }],
  ["33-06", "3310", "Cockpit dome light", 1, [0, 0, 0, 0], "C", "dome light, cabin dome, overhead light, flight deck light, cockpit light"],
  ["33-07", "3311", "Instrument panel lights", 1, [0, 1, 0, 0], "C", "panel lights, instrument lights, gauge lights, panel lamp, dim panel, dash lights"],
  ["33-08", "3312", "Map / utility light", 1, [0, 0, 0, 0], "D", "map light, utility light, flashlight holder, chart light, reading light"],
  ["21-01", "2120", "Cabin heater / defog", 1, [0, 0, 0, 0], "C", "heater, cabin heat, defog, defrost, no heat, heat blower"],
  ["21-02", "2130", "Cabin ventilation blower", 1, [0, 0, 0, 0], "D", "vent fan, ventilation fan, blower, air vent, cabin fan"],
  ["24-01", "2440", "Voltmeter", 1, [0, 0, 0, 0], "C", "volt meter, battery gauge, bus voltage, volts indicator"],
  ["24-02", "2441", "Loadmeter / ammeter", 1, [0, 0, 0, 0], "C", "amp meter, load meter, amps gauge, generator load, ammeter"],
  ["25-02", "2510", "Passenger seat belts", 2, [0, 0, 0, 0], "C", "seatbelt, seat belt, belt buckle, harness, restraint, buckle broken"],
  ["28-02", "2850", "Fuel flow indicator", 1, [0, 0, 0, 0], "C", "fuel flow, ff gauge, flow meter, fuel flow gauge"],
  ["30-02", "3020", "Windshield anti-ice", 1, [0, 0, 0, 1], "C", "windshield heat, windscreen heat, wshld anti ice, windshield defrost, windscreen anti ice"],
  ["30-04", "3040", "Stall warning heat", 1, [0, 0, 0, 1], "C", "stall heat, stall vane heat, stall warn heater, stall horn heat"],
  ["34-02", "3430", "GPS #2", 2, [0, 0, 1, 0], "C", "gps 2, nav 2 gps, second gps, gps two, gps failed, gps unit 2"],
  ["34-03", "3440", "Transponder #2", 2, [1, 1, 1, 1], "B", "xpdr, xpndr, transponder 2, mode c, mode s, atc transponder"],
  ["34-04", "3450", "ADF", 1, [0, 0, 0, 0], "C", "adf receiver, automatic direction finder, ndb, adf needle"],
  ["34-06", "3460", "TAWS", 1, [0, 0, 0, 0], "B", "terrain warning, terrain awareness, gpws, egpws, terrain light"],
  ["35-01", "3510", "Crew oxygen", 1, [0, 0, 0, 0], "C", "o2, oxygen bottle, oxygen mask, o2 pressure, oxygen low"],
  ["71-01", "7160", "Inertial separator caution light", 1, [0, 0, 0, 0], "C", "inertial sep, separator light, ice separator caution, sep light, engine separator"],
  ["32-01", "3210", "Wheel fairings", 3, [0, 0, 0, 0], "D", "wheel pant, wheel pants, gear fairing, landing gear fairing, gear cover"],
  ["27-01", "2730", "Elevator trim position indicator", 1, [0, 0, 0, 0], "C", "trim indicator, trim position, elevator trim gauge, trim tab indicator, trim pointer stuck"],
];

/** The 34 fictional sample items, modelled on the public MMEL structure. verified=false. */
export const MEL: MelItem[] = rows.map(([id, ata4, title, installed, req, category, keywords, extra]) => ({
  id, ata4, title, installed,
  reqBase: req[0], reqNight: req[1], reqIfr: req[2], reqIcing: req[3],
  category, keywords,
  remarks: `Fictional sample item for ${title}; not FAA text.`,
  oProc: proc(title),
  ...extra,
}));

/** Look up an item by id. */
export function melById(id: string): MelItem | undefined {
  return MEL.find((item) => item.id === id);
}
