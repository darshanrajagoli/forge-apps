/** Builder-written pilot phrasings (not blind). Set A (DEV) and B (HOLDOUT) were both written by the builder while the keyword lists were being written; neither is held out. */
export const DEV: [string, string][] = [
  ["N208QX left landing light inop", "33-01"], ["#2 ldg lt inop", "33-01"], ["right landing lamp out", "33-01"], ["both ldg lights dead", "33-01"],
  ["taxi lamp dead", "33-02"], ["taxi light not working", "33-02"], ["N211QX taxi lt inop", "33-02"],
  ["nav light flickering", "33-03"], ["left wingtip position light out", "33-03"], ["tail nav lt u/s", "33-03"],
  ["tail strobe inop, beacon ok", "33-04"], ["right wingtip strobe not flashing", "33-04"], ["anti collision light out", "33-04"],
  ["cargo bay light out", "33-05"], ["pod light flickers", "33-05"],
  ["autopilot disconnect chirp", "22-01"], ["a/p wont engage", "22-01"],
  ["COM 2 noisy, unreadable", "23-01"], ["#2 radio static", "23-01"],
  ["ELT light on after landing", "25-01"], ["left fuel qty reads low", "28-01"], ["fuel gauge stuck", "28-01"],
  ["pitot heat light on in cruise", "30-01"], ["hour meter stuck", "31-01"], ["hobbs not counting", "31-01"],
  ["standby horizon tumbling", "34-01"], ["wx radar no returns", "34-05"], ["wx rdr blank", "34-05"],
  ["cargo door warning light stays on", "52-01"], ["cabin dome light out", "33-06"],
];
export const HOLDOUT: [string, string][] = [
  ["N214QX left ldg lt out on rollout", "33-01"], ["landing light not coming on", "33-01"], ["N217QX taxi lamp flickers", "33-02"],
  ["right nav lt inop", "33-03"], ["anticol strobe not working left wing", "33-04"], ["beacon light stays off", "33-04"],
  ["a/p disconnects by itself", "22-01"], ["radio 2 transmits garbled", "23-01"], ["fuel qty indicator reads zero left tank", "28-01"],
  ["pitot heater caution light", "30-01"], ["weather radar not painting", "34-05"], ["standby attitude gyro slow to erect", "34-01"],
  ["heater blower not working", "21-01"], ["seatbelt buckle broken", "25-02"], ["gps 2 failed", "34-02"], ["transponder 2 not replying", "34-03"],
  ["oxygen pressure low", "35-01"], ["trim position indicator stuck", "27-01"], ["instrument panel lights dim out", "33-07"], ["TAWS terrain light inop", "34-06"],
];
