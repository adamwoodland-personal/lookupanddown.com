// Where the nine near-Earth asteroids of the setting are in your sky. The orbits are in neodata.js: planets
// keep bending them, so each asteroid has a list of the orbits it was on, by date, and its place is blended from
// the two nearest. Apophis (April 2029) and 2024 YR4 (December 2032) also have their pass of the Earth, as
// positions from the Earth's centre.
//
// The direction is the apparent one, as astro.js gives for the planets: the light's travel time and the Earth's
// own motion, then where you stand (Apophis moves by some 40° between one city and another as it passes).
import * as A from './sky/astro.js';
import { NEOS, FROM, TO } from './neodata.js';
const DEG = Math.PI / 180, AU_KM = 149597870.7, N0 = 0.01720209895 / DEG; // N0: degrees a day at 1 AU
const LIGHT_D = 499.004784 / 86400, LIGHT_KM_D = 299792.458 * 86400;      // days per AU; km per day
const CE = Math.cos(84381.448 / 3600 * DEG), SE = Math.sin(84381.448 / 3600 * DEG);
const WGS_A = 6378.137, WGS_E2 = (2 - 1 / 298.257223563) / 298.257223563;
export { FROM, TO };
export const NAMES = Object.keys(NEOS);
export const covers = (days) => days >= FROM && days <= TO;

// One orbit's place, AU, J2000 ecliptic. o: [day, a, e, inclination, node, argument of perihelion, mean anomaly].
export function place([d0, a, e, inc, node, argp, M0], d) {
	const M = (M0 + N0 * a ** -1.5 * (d - d0)) % 360 * DEG;
	let E = M + e * Math.sin(M);
	for (let i = 0; i < 40; i++) { const s = (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E)); E -= s; if (Math.abs(s) < 1e-12) break; }
	const x = a * (Math.cos(E) - e), y = a * Math.sqrt(1 - e * e) * Math.sin(E), w = argp * DEG, O = node * DEG, I = inc * DEG;
	const cw = Math.cos(w), sw = Math.sin(w), cO = Math.cos(O), sO = Math.sin(O), cI = Math.cos(I), sI = Math.sin(I);
	return [(cw * cO - sw * sO * cI) * x + (-sw * cO - cw * sO * cI) * y, (cw * sO + sw * cO * cI) * x + (-sw * sO + cw * cO * cI) * y, sw * sI * x + cw * sI * y];
}
// Round the Sun: from the two orbits either side of day d, or the nearest at the ends and beside a pass.
export function helio(orbits, d, pass) {
	let i = 0;
	while (i < orbits.length && orbits[i][0] <= d) i++;
	const p = orbits[i - 1], q = orbits[i];
	if (!p || !q) return place(p || q, d);
	if (pass && p[0] < pass.at && q[0] > pass.at) return place(d < pass.at ? p : q, d);
	const w = (d - p[0]) / (q[0] - p[0]), u = place(p, d), v = place(q, d);
	return u.map((x, k) => x + (v[k] - x) * w);
}
// From the Earth's centre during a pass: a cubic between the rows [day, x, y, z (km), vx, vy, vz (km a day)].
export function near(rows, d) {
	let i = 1;
	while (i < rows.length - 1 && rows[i][0] < d) i++;
	const p = rows[i - 1], q = rows[i], h = q[0] - p[0], s = (d - p[0]) / h, s2 = s * s, s3 = s2 * s;
	return [1, 2, 3].map((k) => (2 * s3 - 3 * s2 + 1) * p[k] + (s3 - 2 * s2 + s) * h * p[k + 3] + (3 * s2 - 2 * s3) * q[k] + (s3 - s2) * h * q[k + 3]);
}
const toEq = (v) => [v[0], v[1] * CE - v[2] * SE, v[1] * SE + v[2] * CE];
const len = (v) => Math.hypot(v[0], v[1], v[2]);

// Everything about one asteroid at a moment (days: UTC days since J2000) from a place on the ground: its true
// azimuth and altitude (degrees), its distance from you (AU, km) and from the Sun (AU), and its magnitude
// (rough: it is nearly in line with the Sun, where the brightness formula stops being good).
// `sky` holds what is the same for all of them: make it with skyAt().
export function skyAt(days, lat, lon, heightM = 0) {
	const s = A.bodyJ2000('Sun', days), p = lat * DEG, sp = Math.sin(p), N = WGS_A / Math.sqrt(1 - WGS_E2 * sp * sp);
	return { days, tt: days + A.deltaT(days) / 86400, M: A.eqToEnuMatrix(days, lat, lon),
		// The Earth as it was when the sunlight we see left the Sun (that is what the Sun's apparent place holds):
		// moved on by that light's travel time, it is where the Earth is now.
		now: A.bodyJ2000('Sun', days + s.distAU * LIGHT_D), before: A.bodyJ2000('Sun', days + s.distAU * LIGHT_D - 0.04),
		obs: [0, -N * WGS_E2 * sp * Math.cos(p), N * (1 - WGS_E2 * sp * sp) + heightM / 1000] };
}
export function where(name, sky) {
	const o = NEOS[name], pass = o.pass, d = sky.tt;
	let g, sunward; // km from the Earth's centre, apparent; and the Sun from the asteroid
	const e = sky.now.v.map((x) => -x * sky.now.distKm), v = e.map((x, k) => (x + sky.before.v[k] * sky.before.distKm) / 0.04); // the Earth, km, and its speed, km a day
	if (pass && d > pass.rows[0][0] + 0.2 && d < pass.rows.at(-1)[0]) {
		const g0 = near(pass.rows, d);
		g = toEq(near(pass.rows, d - len(g0) / LIGHT_KM_D));
		sunward = g.map((x, k) => -(e[k] + x));
	} else {
		let t = 0;
		for (let i = 0; i < 2; i++) { // the asteroid and the Earth, both as they were when the light left it
			const h = toEq(helio(o.orbits, d - t, pass)).map((x) => x * AU_KM);
			g = h.map((x, k) => x - (e[k] - v[k] * t));
			sunward = h.map((x) => -x);
			t = len(g) / LIGHT_KM_D;
		}
	}
	// From where you stand: the place's offset from the Earth's centre, taken from its own east, north, up to J2000.
	const m = sky.M, o3 = [0, 1, 2].map((k) => m[k] * sky.obs[0] + m[k + 3] * sky.obs[1] + m[k + 6] * sky.obs[2]);
	const t = g.map((x, k) => x - o3[k]), enu = [0, 3, 6].map((i) => m[i] * t[0] + m[i + 1] * t[1] + m[i + 2] * t[2]);
	const km = len(t), au = km / AU_KM, r = len(sunward) / AU_KM;
	const cosA = Math.max(-1, Math.min(1, -(t[0] * sunward[0] + t[1] * sunward[1] + t[2] * sunward[2]) / (km * len(sunward))));
	return { name, km, au, r, az: (Math.atan2(enu[0], enu[1]) / DEG + 360) % 360, alt: Math.asin(enu[2] / km) / DEG, mag: magnitude(o.H, o.G, r, au, Math.acos(cosA)), rough: cosA < -0.5 };
}
// How bright: the IAU's H, G system (the same one JPL uses). phase in radians.
export function magnitude(H, G, r, au, phase) {
	const t = Math.tan(phase / 2), f = (1 - G) * Math.exp(-3.33 * t ** 0.63) + G * Math.exp(-1.87 * t ** 1.22);
	return H + 5 * Math.log10(r * au) - 2.5 * Math.log10(Math.max(f, 1e-9));
}
