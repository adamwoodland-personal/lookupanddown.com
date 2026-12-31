// The near-Earth asteroids setting in the sky view: a small orange diamond and a name for each of the nine,
// where it is now (neos.js does the sums), and which one is under the reticle. Nearly always they are far too
// faint to see, so the diamonds are signs, not lights: they show by day and night alike. One that could be seen
// by eye (Apophis, for a day in April 2029) is a bright dot in its diamond instead.
//
// As with the satellites, those below the horizon show only in the full sky (the Earth hidden), dimmer.
import * as THREE from './lib/three.module.js';
import * as SKY from './skyview.js';
import * as N from './neos.js';
import { metres, dist } from './units.js';

const DEG = Math.PI / 180, MAX = N.NAMES.length, EYE = 5.8; // EYE: the faintest a dark sky shows (as skyview.js's limitingMag)
export const COLOR = '#ffb98a';
// What each is, for the card, Find and the settings. size in metres (the same figures as on orrery.live); also:
// how else it may be typed; note(days) is the card's last words.
const APOPHIS = 10695.4063, YR4 = 12043.8479; // when each is closest, UTC days: 13 April 2029, 21:45 and 22 December 2032, 08:21 UTC (JPL gives TDB, 69 s ahead)
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const at2029 = clock.format(Date.UTC(2029, 3, 13, 21, 45));
export const ABOUT = {
	Apophis: { also: '99942 Apophis', size: 340, note: (d) => (d < APOPHIS - 0.75 ? 'Skims past the Earth on 13 April 2029, bright enough to see by eye, best from Europe, Africa and western Asia. It will miss.'
		: d < APOPHIS ? `Skimming past the Earth: closest at ${at2029} by this phone’s clock. It will miss.` : 'Skimmed past the Earth on 13 April 2029, closer than some satellites.') },
	'2024 YR4': { also: 'YR4', size: 60, note: (d) => (d < YR4 ? 'Comes closer than the Moon on 22 December 2032, and will miss.' : 'Came closer than the Moon on 22 December 2032.') },
	Bennu: { also: '101955 Bennu', size: 484, note: () => 'NASA brought a piece of it back in 2023.' },
	Ryugu: { also: '162173 Ryugu', size: 896, note: () => 'Japan brought a piece of it back in 2020.' },
	Itokawa: { also: '25143 Itokawa', size: 330, note: () => 'The first asteroid to have grains brought back, by Japan in 2010.' },
	Eros: { also: '433 Eros', size: 16800, note: () => 'The first near-Earth asteroid found, in 1898.' },
	Didymos: { also: '65803 Didymos', size: 730, note: () => 'NASA’s DART hit its little moon in 2022, to see if it could be moved. It could.' },
	Phaethon: { also: '3200 Phaethon', size: 5300, note: () => 'The Geminid meteors, each December, come from it.' },
	'Kamoʻoalewa': { also: '469219 Kamoʻoalewa', size: 20, note: () => 'It keeps the Earth company, going round the Sun in a year as we do.' },
};
export const sizeText = (name) => { const m = ABOUT[name].size; return `about ${m >= 2000 ? dist(m / 1000) : metres(Math.round(m / 10) * 10, { rough: true })} across`; };

const list = N.NAMES.map((name) => ({ name, ok: false, alt: 0, altApp: 0, az: 0, mag: 99, km: 0, au: 0, rough: false, dir: new THREE.Vector3(), drawn: false, tone: 1 }));
let shown = false, fullSky = false, marked = null, pts = null, buf = null, labelsEl = null, stale = true, covered = true;
const pool = [];
export const getList = () => list;
export const byName = (name) => list.find((a) => a.name === name) || null;
export const covers = N.covers;
export const inTime = () => covered;

export function init(labels) {
	labelsEl = labels;
	buf = { pos: new Float32Array(MAX * 3), tone: new Float32Array(MAX) };
	const g = new THREE.BufferGeometry();
	g.setAttribute('position', new THREE.BufferAttribute(buf.pos, 3));
	g.setAttribute('tone', new THREE.BufferAttribute(buf.tone, 1));
	g.setDrawRange(0, 0);
	pts = new THREE.Points(g, new THREE.ShaderMaterial({
		uniforms: { pr: { value: 1 } },
		transparent: true, depthWrite: false, depthTest: false,
		vertexShader: `attribute float tone; uniform float pr; varying float vTone;
			void main() { vTone = tone; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_PointSize = 17.0 * pr; }`,
		// tone 0: you could see it by eye (a bright dot inside); 1: too faint, the usual; 2: below the horizon.
		fragmentShader: `varying float vTone;
			void main() {
				vec2 p = abs(gl_PointCoord - 0.5) * 2.0;
				float d = p.x + p.y, r = length(p);
				if (d > 1.0) discard;
				float edge = smoothstep(0.62, 0.7, d) * (1.0 - smoothstep(0.86, 0.96, d)), dot = 1.0 - smoothstep(0.12, 0.24, r);
				vec3 col = vec3(1.0, 0.725, 0.54); float a = max(edge, dot * 0.9);
				if (vTone < 0.5) { a = max(edge, 1.0 - smoothstep(0.26, 0.46, r)); col = mix(col, vec3(1.0, 0.97, 0.9), 1.0 - smoothstep(0.4, 0.6, r)); }
				else if (vTone > 1.5) a *= 0.62;
				gl_FragColor = vec4(col, a);
			}`,
	}));
	pts.frustumCulled = false;
	pts.renderOrder = 4;
	pts.visible = false;
	SKY.scene.add(pts);
}
export function setPixelRatio(pr) { if (pts) pts.material.uniforms.pr.value = pr; }
export function setMarked(name) { marked = name; }

// Where all nine are at a moment, from a place. Once a second is plenty, with the sky itself: only the turning
// sky moves them, but for a few hours round a pass (Apophis then crosses at most 0.02° a second).
export function compute(days, lat, lon) {
	covered = N.covers(days);
	stale = true;
	if (!covered) { for (const a of list) a.ok = false; return; }
	const sky = N.skyAt(days, lat, lon);
	for (const a of list) {
		const w = N.where(a.name, sky);
		a.ok = true; a.az = w.az; a.alt = w.alt; a.altApp = w.alt + SKY.A.refraction(w.alt); a.mag = w.mag; a.rough = w.rough; a.km = w.km; a.au = w.au;
		a.dir.copy(SKY.azAltToScene(a.az, a.altApp, 1));
	}
}
// Every frame: draws them, or not. opts: shown (the setting), fullSky (the Earth hidden).
export function update(opts) {
	if (opts.shown === shown && opts.fullSky === fullSky && !stale) return;
	shown = opts.shown; fullSky = opts.fullSky; stale = false;
	const R = SKY.R * 0.9, limit = SKY.limitingMag(SKY.lightState().alt);
	let n = 0;
	for (const a of list) {
		a.drawn = shown && a.ok && (a.altApp > 0 || fullSky);
		a.tone = a.altApp <= 0 ? 2 : a.mag <= limit ? 0 : 1;
		if (!a.drawn || !buf) continue;
		a.dir.toArray(buf.pos, n * 3);
		for (let k = 0; k < 3; k++) buf.pos[n * 3 + k] *= R;
		buf.tone[n++] = a.tone;
	}
	if (!pts) return;
	pts.visible = n > 0;
	for (const at of Object.values(pts.geometry.attributes)) at.needsUpdate = true;
	pts.geometry.setDrawRange(0, n);
}
export const drawn = () => (pts && pts.visible ? pts.geometry.drawRange.count : 0); // (for the tests)

// The asteroid nearest the direction fwd (scene frame, unit), within 2.5° scaled with the zoom, with its angle
// from fwd; any: one hidden by the Earth too.
export function at(fwd, fov, any = false) {
	if (!shown) return null;
	let best = null, ba = 2.5 * fov / 67;
	for (const a of list) {
		if (!a.ok || !(a.drawn || any)) continue;
		const d = Math.acos(Math.max(-1, Math.min(1, fwd.dot(a.dir)))) / DEG;
		if (d < ba) { ba = d; best = a; }
	}
	return best ? { a: best, angle: ba } : null;
}
export function dir(name, out) { const a = byName(name); return a && a.ok ? out.copy(a.dir) : null; }

// ---- Words -----------------------------------------------------------------------------------------------------
// Could you see it? By its magnitude, and for one bright enough, by the sky as it really is (Night mode or not).
export const byEye = (a) => a.ok && a.mag <= EYE;
export function seeText(a) {
	if (a.mag > EYE) return a.mag > 13 ? 'Far too faint to see by eye' : a.mag > 10 ? 'Far too faint to see by eye: a telescope would show it' : 'Too faint to see by eye: binoculars would show it in a dark sky';
	return a.altApp <= 0 ? 'Bright enough to see by eye from where it is up' : a.mag > SKY.limitingMag(SKY.state.sunAlt) ? 'Bright enough to see by eye once the sky is dark'
		: a.altApp < 5 ? 'Bright enough to see by eye, but very low just now' : 'You could see it by eye now, as a star that slowly moves';
}
export const magText = (a) => (a.rough ? `magnitude about ${Math.round(a.mag)}` : `magnitude ${a.mag.toFixed(1)}`);

// Names, under the diamonds (what Find picked: under the ring tte.js draws). They share the sky's declutter.
const measure = document.createElement('canvas').getContext('2d');
measure.font = '650 11.5px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
export function placeLabels() {
	let n = 0;
	if (shown) for (const a of list) {
		if (!a.drawn) continue;
		const p = SKY.project(_p.copy(a.dir).multiplyScalar(SKY.R * 0.9)), mk = marked === a.name;
		if (!p.on || p.x < 0 || p.x > innerWidth || p.y < 0 || p.y > innerHeight) continue;
		const w = measure.measureText(a.name).width + 6, y = p.y + (mk ? 32 : 15);
		if (!SKY.claim(p.x, y, w, 14) && !mk) continue;
		if (!pool[n]) { const el = document.createElement('div'); el.hidden = true; labelsEl.append(el); pool[n] = { el, text: '', cls: '' }; }
		const L = pool[n++], cls = 'sat-label neo' + (a.tone === 2 ? ' below' : '');
		if (L.text !== a.name) { L.el.textContent = a.name; L.text = a.name; }
		if (L.cls !== cls) { L.el.className = cls; L.cls = cls; }
		L.el.style.transform = `translate3d(${p.x.toFixed(1)}px,${y.toFixed(1)}px,0) translate(-50%,-50%)`;
		L.el.hidden = false;
	}
	for (let i = n; i < pool.length; i++) if (!pool[i].el.hidden) pool[i].el.hidden = true;
}
const _p = new THREE.Vector3();
