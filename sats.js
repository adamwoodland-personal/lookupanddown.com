// The satellites setting's sums, with no drawing (satview.js draws them): where each satellite is in
// your sky now, whether sunlight is on it, and when the space stations and Hubble pass over where
// you can see them.
//
// The orbits are CelesTrak's "visual" group (the ISS, Tiangong, Hubble and about 150 of the
// brightest satellites and old rocket stages), read from this site's own copy, /live/satellites.json,
// which an AWS Lambda refreshes every 2 hours (ReferenceFiles/lookupanddown/satellites-mirror).
// CelesTrak allows one download per update per IP address, which phones sharing a mobile network's
// address would break, so browsers never ask CelesTrak themselves. Positions come from SGP4
// (satellite.js, MIT): a few km for an orbit a day old, worse as it ages, so an orbit more than
// STALE_DAYS old is left out.
import { json2satrec, propagate, gstime, eciToEcf, eciToGeodetic, ecfToLookAngles, sunPos, shadowFraction } from './lib/satellite.js';

export const FEED = '/live/satellites.json';
const DEG = Math.PI / 180;
const AU = 149597870.7;
const DAY = 864e5;
export const STALE_DAYS = 14;

// The three people look for, by NORAD number. Everything else keeps CelesTrak's name, tidied.
export const FAMOUS = {
	25544: { name: 'ISS', full: 'International Space Station', what: 'Space station', also: 'iss zarya international space station' },
	48274: { name: 'Tiangong', full: 'Tiangong, China’s space station', what: 'Space station', also: 'tiangong css tianhe chinese china space station' },
	20580: { name: 'Hubble', full: 'Hubble Space Telescope', what: 'Space telescope', also: 'hubble hst space telescope' },
};
// "SL-8 R/B" -> "SL-8 rocket stage"; all-capital words of four letters or more in title case
// ("ATLAS CENTAUR 2" -> "Atlas Centaur 2"), shorter ones (OAO, HST) and codes (SL-8) as they are.
export function tidy(raw) {
	return raw.trim().replace(/\s+R\/B$/, ' rocket stage').replace(/\s+DEB$/, ' debris')
		.replace(/\b[A-Z]{4,}\b/g, (w) => w.charAt(0) + w.slice(1).toLowerCase());
}

// The Lambda's file -> { fetched (ms), list }. Each satellite: { id, rec (SGP4), epoch, name, full, what,
// year, famous, rocket, also } plus where it is, which at() fills in.
export function parse(j, now = Date.now()) {
	if (!j || !Array.isArray(j.sats)) throw new Error('no satellite list');
	const list = [];
	for (const o of j.sats) {
		let rec = null;
		try { rec = json2satrec(o); } catch (e) { continue; }
		if (!rec || rec.error) continue;
		const ep = String(o.EPOCH || ''), epoch = Date.parse(ep.endsWith('Z') ? ep : ep + 'Z');
		if (!(now - epoch < STALE_DAYS * DAY)) continue;
		const id = +o.NORAD_CAT_ID, f = FAMOUS[id], raw = String(o.OBJECT_NAME || '').trim(), rocket = /\bR\/B\b/.test(raw);
		const year = (/^(\d{4})-/.exec(o.OBJECT_ID || '') || [])[1] || '';
		list.push({
			id, rec, epoch, famous: !!f, rocket,
			name: f ? f.name : tidy(raw), full: f ? f.full : '', what: f ? f.what : rocket ? 'Spent rocket stage' : 'Satellite', year,
			also: (f ? f.also : raw.toLowerCase()) + (rocket ? ' rocket stage' : ' satellite'),
			ok: false, az: 0, el: -90, km: 0, hKm: 0, lat: 0, lon: 0, lit: false,
		});
	}
	list.sort((a, b) => (b.famous - a.famous) || a.name.localeCompare(b.name));
	const fetched = Date.parse(j.fetched);
	return { fetched: isFinite(fetched) ? fetched : NaN, list };
}

// A place for satellite.js: radians and km.
export const observer = (lat, lon, hKm = 0) => ({ latitude: lat * DEG, longitude: lon * DEG, height: hKm });

// The Sun for a moment: its position from the Earth ({x, y, z}, ECI, in AU, as shadowFraction takes it)
// and the Earth's turn (gmst).
function sunAt(date) {
	const jd = date.getTime() / DAY + 2440587.5;
	return { gmst: gstime(date), sun: sunPos(jd).rsun };
}
// The Sun's height in the sky from obs, in degrees.
function sunEl(obs, sa) {
	const s = sa.sun;
	return ecfToLookAngles(obs, eciToEcf({ x: s.x * AU, y: s.y * AU, z: s.z * AU }, sa.gmst)).elevation / DEG;
}
// Where one satellite is at a moment, into out: az (° from north, clockwise), el (° above the horizon),
// km (straight-line distance), hKm (height above the ground), lat/lon (the point below it), lit (in
// sunlight: less than half the Sun hidden by the Earth). ok is false if SGP4 gives up on it.
function look(s, date, obs, sa, out) {
	let pv = null;
	try { pv = propagate(s.rec, date); } catch (e) { pv = null; }
	const p = pv && pv.position;
	if (!p || !isFinite(p.x)) { out.ok = false; return out; }
	const ecf = eciToEcf(p, sa.gmst), la = ecfToLookAngles(obs, ecf), g = eciToGeodetic(p, sa.gmst);
	out.ok = true;
	out.az = ((la.azimuth / DEG) % 360 + 360) % 360;
	out.el = la.elevation / DEG;
	out.km = la.rangeSat;
	out.hKm = g.height;
	out.lat = g.latitude / DEG;
	out.lon = ((g.longitude / DEG + 540) % 360) - 180;
	out.lit = shadowFraction(sa.sun, p) < 0.5;
	return out;
}
// Every satellite in the list, for a moment and place; returns the Sun's height there (degrees).
export function at(list, date, obs) {
	const sa = sunAt(date);
	for (const s of list) look(s, date, obs, sa, s);
	return sunEl(obs, sa);
}
// Can you see it with your eyes: above the horizon, in sunlight, and your sky dark (the Sun 6° down).
export const DARK_SUN = -6;
export const seen = (s, sunAlt) => s.ok && s.el > 0 && s.lit && sunAlt <= DARK_SUN;

// ---- Visible passes -------------------------------------------------------------------------------------
// The times one satellite can be seen from obs over the next `days` days: each stretch when it is at
// least MIN_EL up, in sunlight, with the Sun at least 6° below your horizon (as Heavens-Above lists
// them). Each pass: { start, top, end } ({ t, az, el }), why it starts ('now', 'rises', 'sunlit': out
// of the Earth's shadow, 'dark': the sky darkens) and why it ends ('sets', 'shadow', 'light').
// Sampled every 30 s (2 min while it is far below the horizon), with the edges found to a second
// and the highest point to a few seconds.
export const MIN_EL = 10;
const STEP = 30e3;
function probe(s, t, obs) {
	const d = new Date(t), sa = sunAt(d), o = look(s, d, obs, sa, {});
	o.sunEl = sunEl(obs, sa);
	o.t = t;
	o.vis = o.ok && o.el >= MIN_EL && o.lit && o.sunEl <= DARK_SUN;
	return o;
}
function edge(s, obs, a, b) { // a.vis !== b.vis: the moment between them it changes, to 1 s
	let lo = a, hi = b;
	while (hi.t - lo.t > 1000) {
		const m = probe(s, Math.round((lo.t + hi.t) / 2), obs);
		if (m.vis === lo.vis) lo = m; else hi = m;
	}
	return { inside: a.vis ? lo : hi, outside: a.vis ? hi : lo };
}
const why = (inside, outside, start) => !outside.ok || outside.el < MIN_EL ? (start ? 'rises' : 'sets')
	: !outside.lit ? (start ? 'sunlit' : 'shadow') : (start ? 'dark' : 'light');
const pt = (o) => ({ t: o.t, az: o.az, el: o.el });
export function passes(s, obs, from = Date.now(), days = 5) {
	const out = [], end = from + days * DAY;
	let prev = probe(s, from, obs), cur = prev.vis ? { start: pt(prev), startWhy: 'now', top: prev } : null;
	while (prev.t < end) {
		const next = probe(s, prev.t + (prev.ok && prev.el < -20 ? 4 * STEP : STEP), obs);
		if (next.vis !== prev.vis) {
			const e = edge(s, obs, prev, next);
			if (next.vis) cur = { start: pt(e.inside), startWhy: why(e.inside, e.outside, true), top: e.inside };
			else if (cur) { finish(s, obs, cur, e.inside, why(e.inside, e.outside, false)); out.push(cur); cur = null; }
		}
		if (cur && next.vis && next.el > cur.top.el) cur.top = next;
		prev = next;
	}
	if (cur) { finish(s, obs, cur, prev, 'later'); out.push(cur); }
	return out;
}
// The highest point near the best sample (the elevation rises then falls, so a ternary search), within
// the visible stretch.
function finish(s, obs, p, last, endWhy) {
	let lo = Math.max(p.start.t, p.top.t - STEP), hi = Math.min(last.t, p.top.t + STEP);
	while (hi - lo > 2000) {
		const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
		if (probe(s, m1, obs).el < probe(s, m2, obs).el) lo = m1; else hi = m2;
	}
	const best = probe(s, Math.round((lo + hi) / 2), obs);
	p.top = pt(best.el > p.top.el ? best : p.top);
	p.end = pt(last);
	p.endWhy = endWhy;
	p.id = s.id;
	p.name = s.name;
	return p;
}
