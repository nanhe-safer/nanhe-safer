const { onValueWritten, onValueCreated } = require("firebase-functions/v2/database");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const admin = require("firebase-admin");
admin.initializeApp();
const db = admin.database();
const REGION = "asia-southeast1"; // Realtime Database ke region ke barabar rakhein
const BRAND = "Nanhe Safar";
const IST = () => new Date(Date.now() + 19800000).toISOString().slice(0, 10);
const val = async (p) => (await db.ref(p).once("value")).val();

async function usersOf(sid, roles, pick) {
  const snap = await db.ref("users").orderByChild("schoolId").equalTo(sid).once("value");
  const out = [];
  snap.forEach((u) => {
    const v = u.val() || {};
    if (roles.includes(v.role) && v.status !== "disabled" && (!pick || pick(v))) out.push({ uid: u.key, tokens: v.fcmTokens || {} });
  });
  return out;
}
const adminsOf = (sid) => usersOf(sid, ["admin"]);
const ownersOf = () => usersOf("owner", ["owner"]);
const driversOf = (sid, bus) => usersOf(sid, ["driver"], (v) => !bus || v.assignedBusId === bus);
const parentsOf = (sid, ids) => usersOf(sid, ["parent"], (v) => ids.some((i) => v.childIds && v.childIds[i]));
async function studentsOf(sid, bus) {
  return (await db.ref(`schools/${sid}/students`).orderByChild("busId").equalTo(bus).once("value")).val() || {};
}
const parentsOfBus = async (sid, bus) => parentsOf(sid, Object.keys(await studentsOf(sid, bus)));

async function send(lists, title, body) {
  const seen = new Set(), items = [];
  lists.flat().forEach((u) => Object.entries(u.tokens).forEach(([k, t]) => { if (!seen.has(t)) { seen.add(t); items.push({ uid: u.uid, k, t }); } }));
  for (let i = 0; i < items.length; i += 500) {
    const part = items.slice(i, i + 500);
    const r = await admin.messaging().sendEachForMulticast({
      tokens: part.map((x) => x.t), data: { title, body }, webpush: { headers: { Urgency: "high", TTL: "3600" } },
    });
    await Promise.all(r.responses.map((x, j) => {
      const c = (x.error && x.error.code) || "";
      return !x.success && /not-registered|invalid-registration/.test(c) ? db.ref(`users/${part[j].uid}/fcmTokens/${part[j].k}`).remove() : null;
    }));
  }
}
const km = (a, b, c, d) => {
  const r = Math.PI / 180, x = (c - a) * r, y = (d - b) * r;
  const h = Math.sin(x / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(y / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};

// 3, 4: bachcha chadha / utra
exports.onAttendance = onValueWritten({ ref: "/schools/{sid}/attendance/{day}/{stu}", region: REGION }, async (ev) => {
  const a = ev.data.after.val(), b = ev.data.before.val();
  if (!a || (b && b.status === a.status)) return;
  const txt = a.status === "boarded" ? "बस में चढ़ गया" : a.status === "dropped" ? "बस से उतर गया" : null;
  if (!txt) return;
  const { sid, stu } = ev.params;
  const name = (await val(`schools/${sid}/students/${stu}/name`)) || "बच्चा";
  await send([await parentsOf(sid, [stu])], BRAND, `${name} ${txt}`);
});

// 2: live tracking shuru / band
exports.onTrip = onValueWritten({ ref: "/schools/{sid}/buses/{bus}/isTracking", region: REGION }, async (ev) => {
  const a = ev.data.after.val(), b = ev.data.before.val();
  if (a === b || (a !== true && b !== true)) return;
  const { sid, bus } = ev.params;
  const name = (await val(`schools/${sid}/buses/${bus}/name`)) || "बस";
  if (a === true) {
    await db.ref(`schools/${sid}/buses/${bus}`).update({ lastTripDay: IST(), lostNotified: null });
    await send([await parentsOfBus(sid, bus)], BRAND, `${name} रवाना हो गई 🚌 लाइव ट्रैकिंग शुरू`);
  } else {
    await send([await parentsOfBus(sid, bus)], BRAND, `${name} की ट्रैकिंग बंद हो गई`);
  }
});

// 1: bus aane wali hai (ETA)
exports.onBusMove = onValueWritten({ ref: "/schools/{sid}/buses/{bus}/updatedAt", region: REGION }, async (ev) => {
  const a = ev.data.after.val(), b = ev.data.before.val() || 0;
  if (!a || Math.floor(a / 20000) === Math.floor(b / 20000)) return;
  const { sid, bus } = ev.params;
  const bd = (await val(`schools/${sid}/buses/${bus}`)) || {};
  if (!bd.isTracking || bd.lat == null || !bd.stops) return;
  const day = IST(), stu = await studentsOf(sid, bus);
  for (const [id, s] of Object.entries(stu)) {
    const stop = s.stopId && bd.stops[s.stopId];
    if (!stop || km(bd.lat, bd.lng, stop.lat, stop.lng) > 0.6) continue;
    const flag = db.ref(`schools/${sid}/notified/${day}/${id}`);
    if ((await flag.once("value")).exists()) continue;
    await flag.set(true);
    const m = Math.max(1, Math.round((km(bd.lat, bd.lng, stop.lat, stop.lng) / Math.max(bd.speed || 0, 15)) * 60));
    await send([await parentsOf(sid, [id])], BRAND, `${s.name || "बच्चे"} की बस लगभग ${m} मिनट में ${stop.name || "स्टॉप"} पहुँचेगी`);
  }
});

// 5, 6, 7, 10: alerts
exports.onAlert = onValueCreated({ ref: "/schools/{sid}/alerts/{id}", region: REGION }, async (ev) => {
  const a = ev.data.val() || {}, sid = ev.params.sid, bn = a.busName || a.busId || "";
  const admins = await adminsOf(sid);
  if (a.type === "SOS") {
    const who = a.from === "parent" ? "पैरेंट की ओर से" : "ड्राइवर की ओर से";
    await send([admins, await ownersOf(), a.busId ? await parentsOfBus(sid, a.busId) : []], "🚨 SOS", `बस ${bn}: आपातकालीन SOS (${who})`);
  } else if (a.type === "SPEED") {
    await send([admins], "⚠️ ओवरस्पीड", `बस ${bn} ${a.speed || ""} km/h से चल रही है`);
  } else if (a.type === "BREAKDOWN") {
    await send([admins, a.busId ? await parentsOfBus(sid, a.busId) : []], "🛠 बस खराब", `बस ${bn} रास्ते में रुक गई है/खराब है`);
  } else if (a.type === "GPS_LOST") {
    await send([admins], "📡 GPS बंद", `बस ${bn} की लोकेशन कुछ देर से नहीं आ रही`);
  } else if (a.type === "DRIVER_ABSENT") {
    await send([admins], "🚫 ड्राइवर अनुपस्थित?", `बस ${bn} की ट्रिप अभी तक शुरू नहीं हुई`);
  } else {
    await send([admins], "🚨 " + BRAND, `${a.type || "Alert"} – बस ${bn}`.trim());
  }
});

// 8: chhutti / schedule / route ki soochna
exports.onAnnounce = onValueCreated({ ref: "/schools/{sid}/announcements/{id}", region: REGION }, async (ev) => {
  const a = ev.data.val() || {}, sid = ev.params.sid;
  const lists = a.busId ? [await parentsOfBus(sid, a.busId), await driversOf(sid, a.busId)] : [await usersOf(sid, ["parent"]), await driversOf(sid)];
  await send(lists, a.title || "सूचना", a.body || "");
});

// 9: driver ko duty / bus assignment
exports.onDuty = onValueWritten({ ref: "/users/{uid}/assignedBusId", region: REGION }, async (ev) => {
  const a = ev.data.after.val(), b = ev.data.before.val();
  if (!a || a === b) return;
  const u = (await val(`users/${ev.params.uid}`)) || {};
  if (u.role !== "driver") return;
  const name = (await val(`schools/${u.schoolId}/buses/${a}/name`)) || a;
  await send([[{ uid: ev.params.uid, tokens: u.fcmTokens || {} }]], "ड्यूटी", `आपको बस ${name} असाइन की गई है`);
});

// 11: parent ki chhutti
exports.onLeave = onValueCreated({ ref: "/schools/{sid}/leaves/{day}/{stu}", region: REGION }, async (ev) => {
  const { sid, stu } = ev.params;
  const s = (await val(`schools/${sid}/students/${stu}`)) || {};
  await send([await adminsOf(sid), s.busId ? await driversOf(sid, s.busId) : []], "छुट्टी दर्ज", `${s.name || "बच्चा"} आज बस नहीं लेगा`);
});

// 12: naya login / naya account
exports.onSession = onValueWritten({ ref: "/users/{uid}/session", region: REGION }, async (ev) => {
  if (!ev.data.after.val() || !ev.data.before.val()) return;
  const u = (await val(`users/${ev.params.uid}`)) || {};
  await send([[{ uid: ev.params.uid, tokens: u.fcmTokens || {} }]], "🔐 सुरक्षा", "आपके खाते में नया लॉगिन हुआ है। आप नहीं थे तो तुरंत स्कूल को बताएँ।");
});
exports.onNewAccount = onValueCreated({ ref: "/users/{uid}", region: REGION }, async (ev) => {
  const u = ev.data.val() || {};
  if (!["driver", "parent"].includes(u.role)) return;
  await send([await adminsOf(u.schoolId)], "👤 नया खाता", `${u.name || "नया यूज़र"} (${u.role === "driver" ? "ड्राइवर" : "पैरेंट"}) का खाता बना`);
});

// 7, 10: har 5 minute GPS check
exports.watchGps = onSchedule({ schedule: "every 5 minutes", region: REGION }, async () => {
  const schools = (await val("schoolIndex")) || {};
  for (const sid of Object.keys(schools)) {
    const buses = (await val(`schools/${sid}/buses`)) || {};
    for (const [id, b] of Object.entries(buses)) {
      const stale = b.isTracking && Date.now() - (b.updatedAt || 0) > 180000;
      if (stale && !b.lostNotified) {
        await db.ref(`schools/${sid}/buses/${id}/lostNotified`).set(true);
        await db.ref(`schools/${sid}/alerts`).push({ type: "GPS_LOST", busId: id, busName: b.name || id, createdAt: Date.now(), status: "open" });
      } else if (!stale && b.lostNotified) await db.ref(`schools/${sid}/buses/${id}/lostNotified`).remove();
    }
  }
});
// 10: driver anupasthit (subah 8:15, Somvar-Shanivar)
exports.checkTrips = onSchedule({ schedule: "15 8 * * 1-6", timeZone: "Asia/Kolkata", region: REGION }, async () => {
  const schools = (await val("schoolIndex")) || {};
  for (const sid of Object.keys(schools)) {
    const buses = (await val(`schools/${sid}/buses`)) || {};
    for (const [id, b] of Object.entries(buses)) {
      if (b.lastTripDay === IST() || !Object.keys(await studentsOf(sid, id)).length) continue;
      await db.ref(`schools/${sid}/alerts`).push({ type: "DRIVER_ABSENT", busId: id, busName: b.name || id, createdAt: Date.now(), status: "open" });
    }
  }
});

// Google / mobile login: school ke invite se account jodna
exports.claimAccount = onCall({ region: REGION }, async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Login required");
  const uid = req.auth.uid, t = req.auth.token || {};
  if ((await db.ref("users/" + uid).once("value")).exists()) return { ok: true, already: true };
  let key = null;
  if (t.phone_number) key = "p" + String(t.phone_number).replace(/\D/g, "");
  else if (t.email && t.email_verified) key = "e" + String(t.email).toLowerCase().replace(/[.#$\[\]\/]/g, ",");
  if (!key) throw new HttpsError("failed-precondition", "No verified phone or email");
  const sn = await db.ref("invites/" + key).once("value");
  if (!sn.exists()) throw new HttpsError("not-found", "No invitation");
  await db.ref("users/" + uid).set({ ...sn.val(), status: "active", createdAt: Date.now() });
  await db.ref("invites/" + key).remove();
  return { ok: true };
});
