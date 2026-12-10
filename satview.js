// The satellites setting in the sky view: a dot for each satellite where it is now (sats.js does the
// sums), the ISS, Tiangong and Hubble named, and whatever Find picked; and which one is under the
// reticle. Above the horizon they are drawn over the sky. Below it only in the full sky (the Earth
// hidden): the satellites under your feet, seen through the ground.
//
// A dot's look says whether you could see it: a bright warm dot when it is in sunlight and your sky
// is dark (as the sky is drawn: Night mode counts as dark); a faint one when it is in sunlight but the
// sky is too bright; a dim ring when it is in the Earth's shadow; lilac below the horizon. The three
// famous ones are worked out every frame, so they move smoothly; the rest five times a second (a
// satellite crosses at most a degree a second, so they step a fifth of a degree at most).
import * as THREE from './lib/three.module.js';
import * as SKY from './skyview.js';
import * as SAT from './sats.js';

const MAX = 600;
const DEG = Math.PI / 180;
const ALL_EVERY = 200;
let list = [], famous = [], which = 'all', fullSky = false, shown = false, marked = null, sunAlt = -90, lastAll = -1e9, obs = null;
let pts = null, buf = null, labelsEl = null;
const pool = [];

export function init(labels) {
	labelsEl = labels;
	buf = { pos: new Float32Array(MAX * 3), size: new Float32Array(MAX), tone: new Float32Array(MAX) };
	const g = new THREE.BufferGeometry();
	g.setAttribute('position', new THREE.BufferAttribute(buf.pos, 3));
	g.setAttribute('size', new THREE.BufferAttribute(buf.size, 1));
	g.setAttribute('tone', new THREE.BufferAttribute(buf.tone, 1));
	g.setDrawRange(0, 0);
	pts = new THREE.Points(g, new THREE.ShaderMaterial({
		uniforms: { pr: { value: 1 } },
		transparent: true, depthWrite: false, depthTest: false,
		vertexShader: `attribute float size; attribute float tone; uniform float pr; varying float vTone;
			void main() { vTone = tone; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_PointSize = size * pr; }`,
		// tone 0: you could see it (warm white, with a glow); 1: lit, sky too bright (faint); 2: in the
		// Earth's shadow (a dim ring); 3: below the horizon, full sky only (lilac).
		fragmentShader: `varying float vTone;
			void main() {
				float r = length(gl_PointCoord - 0.5) * 2.0;
				if (r > 1.0) discard;
				float dot = 1.0 - smoothstep(0.3, 0.48, r), ring = smoothstep(0.42, 0.58, r) * (1.0 - smoothstep(0.78, 0.98, r));
				vec3 col; float a;
				if (vTone < 0.5) { col = vec3(1.0, 0.96, 0.84); a = max(dot, (1.0 - r) * 0.45); }
				else if (vTone < 1.5) { col = vec3(0.86, 0.92, 1.0); a = dot * 0.5; }
				else if (vTone < 2.5) { col = vec3(0.62, 0.7, 0.82); a = ring * 0.75; }
				else { col = vec3(0.8, 0.72, 1.0); a = dot * 0.7; }
				gl_FragColor = vec4(col, a);
			}`,
	}));
	pts.frustumCulled = false;
	pts.renderOrder = 4;
	pts.visible = false;
	SKY.scene.add(pts);
}
export function setPixelRatio(pr) { if (pts) pts.material.uniforms.pr.value = pr; }

export function setList(l) { list = l; famous = l.filter((s) => s.famous); lastAll = -1e9; }
export const getList = () => list;
export function setMarked(id) { marked = id; }

// Draws, or not: shown (the setting is on and there is a list), which ('all' or 'famous'), fullSky (the
// Earth hidden), and the place (a satellite.js observer) and the moment.
export function update(now, date, o, opts) {
	shown = opts.shown && list.length > 0;
	which = opts.which;
	fullSky = opts.fullSky;
	if (!pts) return;
	pts.visible = shown;
	if (!shown) return;
	const placeChanged = o !== obs;
	obs = o;
	if (placeChanged || now - lastAll >= ALL_EVERY) { lastAll = now; sunAlt = SAT.at(list, date, obs); }
	else SAT.at(famous, date, obs);
	const dark = SKY.lightState().alt <= SAT.DARK_SUN, R = SKY.R * 0.9;
	let n = 0;
	for (const s of list) {
		s.drawn = s.ok && (which === 'all' || s.famous) && (s.el > 0 || fullSky);
		if (!s.drawn || n >= MAX) continue;
		s.dir = s.dir || new THREE.Vector3();
		s.dir.copy(SKY.azAltToScene(s.az, s.el, 1));
		s.dir.toArray(buf.pos, n * 3);
		buf.pos[n * 3] *= R; buf.pos[n * 3 + 1] *= R; buf.pos[n * 3 + 2] *= R;
		const tone = s.el <= 0 ? 3 : !s.lit ? 2 : dark ? 0 : 1;
		s.tone = tone;
		buf.tone[n] = tone;
		buf.size[n] = (s.famous ? 13 : 9) * (tone === 0 ? 1.15 : 1);
		n++;
	}
	const g = pts.geometry;
	for (const a of Object.values(g.attributes)) a.needsUpdate = true;
	g.setDrawRange(0, n);
}
export const sun = () => sunAlt;
// How many dots are drawn (for the tests).
export const drawn = () => (pts && pts.visible ? pts.geometry.drawRange.count : 0);

// The drawn satellite nearest the direction fwd (scene frame, unit), within 2.5° (3.5° for the famous
// ones), scaled with the zoom; with its angle from fwd in degrees.
export function at(fwd, fov) {
	if (!shown) return null;
	const k = fov / 67;
	let best = null, ba = Infinity;
	for (const s of list) {
		if (!s.drawn) continue;
		const a = Math.acos(Math.max(-1, Math.min(1, fwd.dot(s.dir)))) / DEG;
		if (a <= (s.famous ? 3.5 : 2.5) * k && a < ba) { ba = a; best = s; }
	}
	return best ? { s: best, angle: ba } : null;
}
// A satellite's direction now (scene frame, unit), into out; null if it isn't worked out.
export function dir(id, out) {
	const s = list.find((x) => x.id === id);
	if (!s || !s.ok) return null;
	return out.copy(SKY.azAltToScene(s.az, s.el, 1));
}
export const byId = (id) => list.find((x) => x.id === id) || null;

// Names: the famous ones, what Find picked (under the ring tte.js draws), and, zoomed in, any you could
// see now. They share the sky's declutter (SKY.claim), after the Sun, Moon, planets and compass points.
const measure = document.createElement('canvas').getContext('2d');
measure.font = '650 11.5px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
function label(i) {
	if (!pool[i]) { const el = document.createElement('div'); el.className = 'sat-label'; el.hidden = true; labelsEl.append(el); pool[i] = { el, text: '', cls: '' }; }
	return pool[i];
}
export function placeLabels(camera) {
	let n = 0;
	if (shown) {
		const zoomed = camera.fov < 35;
		for (const s of list) {
			if (!s.drawn || n >= 40) continue;
			const mk = marked === s.id;
			if (!s.famous && !mk && !(zoomed && s.tone === 0)) continue;
			const p = SKY.project(_p.copy(s.dir).multiplyScalar(SKY.R * 0.9));
			if (!p.on || p.x < 0 || p.x > innerWidth || p.y < 0 || p.y > innerHeight) continue;
			const w = measure.measureText(s.name).width + 4, y = p.y + (mk ? 32 : 13);
			if (!SKY.claim(p.x, y, w, 14) && !mk) continue;
			const L = label(n++), cls = 'sat-label' + (s.famous ? ' famous' : '') + (s.tone === 3 ? ' below' : s.tone === 2 ? ' dim' : '');
			if (L.text !== s.name) { L.el.textContent = s.name; L.text = s.name; }
			if (L.cls !== cls) { L.el.className = cls; L.cls = cls; }
			L.el.style.transform = `translate3d(${p.x.toFixed(1)}px,${y.toFixed(1)}px,0) translate(-50%,-50%)`;
			L.el.hidden = false;
		}
	}
	for (let i = n; i < pool.length; i++) if (!pool[i].el.hidden) pool[i].el.hidden = true;
}
const _p = new THREE.Vector3();
