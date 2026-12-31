// Look Up and Down (lookupanddown.com): point the phone up for the sky (planets, stars,
// constellations, the Milky Way, from orrery.live's night sky), or down to see the other side of
// the world from underneath, as if the Earth were glass.
//
// Two scenes, one attitude. The phone's attitude from orientation.js comes in the local "scene"
// frame (x east, y up, z south). The sky (skyview.js) is drawn first, from a camera at the origin
// with that attitude. The globe is drawn over it: a unit sphere seen from the inside (BackSide)
// in Earth-fixed axes (x = cosφ·cosλ, y = sinφ, z = −cosφ·sinλ, which matches SphereGeometry's
// UVs), from a camera on its surface at the visitor's place, whose attitude is the same one
// turned into Earth-fixed axes by the local basis [east | up | south]. Every point of the sphere
// lies below the local horizon, so the globe fills exactly the lower half of the view by itself;
// ground within ~700 km fades out (it would only smear along the horizon), which leaves a few
// degrees of sky below the horizon line. From inside, the far side shows from underneath,
// mirror-image, as glass would; the names are HTML on top, the right way round.
//
// The globe's look follows What's Across's satellite mode: NASA Blue Marble imagery with light
// coastlines and borders on top, and a blue atmosphere glow. Seen from inside, the glow is where
// the line of sight meets the surface at a grazing angle (the inside-out version of the limb), so
// it builds towards the edge of the view. The outer and inner core glow faintly orange in the
// middle of the glass Earth, as rings when you look steeply down.
//
// Without a compass (desktops, refused motion permission) the view is dragged; wheel or pinch
// zooms. window.__TTE is a test hook.
import * as THREE from './lib/three.module.js';
import * as E from './earth.js';
import * as G from './geo.js';
import * as Q from './quakes.js';
import * as SKY from './skyview.js';
import * as SAT from './sats.js';
import * as SATV from './satview.js';
import * as NEO from './neoview.js';
import * as W from './wx.js';
import * as WXV from './wxview.js';
import { dateToDays } from './guide-orbits.js';
import { geocode } from './places.js';
import { cityFor } from './cities.js';
import { dist, speed, inMiles, setUnits, regionUnits, UNITS } from './units.js';
import { paintGlobe, paintOverlay, labelPoints, OCEANS } from './texture.js';
import { OrientationSource, declination, decimalYear } from './orientation.js';

const $ = (id) => document.getElementById(id);
const DEG = Math.PI / 180;
const nf = (n) => Math.round(n).toLocaleString('en-GB');
const POINTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const point = (az) => POINTS[Math.round(az / 22.5) % 16];
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const EARTH_FROM = 2; // degrees below the horizon where the card turns from the sky to the Earth

// ---- Places: GPS, a #at= link, a searched place, or a guess from the time zone -------------------
function guessPlace() {
	let tz = '';
	try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { /* none */ }
	const c = cityFor(tz);
	return { name: c[0], lat: c[1], lon: c[2], source: 'tz' };
}
// A link can carry a place in its fragment, #at=lat,lon&name=…, which browsers never send to the
// server (a ?at= query would be, so it isn't read). Both numbers must be present and well formed:
// "#at=," or "#at=12," is no place at all, not 0,0 or 12,0.
const NUM = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;
function placeFromLink(hash = location.hash) {
	const q = new URLSearchParams(hash.replace(/^#/, '')), parts = (q.get('at') || '').split(',').map((s) => s.trim());
	if (parts.length !== 2 || !parts.every((s) => NUM.test(s))) return null;
	const lat = Number(parts[0]), lon = Number(parts[1]);
	if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
	const name = (q.get('name') || '').trim().slice(0, 60);
	// (finer than a shared link's two decimals: someone's exact spot, whose name may be their address,
	// which a link shared from here then leaves out)
	const fine = parts.some((v) => (v.split('.')[1] || '').length > 2);
	return { name: name || `${lat.toFixed(2)}, ${lon.toFixed(2)}`, lat, lon, source: 'link', fine };
}

// ---- State ---------------------------------------------------------------------------------------------
const S = {
	place: placeFromLink() || guessPlace(),
	decl: 0,
	aimMode: 'drag',              // 'drag' until the compass gives readings, then 'sensor'
	az: 0, dep: 0,                // the drag-mode view: bearing, and degrees below the horizon (negative: up)
	zoom: 1,                      // × the tangent of the half field of view
	fade: 0,                      // the globe fading in once loaded
	look: null,                   // { az, dep, fwd (scene frame), hit: {lat, lon, km, arcKm} | null }
	ready: false, nogl: false, stream: null, started: false,
	globe: true,                  // false: the globe hidden, for the full sky
	quakes: false,                // the earthquakes setting (off unless the visitor turns it on)
	sats: false,                  // the satellites setting (off unless the visitor turns it on)
	satWhich: 'all',              // 'all' the bright ones, or only the 'famous' three
	neos: false,                  // the near-Earth asteroids setting (off unless the visitor turns it on)
	wx: false,                    // the rain and storms setting (off unless the visitor turns it on)
	wxRange: 100,                 // the radar circle's range, km: 50, 100 or 200
	target: null,                 // what Find is pointing to: { kind, key, name, v (Earth-fixed, for places on Earth), d (a fixed sky direction: where a pass begins) }
};
const src = new OrientationSource();
const P = new THREE.Vector3(), East = new THREE.Vector3(), North = new THREE.Vector3(), South = new THREE.Vector3();
const qBasis = new THREE.Quaternion(), qScene = new THREE.Quaternion();

// Earth-fixed unit vector for a latitude and longitude, in the axes SphereGeometry's UVs use.
const vec = (lat, lon) => new THREE.Vector3(Math.cos(lat * DEG) * Math.cos(lon * DEG), Math.sin(lat * DEG), -Math.cos(lat * DEG) * Math.sin(lon * DEG));
const latLon = (v) => ({ lat: Math.asin(Math.max(-1, Math.min(1, v.y))) / DEG, lon: Math.atan2(-v.z, v.x) / DEG });

function setPlace(p) {
	S.place = p;
	S.decl = declination(p.lat, p.lon, decimalYear());
	const f = p.lat * DEG, l = p.lon * DEG;
	P.copy(vec(p.lat, p.lon));
	East.set(-Math.sin(l), 0, -Math.cos(l));
	North.set(-Math.sin(f) * Math.cos(l), Math.cos(f), Math.sin(f) * Math.sin(l));
	South.copy(North).negate();
	qBasis.setFromRotationMatrix(new THREE.Matrix4().makeBasis(East, P, South));
	if (uniforms) uniforms.eye.value.copy(P);
	if (anti) anti.v.copy(P).negate();
	$('placeName').textContent = p.name;
	quakeGeometry(); // each earthquake's direction, distance and wave times from here
	if (S.sats) computePasses(true); // the satellites' passes over here
	if (S.wx) wxPlaceChanged();      // the radar round here
}

// ---- Renderer -------------------------------------------------------------------------------------------
const view = $('view');
let renderer = null, uniforms = null, anti = null;
let quakeDots = null, quakeStalks = null, quakeBuf = null; // the earthquakes setting's dots and depth lines
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, 1, 0.0005, 3);
try {
	renderer = new THREE.WebGLRenderer({ canvas: view, alpha: true, antialias: true });
	renderer.setClearColor(0x000000, 0);
	renderer.autoClear = false; // two passes a frame: the sky, then the globe over it
} catch (e) { S.nogl = true; }
SKY.attach(renderer, $('labels'));
SATV.init($('labels'));
NEO.init($('labels'));
WXV.init(renderer);
WXV.initLabels($('labels'));
if (renderer) {
	// sat: the imagery (until it arrives, satMix eases 0 → 1 over a plain ocean colour);
	// overlay: the coastlines, borders and graticule, with alpha.
	uniforms = { sat: { value: null }, overlay: { value: null }, satMix: { value: 0 }, eye: { value: new THREE.Vector3() }, fade: { value: 0 }, opacity: { value: 0.95 } };
	const mat = new THREE.ShaderMaterial({
		uniforms, side: THREE.BackSide, transparent: true, depthWrite: false,
		vertexShader: `varying vec2 vUv; varying vec3 vPos;
			void main() { vUv = uv; vPos = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
		fragmentShader: `uniform sampler2D sat; uniform sampler2D overlay; uniform float satMix;
			uniform vec3 eye; uniform float fade; uniform float opacity;
			varying vec2 vUv; varying vec3 vPos;
			void main() {
				float d = distance(vPos, eye);
				vec3 base = mix(vec3(0.05, 0.16, 0.26), min(texture2D(sat, vUv).rgb * 1.25, 1.0), satMix);
				vec4 ov = texture2D(overlay, vUv);
				vec3 c = mix(base, ov.rgb, ov.a) * mix(1.0, 0.85, smoothstep(0.6, 2.0, d));
				// Atmosphere: a blue haze where the sight line grazes the surface, softer close to home
				// (just under the horizon, where it would be a glaring band across a level view).
				float graze = 1.0 - clamp(dot(normalize(vPos), normalize(vPos - eye)), 0.0, 1.0);
				c += vec3(0.30, 0.52, 1.0) * pow(graze, 3.0) * 0.75 * mix(0.3, 1.0, smoothstep(0.16, 0.5, d));
				gl_FragColor = vec4(c, fade * opacity * smoothstep(0.05, 0.16, d));
			}`,
	});
	const globe = new THREE.Mesh(new THREE.SphereGeometry(1, 192, 96), mat);
	globe.renderOrder = 0;
	scene.add(globe);
	// The core: additive fresnel shells, brightest at their rims, so the far side stays clear.
	const shell = (r, color, k, order) => {
		const m = new THREE.Mesh(new THREE.SphereGeometry(r, 96, 48), new THREE.ShaderMaterial({
			uniforms: { fade: uniforms.fade, col: { value: new THREE.Color(color) } },
			transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
			vertexShader: `varying vec3 vN; varying vec3 vV;
				void main() { vec4 w = modelMatrix * vec4(position, 1.0); vN = normalize(position); vV = normalize(cameraPosition - w.xyz);
					gl_Position = projectionMatrix * viewMatrix * w; }`,
			fragmentShader: `uniform float fade; uniform vec3 col; varying vec3 vN; varying vec3 vV;
				void main() { float r = 1.0 - abs(dot(normalize(vN), normalize(vV))); gl_FragColor = vec4(col * pow(r, 9.0) * ${k.toFixed(2)} * fade, 1.0); }`,
		}));
		m.renderOrder = order;
		scene.add(m);
	};
	shell(1 - 2891 / E.R, 0xff8a2a, 0.5, 1);   // outer core
	shell(1 - 5150 / E.R, 0xffe2a0, 0.45, 2);    // inner core
	// Earthquakes (a setting, see below): a dot at each one's true depth inside the glass, drawn over
	// the map (no depth test, like the core), a fixed size on screen by magnitude, and a thin line
	// from it up to the surface above, which is what shows the depth. Hidden until there is a list.
	quakeBuf = { pos: new Float32Array(Q.MAX * 3), size: new Float32Array(Q.MAX), age: new Float32Array(Q.MAX), line: new Float32Array(Q.MAX * 6) };
	const dotGeo = new THREE.BufferGeometry();
	dotGeo.setAttribute('position', new THREE.BufferAttribute(quakeBuf.pos, 3));
	dotGeo.setAttribute('size', new THREE.BufferAttribute(quakeBuf.size, 1));
	dotGeo.setAttribute('age', new THREE.BufferAttribute(quakeBuf.age, 1));
	dotGeo.setDrawRange(0, 0);
	quakeDots = new THREE.Points(dotGeo, new THREE.ShaderMaterial({
		uniforms: { fade: uniforms.fade, pr: { value: 1 }, pulse: { value: 0 } },
		transparent: true, depthWrite: false, depthTest: false,
		// age: 0 = now … 1 = a week old. One from the last hour (age < 1/168) swells and shrinks.
		vertexShader: `attribute float size; attribute float age; uniform float pr; uniform float pulse; varying float vAge;
			void main() { vAge = age; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
				gl_PointSize = size * pr * (1.0 + (1.0 - step(0.006, age)) * 0.35 * pulse); }`,
		// A red ring with a pale centre; as bright as it gets for a day, then dimmer with age.
		fragmentShader: `uniform float fade; varying float vAge;
			void main() {
				float r = length(gl_PointCoord - 0.5) * 2.0;
				if (r > 1.0) discard;
				float recent = 1.0 - smoothstep(0.14, 1.0, vAge);
				float ring = smoothstep(0.55, 0.72, r) * (1.0 - smoothstep(0.86, 1.0, r));
				float core = 1.0 - smoothstep(0.18, 0.5, r);
				vec3 col = mix(vec3(1.0, 0.33, 0.27), vec3(1.0, 0.92, 0.82), core);
				float a = max(ring, core) * mix(0.5, 1.0, recent) + 0.16 * (1.0 - smoothstep(0.5, 1.0, r));
				gl_FragColor = vec4(col, a * fade);
			}`,
	}));
	const lineGeo = new THREE.BufferGeometry();
	lineGeo.setAttribute('position', new THREE.BufferAttribute(quakeBuf.line, 3));
	lineGeo.setDrawRange(0, 0);
	quakeStalks = new THREE.LineSegments(lineGeo, new THREE.LineBasicMaterial({ color: 0xff6a5a, transparent: true, opacity: 0.5, depthWrite: false, depthTest: false }));
	for (const [o, order] of [[quakeStalks, 3], [quakeDots, 4]]) { o.renderOrder = order; o.frustumCulled = false; o.visible = false; scene.add(o); }
}

function resize() {
	const w = innerWidth, h = innerHeight;
	if (renderer) { renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2)); renderer.setSize(w, h, false); SKY.setPixelRatio(renderer.getPixelRatio()); SATV.setPixelRatio(renderer.getPixelRatio()); NEO.setPixelRatio(renderer.getPixelRatio()); quakeDots.material.uniforms.pr.value = renderer.getPixelRatio(); WXV.resize(w, h); }
	camera.aspect = w / h;
	setFov();
}
// A phone camera sees about 67° along its long side; the view matches that, times the zoom.
function setFov() {
	const w = innerWidth, h = innerHeight, half = 33.5 * DEG, t = Math.tan(half) * S.zoom;
	camera.fov = 2 * Math.atan(h >= w ? t : t * h / w) / DEG;
	camera.updateProjectionMatrix();
}
addEventListener('resize', resize);

// ---- Toasts --------------------------------------------------------------------------------------------
const toastQ = [];
let toastBusy = false;
// ms: how long a message stays, for the longer ones (otherwise 3.2 s, or 2 s with more waiting).
function toast(msg, ms) { toastQ.push({ msg, ms }); if (!toastBusy) nextToast(); }
function nextToast() {
	const t = $('toast'), item = toastQ.shift();
	if (!item) { toastBusy = false; t.classList.remove('show'); return; }
	toastBusy = true;
	t.textContent = item.msg;
	t.classList.add('show');
	setTimeout(() => { t.classList.remove('show'); setTimeout(nextToast, 300); }, item.ms || (toastQ.length ? 2000 : 3200));
}

// ---- Looking: the phone, or dragging ----------------------------------------------------------------------
// One attitude, qScene, drives both cameras: the sky's at the origin of the local frame, and the
// globe's at P, turned into Earth-fixed axes by qBasis.
const euler = new THREE.Euler(0, 0, 0, 'YXZ'), fwd = new THREE.Vector3();
function updateCamera() {
	if (S.aimMode === 'sensor') {
		const q = src.getCameraQuat(S.decl);
		if (q) qScene.set(q[0], q[1], q[2], q[3]);
	} else {
		euler.set(-S.dep * DEG, -S.az * DEG, 0, 'YXZ');
		qScene.setFromEuler(euler);
	}
	camera.position.copy(P);
	camera.quaternion.multiplyQuaternions(qBasis, qScene);
	camera.updateMatrixWorld(true);
	SKY.setView(qScene, camera.fov, camera.aspect, !!S.stream);
	fwd.set(0, 0, -1).applyQuaternion(camera.quaternion);
	const up = fwd.dot(P), az = (Math.atan2(fwd.dot(East), fwd.dot(North)) / DEG + 360) % 360, dep = -Math.asin(Math.max(-1, Math.min(1, up))) / DEG;
	let hit = null;
	if (up < -0.01) { // the line of sight meets the far side at P + t·fwd, t = −2·(P·fwd)
		const t = -2 * up, X = fwd.clone().multiplyScalar(t).add(P), ll = latLon(X);
		hit = { ...ll, km: t * E.R, arcKm: 2 * dep * DEG * E.R };
	}
	S.look = { az, dep, fwd: new THREE.Vector3(0, 0, -1).applyQuaternion(qScene), hit };
}
{
	// Drag the globe (grab and move), wheel or pinch to zoom.
	const ptrs = new Map();
	let pinch0 = null;
	view.addEventListener('pointerdown', (e) => {
		ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY });
		if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch0 = { d: Math.hypot(a.x - b.x, a.y - b.y), zoom: S.zoom }; }
	});
	addEventListener('pointermove', (e) => {
		const p = ptrs.get(e.pointerId);
		if (!p) return;
		if (ptrs.size === 2 && pinch0) {
			p.x = e.clientX; p.y = e.clientY;
			const [a, b] = [...ptrs.values()];
			setZoom(pinch0.zoom * pinch0.d / Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)));
			return;
		}
		const k = camera.fov / innerHeight; // degrees per pixel, so the view follows the finger
		// A real drag (not a tap) while the compass is aiming takes over by hand from where it points.
		if (S.aimMode === 'sensor' && ptrs.size === 1 && Math.hypot(e.clientX - p.x0, e.clientY - p.y0) > 12) chooseDrag();
		if (S.aimMode === 'drag') {
			aimAnim = null;
			S.az = ((S.az - (e.clientX - p.x) * k) % 360 + 360) % 360;
			S.dep = Math.min(90, Math.max(-90, S.dep - (e.clientY - p.y) * k));
		}
		p.x = e.clientX; p.y = e.clientY;
	});
	const end = (e) => { ptrs.delete(e.pointerId); if (ptrs.size < 2) pinch0 = null; };
	addEventListener('pointerup', end); addEventListener('pointercancel', end);
	view.addEventListener('wheel', (e) => { e.preventDefault(); setZoom(S.zoom * Math.exp(e.deltaY * 0.0012)); }, { passive: false });
	addEventListener('keydown', (e) => {
		// Not while typing, nor while a dialog is open: there the arrow keys scroll and move focus.
		if (e.target.closest('input, select, textarea, dialog') || document.querySelector('dialog[open]')) return;
		const k = { ArrowLeft: [-3, 0], ArrowRight: [3, 0], ArrowUp: [0, -3], ArrowDown: [0, 3] }[e.key];
		if (!k) return;
		if (S.aimMode === 'sensor') chooseDrag();
		aimAnim = null;
		S.az = ((S.az + k[0]) % 360 + 360) % 360; S.dep = Math.min(90, Math.max(-90, S.dep + k[1]));
		e.preventDefault();
	});
}
function setZoom(z) { S.zoom = Math.min(1.5, Math.max(0.2, z)); setFov(); }

// ---- Sensors, camera, location (all asked for inside the Start tap) ------------------------------------
// Aiming: the compass, or dragging. The compass takes over once it gives readings. Dragging the
// view, the arrow keys or the button under the top bar switch to dragging from wherever the view
// points, and the button switches back. Silence alone never switches (2026-10-30): the orientation
// events carry no promise of a heartbeat while the phone is still, so a gap in readings may be a
// phone held steady, not a broken compass. Compass mode then just keeps the last heading, and if the
// readings really have stopped, a drag takes over by hand. Readings are timestamped here, from the
// same events orientation.js listens to (so its shared copy stays as orrery.live has it), for the
// test hook's compassLive.
const STALE = 3000;
let lastReading = -1e9, userDrag = false;
// Only readings the compass can use count: all three angles, and either an absolute reading
// (Android) or an iPhone compass heading. A relative stream that carries on, or null readings,
// don't keep compass mode alive.
const reading = (e) => {
	if (Number.isFinite(e.alpha) && Number.isFinite(e.beta) && Number.isFinite(e.gamma) && (e.absolute === true || Number.isFinite(e.webkitCompassHeading))) lastReading = performance.now();
};
addEventListener('deviceorientation', reading);
addEventListener('deviceorientationabsolute', reading);
// A page coming back from the background gets a moment for the readings to restart.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') lastReading = Math.max(lastReading, performance.now()); });
const compassLive = () => src.status === 'ok' && performance.now() - lastReading < STALE;
function toDrag() {
	if (S.aimMode !== 'drag' && S.look) { S.az = S.look.az; S.dep = Math.max(-90, Math.min(90, S.look.dep)); } // keep looking where the phone pointed
	S.aimMode = 'drag';
	modeUi();
}
function toCompass() { S.aimMode = 'sensor'; aimAnim = null; userDrag = false; modeUi(); }
function chooseDrag() {
	if (S.aimMode !== 'sensor') return;
	userDrag = true;
	toDrag();
	toast('Dragging now: tap “Use compass” to follow the phone again');
}
function modeUi() {
	const b = $('modeBtn');
	b.hidden = src.status !== 'ok'; // only on a phone whose compass has worked
	b.textContent = S.aimMode === 'sensor' ? 'Drag instead' : 'Use compass';
	b.classList.toggle('lit', S.aimMode !== 'sensor'); // "Use compass" stands out (tte.css)
}
// "Use compass" works whenever the compass has worked, even with no reading in the last moments
// (the phone may be still): the view follows the next one.
$('modeBtn').addEventListener('click', () => {
	if (S.aimMode === 'sensor') chooseDrag();
	else if (src.status === 'ok') toCompass();
	else toast('The compass isn’t giving readings: keep dragging');
});
src.onstatus = (st) => {
	if (st === 'ok' && S.aimMode !== 'sensor' && !userDrag) { toCompass(); toast('Point your phone up at the sky, or down at the ground'); }
	if ((st === 'unsupported' || st === 'denied' || st === 'relative-only') && S.started) toast(st === 'denied' ? 'Motion sensors are off for this site: drag the view instead' : 'No compass here: drag the view to look around');
	modeUi();
};
// The camera. Only one request can be in flight (camPending, with the Cam button disabled), and
// each request carries a token: stopCamera() bumps it, so a stream that arrives after the visitor
// has turned the camera off (or after a newer request) is stopped at once rather than left
// running unreachable. A track that ends by itself (another app takes the camera, the OS
// revokes it) turns the camera off here too. Capture only stops when every track is stopped.
let camToken = 0, camPending = false;
function camUi(on) {
	$('cam').classList.toggle('on', on);
	$('camBtn').setAttribute('aria-pressed', String(on));
	$('camBtn').disabled = camPending;
}
async function startCamera() {
	if (S.stream || camPending) return;
	if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { toast('No camera available: showing the plain view'); return; }
	const token = ++camToken;
	camPending = true; camUi(false);
	try {
		const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
		if (token !== camToken) { stream.getTracks().forEach((t) => t.stop()); return; } // stopped meanwhile
		S.stream = stream;
		for (const t of stream.getTracks()) t.addEventListener('ended', () => { if (S.stream === stream) { stopCamera(); toast('The camera was turned off'); } });
		const v = $('cam');
		v.srcObject = stream;
		camPending = false; camUi(true);
		await v.play().catch(() => {});
	} catch (e) {
		if (token !== camToken) return;
		toast('Camera unavailable or blocked: showing the plain view');
	} finally {
		if (token === camToken && camPending) { camPending = false; camUi(!!S.stream); }
	}
}
function stopCamera() {
	camToken++; // any request still in flight is now stale
	camPending = false;
	const s = S.stream;
	S.stream = null;
	if (s) s.getTracks().forEach((t) => t.stop());
	const v = $('cam');
	v.pause();
	v.srcObject = null;
	camUi(false);
}
addEventListener('pagehide', stopCamera);

// Location. Each request gets a generation number, and choosing a place (a city, or a #at= link)
// moves the generation on, so a GPS fix that arrives later can't override the visitor's choice.
let locGen = 0;
function choosePlace(p) { locGen++; setPlace(p); }
// A copy added to an iPhone or iPad Home Screen follows Location Services › System Services ›
// In-App Web Browsing, not Safari's setting, and only reads it when the app starts (as on
// whatsacross.com and weathermodels.app).
const IOS_APP = (/iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1))
	&& (navigator.standalone === true || matchMedia('(display-mode: standalone)').matches);
function askLocation(quiet) {
	if (!navigator.geolocation) { if (!quiet) toast('Location is not available here: search for a place instead'); return; }
	const gen = ++locGen;
	navigator.geolocation.getCurrentPosition((pos) => {
		if (gen !== locGen) return;
		const lat = Math.round(pos.coords.latitude * 100) / 100, lon = Math.round(pos.coords.longitude * 100) / 100;
		setPlace({ name: 'Your location', lat, lon, source: 'gps' });
	}, (err) => {
		if (gen !== locGen || quiet) return;
		if (IOS_APP && (err.code === 1 || err.code === 2)) toast(`Location is blocked. For an app on the Home Screen, switch on Settings › Privacy & Security › Location Services › System Services › In-App Web Browsing, then close this app fully and open it again. Looking from ${S.place.name} meanwhile.`, 9000);
		else toast(`Couldn't get your location: looking from ${S.place.name}. Tap it to change.`);
	}, { enableHighAccuracy: false, timeout: 15000, maximumAge: 600000 });
}
addEventListener('hashchange', () => { const p = placeFromLink(); if (p) choosePlace(p); linkView = viewFromLink(); linkViewAt = 0; });
let wakeLock = null;
async function keepAwake() {
	try { if (navigator.wakeLock && document.visibilityState === 'visible') wakeLock = await navigator.wakeLock.request('screen'); } catch (e) { /* optional */ }
}
document.addEventListener('visibilitychange', () => { if (S.started && document.visibilityState === 'visible') keepAwake(); });

function start(withCamera) {
	// Everything that needs the user gesture starts before the first await.
	const orient = src.start();
	if (withCamera) startCamera();
	if (S.place.source !== 'link') askLocation(false);
	keepAwake();
	S.started = true;
	closeSheet($('intro'));
	dockUi();
	return orient;
}
$('startBtn').addEventListener('click', () => start(true));
$('startNoCam').addEventListener('click', () => start(false));
$('camBtn').addEventListener('click', () => (S.stream ? stopCamera() : startCamera()));

// ---- Sheets -------------------------------------------------------------------------------------------
// Native modal dialogs (showModal): focus moves in, stays in, and the rest of the page is inert
// until they close; Escape closes them. The intro can't be dismissed without choosing how to
// start. Focus goes back to whatever opened a dialog.
let lastFocus = null;
function openSheet(el) {
	lastFocus = document.activeElement;
	// The intro is open in the HTML (so its text shows, and paints, before this script runs), but not
	// modal: reopen it with showModal for the focus trap and the inert page behind.
	if (el.open) {
		let modal = false;
		try { modal = el.matches(':modal'); } catch (e) { /* no :modal support: reopen it */ }
		if (modal) return;
		el.close();
		lastFocus = document.activeElement;
	}
	el.showModal();
}
function closeSheet(el) { if (el.open) el.close(); }
for (const sh of document.querySelectorAll('dialog.sheet')) {
	// A click on the dialog element itself (not its contents) is a click on the backdrop.
	sh.addEventListener('click', (e) => { if (e.target === sh && sh.id !== 'intro') closeSheet(sh); });
	sh.addEventListener('close', () => { if (lastFocus && lastFocus.isConnected && lastFocus !== document.body) lastFocus.focus(); lastFocus = null; });
	const c = sh.querySelector('.close');
	if (c) c.addEventListener('click', () => closeSheet(sh));
}
$('intro').addEventListener('cancel', (e) => e.preventDefault());
$('infoBtn').addEventListener('click', () => openSheet($('about')));
$('setBtn').addEventListener('click', () => { quakeStatus(); satStatus(); neoStatus(); wxStatus(); computePasses(false); renderPasses(); openSheet($('setSheet')); });
$('placeBtn').addEventListener('click', () => openSheet($('placeSheet')));
$('gpsBtn').addEventListener('click', () => { askLocation(false); closeSheet($('placeSheet')); });
$('findBtn').addEventListener('click', () => { findIndex = null; openSheet($('findSheet')); $('findInput').select(); });

// Results for both search sheets: a button per result, with its name and a grey line under it.
function resultList(box, items, pick) {
	box.replaceChildren(...items.map((it) => {
		const b = document.createElement('button');
		b.type = 'button';
		b.className = 'res';
		const n = document.createElement('span'), w = document.createElement('span');
		n.className = 'rn'; n.textContent = it.name;
		w.className = 'rw'; w.textContent = it.sub;
		b.append(n, w);
		b.addEventListener('click', () => pick(it));
		return b;
	}));
}

// "Where are you looking from?": any town, city or address, looked up online (places.js), as on
// weathermodels.app. Each search takes a number, so a slow answer can't replace a newer one.
let placeSeq = 0;
$('placeForm').addEventListener('submit', async (e) => {
	e.preventDefault();
	const q = $('placeInput').value.trim();
	if (!q) return;
	const mine = ++placeSeq, status = $('placeStatus'), box = $('placeResults');
	box.replaceChildren();
	status.textContent = `Searching for “${q}”…`;
	try {
		const list = await geocode(q);
		if (mine !== placeSeq) return;
		status.textContent = list.length ? '' : `No places found for “${q}”.`;
		resultList(box, list.map((p) => ({ ...p, sub: [p.type, p.where].filter(Boolean).join(' · ') || `${p.lat.toFixed(2)}, ${p.lon.toFixed(2)}` })), (p) => {
			choosePlace({ name: p.name.slice(0, 60), lat: p.lat, lon: p.lon, source: 'search', address: !!p.address, locality: (p.locality || '').slice(0, 60) });
			closeSheet($('placeSheet'));
		});
	} catch (err) {
		if (mine !== placeSeq) return;
		status.textContent = `The search didn't work (${err.message}). Check the connection and try again.`;
	}
});

// The globe on or off (off shows the full sky: below the horizon the dark sky beyond the far side
// of the Earth, with its stars and names), Night mode, and the settings: rain and storms (with the
// radar circle's range), earthquakes, satellites and near-Earth asteroids, and the units.
// Remembered in this browser only.
const PREFS = 'lud-prefs-v1';
// Each field is kept only if it is a boolean (satWhich and units: one of their two words); anything else stored
// under the key (true, 1, "text", [], a field of the wrong type) is ignored.
let prefs = {};
try {
	const raw = JSON.parse(localStorage.getItem(PREFS) || '{}');
	if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
		if (typeof raw.globe === 'boolean') prefs.globe = raw.globe;
		if (typeof raw.night === 'boolean') prefs.night = raw.night;
		if (typeof raw.quakes === 'boolean') prefs.quakes = raw.quakes;
		if (typeof raw.sats === 'boolean') prefs.sats = raw.sats;
		if (raw.satWhich === 'all' || raw.satWhich === 'famous') prefs.satWhich = raw.satWhich;
		if (typeof raw.neos === 'boolean') prefs.neos = raw.neos;
		if (typeof raw.wx === 'boolean') prefs.wx = raw.wx;
		if ([50, 100, 200].includes(raw.wxRange)) prefs.wxRange = raw.wxRange;
		if (UNITS.includes(raw.units)) prefs.units = raw.units;
	}
} catch (e) { prefs = {}; }
function savePrefs() { try { localStorage.setItem(PREFS, JSON.stringify(prefs)); } catch (e) { /* private mode: not kept */ } }
// The units (units.js): the browser's region's, until they are chosen in the settings. The card and the
// names in the sky are written afresh all the time; what isn't is written again here.
setUnits(prefs.units || regionUnits());
function chooseUnits(u) {
	if (!UNITS.includes(u)) return;
	prefs.units = u;
	savePrefs();
	setUnits(u);
	unitsUi();
	quakeStatus(); wxStatus();
	WX.scopeKey = '';
	findIndex = null;
	if (S.target && S.target.cell) { S.target.name = wxName(S.target.cell); $('targetName').textContent = S.target.name; }
}
function unitsUi() { for (const r of document.querySelectorAll('input[name="units"]')) r.checked = r.value === (inMiles() ? 'mi' : 'km'); }
for (const r of document.querySelectorAll('input[name="units"]')) r.addEventListener('change', () => { if (r.checked) chooseUnits(r.value); });
unitsUi();
function setGlobe(on) {
	S.globe = !!on;
	SKY.setFullSky(!S.globe);
	const b = $('globeBtn');
	b.setAttribute('aria-pressed', String(S.globe));
	b.title = S.globe ? 'Hide the Earth to see the whole sky' : 'Show the glass Earth';
	prefs.globe = S.globe;
	savePrefs();
}
$('globeBtn').addEventListener('click', () => setGlobe(!S.globe));
setGlobe(prefs.globe !== false);
// Night mode: the sky is drawn as at night whatever the time, so by day the stars, constellations
// and Milky Way show and the screen is much darker. With the camera on, the camera picture is
// dimmed (body.night #cam.on in tte.css) so the stars still show over it; nothing moves, so the
// view still lines up with the real sky.
function setNight(on) {
	S.night = !!on;
	SKY.setNight(S.night);
	document.body.classList.toggle('night', S.night);
	const b = $('nightBtn');
	b.setAttribute('aria-pressed', String(S.night));
	b.title = S.night ? 'Night mode is on: tap to show the sky as it really is now' : 'Night mode: show the night sky, even by day';
	prefs.night = S.night;
	savePrefs();
}
$('nightBtn').addEventListener('click', () => {
	setNight(!S.night);
	if (S.night && SKY.state.sunAlt > -4) toast('Night mode: the sky is drawn as at night. The stars are really hidden by daylight just now');
});
setNight(prefs.night === true);

// Find: the Sun, Moon and planets, named stars, constellations, satellites, near-Earth asteroids,
// countries and oceans, searched here on the phone as you type. Picking one aims the view at it when
// dragging; with the compass an arrow at the edge shows which way to turn. A ring marks it until the chip at the top clears it.
// Places on Earth are aimed at through the Earth, so picking one turns the globe back on.
// (accents and apostrophes don't count: “kamooalewa” finds Kamoʻoalewa)
const fold = (t) => t.normalize('NFD').replace(/[\u0300-\u036f\u02bb\u02bc\u2018\u2019'`]/g, '').toLowerCase().replace(/^the /, '').trim();
let findIndex = null, findHasEarth = false;
function buildFindIndex() {
	const items = SKY.skyItems(), seen = new Set();
	for (const l of labels) {
		if (l.kind === 'opp' || seen.has(l.text)) continue; // the oceans have several label points: the first
		seen.add(l.text);
		items.push({ kind: 'earth', key: l.text, name: l.text, sub: l.kind === 'sea' ? 'ocean' : 'country or territory', v: l.v, rank: 2 });
	}
	// With the earthquakes setting on: each one, strongest first, found by "earthquake" or its place.
	const now = Date.now();
	for (const q of quakes) items.push({ kind: 'earth', key: 'quake:' + q.id, name: quakeName(q), sub: `${cap(quakePlace(q))} · ${Q.ago(now - q.time)}`, v: q.v, rank: 3 + (10 - q.mag) / 10, place: q.place });
	items.push(...satFindItems());
	items.push(...neoFindItems());
	items.push(...wxFindItems());
	for (const it of items) { it.f = fold(it.name); it.fa = it.also ? fold(it.also) : ''; it.fp = it.place ? fold(it.place) : ''; }
	findHasEarth = labels.length > 0;
	return items;
}
function findMatches(q) {
	const f = fold(q);
	if (!f) return [];
	if (!findIndex || (!findHasEarth && labels.length)) findIndex = buildFindIndex();
	const scored = [];
	for (const it of findIndex) {
		const sc = it.f === f || it.fa === f ? 0 : it.f.startsWith(f) ? 1 : it.f.split(/[\s-]+/).some((w) => w.startsWith(f)) ? 2 : it.f.includes(f) ? 3 : it.fp && it.fp.includes(f) ? 4 : -1;
		if (sc >= 0) scored.push([sc, it]);
	}
	scored.sort((a, b) => a[0] - b[0] || a[1].rank - b[1].rank || a[1].name.length - b[1].name.length);
	return scored.slice(0, 12).map((x) => x[1]);
}
function showFind() {
	const q = $('findInput').value, list = findMatches(q);
	resultList($('findResults'), list, pickTarget);
	$('findStatus').textContent = !q.trim() ? '' : list.length ? '' : `Nothing called “${q.trim()}” here.`;
}
$('findInput').addEventListener('input', showFind);
$('findForm').addEventListener('submit', (e) => { e.preventDefault(); const list = findMatches($('findInput').value); if (list.length) pickTarget(list[0]); });
$('targetChip').addEventListener('click', () => setTarget(null));

const tDir = new THREE.Vector3(), qInv = new THREE.Quaternion();
// The target's direction now, in the scene frame (unit), or null.
function targetDir() {
	const t = S.target;
	if (!t) return null;
	if (t.kind === 'sat') return SATV.dir(t.key, tDir);
	if (t.kind === 'neo') return NEO.dir(t.key, tDir);
	if (t.kind === 'dir') return tDir.copy(t.d);
	if (t.kind !== 'earth') return SKY.skyDir(t.kind, t.key, tDir);
	tDir.copy(t.v).sub(P); // through the Earth, from here
	if (tDir.lengthSq() < 1e-8) return null;
	return tDir.normalize().applyQuaternion(qInv.copy(qBasis).invert());
}
function setTarget(t) {
	S.target = t;
	SKY.setMarked(t && (t.kind === 'body' || t.kind === 'star' || t.kind === 'const') ? { kind: t.kind, key: t.key } : null);
	SATV.setMarked(t && t.kind === 'sat' ? t.key : null);
	NEO.setMarked(t && t.kind === 'neo' ? t.key : null);
	$('targetChip').hidden = !t;
	if (t) $('targetName').textContent = t.name;
}
function pickTarget(it) {
	closeSheet($('findSheet'));
	if (it.kind === 'sat') { pickSat(it); return; }
	if (it.kind === 'neo') { pickNeo(it); return; }
	if (it.kind === 'wx' || it.kind === 'wxon') { pickWx(it); return; }
	if (it.kind === 'earth' && !S.globe) setGlobe(true);
	setTarget({ kind: it.kind, key: it.key, name: it.name, v: it.v });
	const d = targetDir();
	if (!d) { toast("That's where you are"); return; }
	if (S.aimMode === 'drag') aimTowards(d);
}
// Drag mode: swing the view round to a direction, eased (at once with reduced motion).
let aimAnim = null;
function aimTowards(d) {
	const az = (Math.atan2(d.x, -d.z) / DEG + 360) % 360, dep = -Math.asin(Math.max(-1, Math.min(1, d.y))) / DEG;
	if (matchMedia('(prefers-reduced-motion: reduce)').matches) { S.az = az; S.dep = dep; aimAnim = null; return; }
	const from = { az: S.az, dep: S.dep }, dAz = ((az - from.az + 540) % 360) - 180, t0 = performance.now();
	aimAnim = (now) => {
		const k = Math.min(1, (now - t0) / 700), e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
		S.az = (from.az + dAz * e + 360) % 360;
		S.dep = from.dep + (dep - from.dep) * e;
		if (k >= 1) aimAnim = null;
	};
}
// ---- Share this view ---------------------------------------------------------------------------------------
// A link to the place and to what the view is on: what Find picked, else what the card names (a Sun,
// Moon or planet, a bright star or the constellation, or the place through the Earth), as see=, with
// its direction (az, dep). Opened, a view through the Earth faces that direction exactly when dragging
// (from the same place the far side never moves); anything in the sky is picked as Find would pick it,
// since it moves: the view swings round to where it is when the link is opened, or with the compass an
// arrow shows which way to turn. The place is rounded to 0.01° (about 1 km); a GPS position goes
// without a name, a searched street address by its suburb or town, and a place from a link finer than
// that without its name, so a shared link never gives away where someone is. The phone's own share
// sheet where there is one, else the link is copied.
function viewSubject() {
	const L = S.look;
	if (S.target) return { name: S.target.cell ? `${S.target.cell.name}, ${nf(S.target.cell.km)} km ${point(S.target.cell.az)}` : S.target.name, earth: S.target.kind === 'earth', d: targetDir() };
	if (!L) return { name: '', earth: false, d: null };
	const qk = quakeAt();
	if (qk) return { name: quakeName(qk), earth: true, d: null };
	const st = satAt();
	if (st) return { name: st.name, earth: false, d: null };
	const wh = wxAt();
	if (wh) return { name: wh.cell ? wh.cell.name : cap(W.rainWord(wh.dbz)), earth: false, d: null };
	const na = neoAt();
	if (na) return { name: na.name, earth: false, d: null };
	if (S.globe && !!L.hit && L.dep >= EARTH_FROM) return { name: S.ready ? cap(G.whereIs(L.hit.lat, L.hit.lon).name) : '', earth: true, d: null };
	return { name: SKY.describe(L.fwd).name, earth: false, d: null };
}
function viewLink() {
	const p = S.place, L = S.look, f = (v) => String(+v.toFixed(2)), sub = viewSubject();
	const from = p.source === 'gps' ? '' : p.address ? p.locality || '' : p.source === 'link' && p.fine ? '' : p.name;
	const q = [`at=${f(p.lat)},${f(p.lon)}`];
	if (from) q.push(`name=${encodeURIComponent(from)}`);
	if (sub.name) q.push(`see=${encodeURIComponent(sub.name)}`);
	// (the direction of what Find picked, else of the view)
	const az = sub.d ? (Math.atan2(sub.d.x, -sub.d.z) / DEG + 360) % 360 : L ? L.az : null;
	const dep = sub.d ? -Math.asin(Math.max(-1, Math.min(1, sub.d.y))) / DEG : L ? L.dep : 0;
	if (az !== null) q.push(`az=${Math.round(az * 10) / 10 % 360}`, `dep=${Math.round(dep * 10) / 10}`);
	return { url: `${location.origin}${location.pathname}#${q.join('&')}`, see: sub.name, earth: sub.earth, from };
}
$('viewLinkBtn').addEventListener('click', async () => {
	const { url, see, earth, from } = viewLink();
	const text = !see ? 'Look Up and Down' : earth ? `${see}, straight through the Earth${from ? ` from ${from}` : ''}` : `${see}${from ? `, seen from ${from}` : ' in the sky'}`;
	if (navigator.share) {
		try { await navigator.share({ title: 'Look Up and Down', text, url }); return; }
		catch (e) { if (e && e.name === 'AbortError') return; } // (cancelled: nothing more)
	}
	try { await navigator.clipboard.writeText(url); toast(see ? `Link copied: it opens on ${see}` : 'Link copied'); }
	catch (e) { toast(url, 15000); } // (no clipboard: shown, to copy by hand)
});
// A shared view: see= (60 characters at most, without hidden or reordering characters) and the direction.
function viewFromLink(hash = location.hash) {
	const q = new URLSearchParams(hash.replace(/^#/, ''));
	const see = (q.get('see') || '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').trim().slice(0, 60);
	const num = (k, lo, hi) => { const v = (q.get(k) || '').trim(); return NUM.test(v) && +v >= lo && +v <= hi ? +v : null; };
	const az = num('az', 0, 360), dep = num('dep', -90, 90);
	return see || az !== null ? { see, az: az === null ? null : az % 360, dep: dep === null ? 0 : dep } : null;
}
let linkView = viewFromLink(), linkViewAt = 0;
// The far side in a direction from here (degrees; dep > 0, down), in Earth-fixed axes: as in
// updateCamera, the line of sight meets it at P + t·w, t = −2·(P·w).
const lookDir = (az, dep) => new THREE.Vector3(Math.cos(dep * DEG) * Math.sin(az * DEG), -Math.sin(dep * DEG), -Math.cos(dep * DEG) * Math.cos(az * DEG)).applyQuaternion(qBasis);
function farSide(az, dep) {
	const w = lookDir(az, dep);
	return w.multiplyScalar(-2 * w.dot(P)).add(P);
}
// Once started (the countries' names may take a moment: up to 10 s for them).
function applyLinkView(now) {
	if (!linkView || !S.started) return;
	if (!linkViewAt) linkViewAt = now;
	const { see, az, dep } = linkView, drag = S.aimMode === 'drag';
	let hit = null;
	if (see) {
		const f = fold(see);
		hit = findMatches(see).find((it) => it.f === f || it.fa === f) || null;
		if (!hit && !labels.length && now - linkViewAt < 10000) return;
	}
	// A link to an earthquake ("Earthquake M 6.1"). With the setting on here, it is that earthquake if
	// it is still on the list: the one of that name within 5° of the link's direction (several can
	// share a magnitude), once the list has arrived. With it off, the direction still shows the way,
	// and a toast says how to see the earthquakes themselves.
	const quakeLink = /^Earthquake M \d/.test(see);
	if (quakeLink && S.quakes && quakeBusy && now - linkViewAt < 10000) return;
	linkView = null;
	if (quakeLink && S.quakes && az !== null) {
		const f = fold(see), w = lookDir(az, dep);
		let best = null, ba = 5 * DEG;
		for (const q of quakes) if (q.dir && fold(quakeName(q)) === f) { const a = q.dir.angleTo(w); if (a < ba) { ba = a; best = q; } }
		if (best) { pickTarget({ kind: 'earth', key: 'quake:' + best.id, name: quakeName(best), v: best.v }); return; }
	}
	if (quakeLink && !S.quakes) toast('This link points at an earthquake. To see them, tap ⚙ and tick “Earthquakes”', 8000);
	// Through the Earth: that exact spot on the far side, as a target named from the link (so with the
	// compass, which a phone may only switch to in a moment, the arrow shows the way; seas, which Find
	// doesn't list, work the same); faced at once when dragging.
	if (az !== null && dep >= EARTH_FROM && (!hit || hit.kind === 'earth')) {
		if (!S.globe) setGlobe(true);
		setTarget({ kind: 'earth', key: see, name: see || 'The view from the link', v: farSide(az, dep) });
		if (drag) { aimAnim = null; S.az = az; S.dep = dep; }
		return;
	}
	if (hit) { pickTarget(hit); return; }
	if (az === null) return;
	if (drag) { aimAnim = null; S.az = az; S.dep = dep; }
	else toast(`The link looks ${Math.round(az)}° ${point(az)}, ${Math.round(Math.abs(dep))}° ${dep >= 0 ? 'down' : 'up'}`, 9000);
}

// The ring on the target when it's on screen, or an arrow at the edge pointing the way to turn.
const _t = new THREE.Vector3(), qCam = new THREE.Quaternion();
function placeTarget() {
	const mk = $('targetMark'), ar = $('targetArrow'), d = targetDir();
	if (!d) { mk.hidden = ar.hidden = true; return; }
	_t.copy(d).multiplyScalar(SKY.R * 0.9).project(SKY.camera);
	const behind = _t.z > 1, x = _t.x, y = _t.y;
	if (!behind && Math.abs(x) < 0.92 && Math.abs(y) < 0.88) {
		const px = (x + 1) / 2 * innerWidth, py = (1 - y) / 2 * innerHeight;
		mk.hidden = false; ar.hidden = true;
		mk.style.transform = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px)`;
		SKY.claim(px, py, 44, 44);
		return;
	}
	// Off screen: the way to turn is the target's direction in the camera's own frame (x right,
	// y up), not its projected point, which far off-axis is stretched and behind is mirrored. The
	// arrow goes where a line from the middle of the screen that way leaves a box inset from the
	// edges and the top bar, stopping short of the card if it would end on it, so its angle holds.
	const c = _t.copy(d).applyQuaternion(qCam.copy(SKY.camera.quaternion).invert());
	let ux = c.x, uy = -c.y;
	const n = Math.hypot(ux, uy);
	if (n < 1e-6) { ux = 0; uy = 1; } else { ux /= n; uy /= n; } // straight behind: point down
	const cx = innerWidth / 2, cy = innerHeight / 2;
	const hud = $('hudTop').getBoundingClientRect(), card = $('card').getBoundingClientRect();
	const top = Math.min(cy - 20, hud.bottom + 30), bottom = innerHeight - 40;
	let t = Infinity;
	if (ux > 0) t = Math.min(t, (innerWidth - 56 - cx) / ux);
	if (ux < 0) t = Math.min(t, (56 - cx) / ux);
	if (uy > 0) t = Math.min(t, (bottom - cy) / uy);
	if (uy < 0) t = Math.min(t, (top - cy) / uy);
	let px = cx + ux * t, py = cy + uy * t;
	if (uy > 0 && py > card.top - 34 && px > card.left - 50 && px < card.right + 50 && card.top - 34 > cy + 20) {
		t = (card.top - 34 - cy) / uy;
		px = cx + ux * t; py = cy + uy * t;
	}
	mk.hidden = true; ar.hidden = false;
	ar.style.transform = `translate(${px.toFixed(0)}px, ${py.toFixed(0)}px)`;
	$('targetArrowHead').style.transform = `rotate(${(Math.atan2(uy, ux) / DEG + 90).toFixed(1)}deg)`;
	$('targetArrowName').textContent = S.target.name;
	SKY.claim(px, py, 90, 60);
}

// ---- The world: texture, place lookup, labels -------------------------------------------------------------
// Memory. The imagery is NASA Blue Marble 4096×2048 everywhere (about 32 MiB decoded, plus its
// GPU copy and mipmaps); the 8192 version (128 MiB decoded) is no longer used. The line overlay
// is a 4096-wide canvas on desktops and 2048 on phones, tablets (iPadOS reports itself as a Mac,
// so touch points give it away) and devices with 4 GB or less. Each decode or canvas that fails
// to allocate is retried smaller. Once three.js has uploaded a texture (its onUpdate callback,
// which runs after the upload and mipmaps), the decoded bitmap is closed, as three.js leaves
// ImageBitmap.close() to the app, and the overlay canvas is shrunk to nothing. Neither can be
// re-uploaded after that, so a lost-and-restored WebGL context rebuilds both from scratch.
const UA = navigator.userAgent;
const MOBILE = /Mobi|Android|iPhone|iPad|iPod/i.test(UA) || (/Macintosh/.test(UA) && navigator.maxTouchPoints > 1) || matchMedia('(pointer: coarse)').matches;
const LOW_MEM = !!(navigator.deviceMemory && navigator.deviceMemory <= 4);
const MAX_TEX = renderer ? renderer.capabilities.maxTextureSize : 0;
const sizes = (first) => [first, 2048, 1024].filter((w, i, a) => w <= Math.max(first, 1024) && a.indexOf(w) === i);
S.tex = { overlay: 0, sat: 0, satClosed: false, builds: 0 };
const getTopo = () => fetch('data/countries-10m.json').then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });

async function loadSatellite() {
	const resp = await fetch('data/bm-4096.jpg');
	if (!resp.ok) throw new Error(resp.status);
	const blob = await resp.blob();
	let bitmap = null;
	for (const w of sizes(Math.min(4096, MAX_TEX))) {
		try {
			// Decoded with createImageBitmap (an <img> from a blob: URL would need a wider CSP),
			// flipped at decode because three.js ignores flipY for bitmaps.
			bitmap = await createImageBitmap(blob, w >= 4096 ? { imageOrientation: 'flipY' } : { imageOrientation: 'flipY', resizeWidth: w, resizeHeight: w / 2, resizeQuality: 'high' });
			break;
		} catch (e) { /* too big for this device: try smaller */ }
	}
	if (!bitmap) throw new Error('could not decode the imagery');
	const tex = new THREE.Texture(bitmap);
	tex.flipY = false; // colours pass through untouched, like the canvas textures
	tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
	tex.onUpdate = () => { bitmap.close(); S.tex.satClosed = true; };
	tex.needsUpdate = true;
	setTex('sat', tex);
	S.tex.sat = bitmap.width;
	S.satTarget = 1;
}
function canvasTexture(paint, first) {
	for (const w of sizes(Math.min(first, MAX_TEX))) {
		let cv = null;
		try { cv = paint(w); } catch (e) { continue; } // canvas too big for this device: try smaller
		const tex = new THREE.CanvasTexture(cv);
		tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
		tex.onUpdate = () => { cv.width = cv.height = 0; }; // on the GPU now: free the canvas
		return { tex, w };
	}
	return null;
}
function setTex(name, tex) {
	const old = uniforms[name].value;
	uniforms[name].value = tex;
	if (old && old !== tex) old.dispose();
}
async function buildTextures(topoP) {
	S.tex.builds++;
	const sat = loadSatellite(); // the download starts at once, alongside the map data
	// The Milky Way (the same 4k picture as the night sky's, decoded and freed the same way).
	SKY.loadMilkyWay(sizes(Math.min(4096, MAX_TEX))).catch(() => { /* the sky works without it */ });
	const topo = await topoP;
	const ov = canvasTexture((w) => paintOverlay(topo, window.topojson, w), MOBILE || LOW_MEM ? 2048 : 4096);
	if (ov) { setTex('overlay', ov.tex); S.tex.overlay = ov.w; }
	try { await sat; } catch (e) {
		// No imagery: the coloured map stands in for it.
		const pol = canvasTexture((w) => paintGlobe(topo, window.topojson, w), 2048);
		if (pol) { setTex('sat', pol.tex); S.satTarget = 1; }
	}
}
if (renderer) {
	view.addEventListener('webglcontextlost', () => { S.satTarget = 0; uniforms.satMix.value = 0; setTex('sat', null); setTex('overlay', null); SKY.dropMilkyWay(); });
	view.addEventListener('webglcontextrestored', () => { buildTextures(getTopo()).catch(() => toast("Couldn't reload the map after a graphics reset")); });
}

// The map of the world: the country outlines behind the names, the place lookup, Find's
// countries and the line overlay. If it fails to load, the Earth card says so, with a Try again
// button (S.worldError), rather than "Loading the world…" for ever.
let labels = [];
function loadWorld() {
	S.worldError = false;
	const topoP = getTopo();
	topoP
		.then((topo) => new Promise((ok) => setTimeout(() => ok(topo), 30)))
		.then((topo) => {
			G.load(topo, window.topojson);
			// Find aims at these, so each must lie in its country by the lookup the card uses.
			labels = labelPoints(topo, window.topojson, (name, lat, lon) => G.countryAt(lat, lon) === name).map((l) => ({ text: l.name, v: vec(l.lat, l.lon), size: Math.sqrt(l.area) * DEG, kind: 'land' }));
			for (const [text, lat, lon] of OCEANS) labels.push({ text, v: vec(lat, lon), size: 1, kind: 'sea' });
			anti = { text: 'Exact opposite side', v: P.clone().negate(), size: 9, kind: 'opp' };
			findIndex = null;
			S.ready = true;
		})
		.catch(() => { S.worldError = true; toast("Couldn't load the map of the world"); });
	if (renderer) buildTextures(topoP).catch(() => {});
}
loadWorld();
$('retryBtn').addEventListener('click', () => { if (!S.ready) { loadWorld(); readouts(); } });

// ---- Earthquakes: a setting, off by default ------------------------------------------------------------------
// The last 7 days' earthquakes of magnitude 4.5 and above, from the US Geological Survey's public
// list (quakes.js), drawn inside the glass Earth where they happened: a dot at the true depth with
// a thin line up to the surface above it. Bigger dots are stronger, brighter ones more recent, and
// one from the last hour pulses. The card names the one under the reticle, with how long its waves
// took to reach the place the view is from; Find lists them, strongest first.
//
// With the setting off, nothing is asked of the USGS at all. While it is on, the list is fetched
// again every 5 minutes (the USGS asks for no more than once a minute), and only while the page is
// showing. A list that fails to arrive leaves the last good one in place, but never past its 7 days:
// whenever the dots are redrawn (at least once a minute), any earthquake now more than 7 days old is
// dropped (Q.recent), and the status line gives the time of the last update that did arrive. The
// setting lives in the settings sheet (⚙) and is remembered with the other preferences.
const QUAKE_EVERY = 5 * 60000;
let quakes = [], quakesAt = 0, quakeError = false, quakeBusy = false, quakeSeq = 0, quakeTimer = 0, quakeHint = false;
const quakeName = (q) => `Earthquake M ${q.mag.toFixed(1)}`;
// The USGS writes most places as "216 km SE of Lorengau, Papua New Guinea": in miles, that distance too.
const quakePlace = (q) => q.place.replace(/^(\d+) km (?=[NSEW]{1,3} of )/, (m, d) => (inMiles() ? `${dist(+d)} ` : m));
// Only the last 7 days (see above): drops the older ones, and with them anything that points at one
// (Find's list, a marked target). True when any went.
function pruneQuakes(now = Date.now()) {
	const keep = Q.recent(quakes, now);
	if (keep.length === quakes.length) return false;
	quakes = keep;
	findIndex = null;
	if (S.target && String(S.target.key).startsWith('quake:') && !quakes.some((q) => S.target.key === 'quake:' + q.id)) setTarget(null);
	return true;
}
// Where each one is (Earth-fixed: v at its depth, s on the surface above), and from here: its
// direction, the straight-line distance, the arc, and its waves' travel times. Then the dots.
function quakeGeometry() {
	const now = Date.now();
	if (pruneQuakes(now)) quakeStatus();
	quakes.forEach((q, i) => {
		if (!q.s) { q.s = vec(q.lat, q.lon); q.v = q.s.clone().multiplyScalar(1 - q.depth / E.R); q.px = Math.min(40, 9 + Math.max(0, q.mag - 4.5) * 7); }
		const d = q.v.clone().sub(P);
		q.km = d.length() * E.R;
		q.dir = d.lengthSq() > 1e-10 ? d.normalize() : null;
		q.arc = Q.arcDeg(S.place.lat, S.place.lon, q.lat, q.lon);
		q.t = Q.travel(q.arc, q.depth);
		if (!quakeBuf) return;
		q.v.toArray(quakeBuf.pos, i * 3);
		q.v.toArray(quakeBuf.line, i * 6); q.s.toArray(quakeBuf.line, i * 6 + 3);
		quakeBuf.size[i] = q.px;
		quakeBuf.age[i] = Math.min(1, Math.max(0, (now - q.time) / Q.WEEK));
	});
	if (!quakeDots) return;
	for (const o of [quakeDots, quakeStalks]) for (const a of Object.values(o.geometry.attributes)) a.needsUpdate = true;
	quakeDots.geometry.setDrawRange(0, quakes.length);
	quakeStalks.geometry.setDrawRange(0, quakes.length * 2);
}
async function loadQuakes() {
	if (quakeBusy || !S.quakes) return;
	const mine = ++quakeSeq;
	quakeBusy = true;
	quakeStatus();
	const ctl = typeof AbortController === 'function' ? new AbortController() : null, kill = ctl && setTimeout(() => ctl.abort(), 20000);
	try {
		const r = await fetch(Q.FEED, { credentials: 'omit', signal: ctl ? ctl.signal : undefined });
		if (!r.ok) throw new Error(r.status);
		const list = Q.parseFeed(await r.json());
		if (mine !== quakeSeq || !S.quakes) return; // turned off meanwhile
		quakes = list; quakesAt = Date.now(); quakeError = false;
		quakeGeometry();
		findIndex = null;
	} catch (e) {
		if (mine !== quakeSeq || !S.quakes) return;
		quakeError = true;
	} finally {
		if (kill) clearTimeout(kill);
		if (mine === quakeSeq) quakeBusy = false;
		quakeStatus();
	}
}
function setQuakes(on, byUser) {
	S.quakes = !!on;
	prefs.quakes = S.quakes;
	savePrefs();
	$('quakeOpt').checked = S.quakes;
	clearInterval(quakeTimer);
	quakeTimer = 0;
	if (S.quakes) {
		if (byUser && !S.globe) setGlobe(true); // they are inside the Earth
		loadQuakes();
		quakeTimer = setInterval(() => { if (document.visibilityState === 'visible') loadQuakes(); }, QUAKE_EVERY);
	} else {
		quakeSeq++; // a list still on its way is dropped
		quakeBusy = false; quakes = []; quakesAt = 0; quakeError = false;
		quakeGeometry();
		findIndex = null;
		if (S.target && String(S.target.key).startsWith('quake:')) setTarget(null);
	}
	quakeStatus();
}
// The line under the setting: how many, the strongest, and when the list last arrived.
function quakeStatus() {
	const el = $('quakeStatus'), now = Date.now();
	if (!S.quakes) { el.textContent = ''; return; }
	if (pruneQuakes(now)) quakeGeometry(); // (the dots too)
	const updated = `List updated ${Q.ago(now - quakesAt)}` + (quakeError ? ' (the latest update didn’t arrive: it will be tried again).' : '.');
	if (!quakes.length) {
		el.textContent = quakeBusy && !quakesAt ? 'Getting the list…'
			: quakesAt ? `None of magnitude 4.5 or more in the last 7 days. ${updated}`
			: quakeError ? 'The list didn’t arrive. Check the connection: it will be tried again in a few minutes.' : '';
		return;
	}
	const top = quakes[0];
	el.textContent = `${quakes.length} in the last 7 days. The strongest: magnitude ${top.mag.toFixed(1)}, ${quakePlace(top)}, ${Q.ago(now - top.time)}. ${updated}`;
}
$('quakeOpt').addEventListener('change', (e) => { quakeHint = e.target.checked; setQuakes(e.target.checked, true); });
// The setting is turned on inside the settings sheet, which covers the view: the hint waits for it to close.
$('setSheet').addEventListener('close', () => {
	if (quakeHint && S.quakes) toast('Earthquakes are on: point down to see them, or tap Find and type “earthquake”', 6000);
	quakeHint = false;
});
// A page coming back from the background catches up if its list has gone stale.
document.addEventListener('visibilitychange', () => { if (S.quakes && document.visibilityState === 'visible' && Date.now() - quakesAt > QUAKE_EVERY) loadQuakes(); });
// The earthquake the reticle is on: within 3° (scaled with the zoom), the nearest, with a stronger
// one winning over a weaker one right beside it. Only below the horizon, with the Earth showing.
function quakeAt() {
	const L = S.look;
	if (!S.quakes || !S.globe || !quakes.length || !L || L.dep <= 0) return null;
	const tol = 3 * camera.fov / 67;
	let best = null, bs = Infinity;
	for (const q of quakes) {
		if (!q.dir) continue;
		const a = Math.acos(Math.max(-1, Math.min(1, fwd.dot(q.dir)))) / DEG;
		if (a > tol) continue;
		const s = a / tol - 0.15 * (q.mag - 4.5);
		if (s < bs) { bs = s; best = q; }
	}
	return best;
}
// Who the waves reached: "you" for a GPS position, else the place the view is from.
const whoHere = () => (S.place.source === 'gps' ? 'you' : S.place.name.length <= 24 ? S.place.name : 'this place');
function quakeCard(q) {
	const now = Date.now(), who = whoHere();
	$('cKicker').textContent = `Earthquake · ${Q.ago(now - q.time)}`;
	$('cName').textContent = `Magnitude ${q.mag.toFixed(1)}`;
	$('cDetail').textContent = `${cap(quakePlace(q))}, ${q.depth < 1 ? 'at the surface' : `${dist(q.depth)} deep`}, ${dist(q.km)} from ${who} in a straight line. ${Q.waves(q.t, (now - q.time) / 1000, who)}`.trim();
}
setQuakes(prefs.quakes === true, false);

// ---- Satellites: a setting, off by default -------------------------------------------------------------------
// CelesTrak's bright satellites: the ISS, China's Tiangong, Hubble and about 150 more, with old rocket
// stages (sats.js does the sums, satview.js draws them). They come from this site's own copy,
// /live/satellites.json, which an AWS Lambda refreshes from CelesTrak every 2 hours, so turning the
// setting on asks nothing of anyone else and sends nothing. The orbits are fetched when it is turned
// on and again every 30 minutes while the page is showing; offline, the service worker hands back the
// last copy, and orbits more than two weeks old are left out (sats.js). Positions are worked out on
// the phone: the ISS, Tiangong and Hubble every frame, the rest five times a second.
//
// With the Earth hidden, the ones below the horizon show too, under your feet, and the card says what
// they are over. The settings sheet lists when the three famous ones can next be seen from the place
// the view is from (in sunlight, at least 10° up, with the Sun 6° down), worked out one satellite at a
// time between frames; a toast gives a two-minute warning of each.
const SAT_EVERY = 30 * 60000;
let satList = [], satFetched = NaN, satAt0 = 0, satError = '', satBusy = false, satSeq = 0, satTimer = 0, satHint = false, satPending = false;
let satObs = null, satObsPlace = null;
let passes = [], passFor = null, passAt = 0, passBusy = false, passToken = 0;
const passWarned = new Set();
const DIR8 = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const dir8 = (az) => DIR8[Math.round(az / 45) % 8];
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const hm = (t) => clock.format(t);
const theName = (n) => (n === 'ISS' ? 'The ISS' : n);
// "Tonight", "Tomorrow morning", "Saturday evening": a pass is always around dusk or dawn.
function whenWord(t, now = Date.now()) {
	const a = new Date(t), b = new Date(now), am = a.getHours() < 12;
	const days = Math.round((new Date(a.getFullYear(), a.getMonth(), a.getDate()) - new Date(b.getFullYear(), b.getMonth(), b.getDate())) / 864e5);
	if (days <= 0) return am ? 'This morning' : 'Tonight';
	if (days === 1) return am ? 'Tomorrow morning' : 'Tomorrow evening';
	return `${a.toLocaleDateString(undefined, { weekday: 'long' })} ${am ? 'morning' : 'evening'}`;
}
// The place the view is from, for satellite.js (kept until the place changes).
function satObserver() {
	if (satObsPlace !== S.place) { satObsPlace = S.place; satObs = SAT.observer(S.place.lat, S.place.lon, 0); }
	return satObs;
}
async function loadSats() {
	if (satBusy || !S.sats) return;
	const mine = ++satSeq;
	satBusy = true;
	satStatus();
	const ctl = typeof AbortController === 'function' ? new AbortController() : null, kill = ctl && setTimeout(() => ctl.abort(), 20000);
	try {
		const r = await fetch(SAT.FEED, { cache: 'no-cache', credentials: 'omit', signal: ctl ? ctl.signal : undefined });
		if (!r.ok) throw new Error(r.status);
		const { fetched, list } = SAT.parse(await r.json());
		if (mine !== satSeq || !S.sats) return; // turned off meanwhile
		if (!list.length) { satError = 'stale'; return; } // (every orbit too old: the last good list stays)
		satList = list; satFetched = fetched; satAt0 = Date.now(); satError = '';
		SATV.setList(list);
		findIndex = null;
		computePasses(true);
		if (satPending) { satPending = false; aimAtSat(); }
	} catch (e) {
		if (mine !== satSeq || !S.sats) return;
		satError = 'net';
	} finally {
		if (kill) clearTimeout(kill);
		if (mine === satSeq) satBusy = false;
		satStatus();
	}
}
function setSats(on) {
	S.sats = !!on;
	prefs.sats = S.sats;
	savePrefs();
	$('satOpt').checked = S.sats;
	$('satWhich').disabled = !S.sats;
	$('passBox').hidden = !S.sats;
	clearInterval(satTimer);
	satTimer = 0;
	if (S.sats) {
		loadSats();
		satTimer = setInterval(() => { if (document.visibilityState === 'visible') loadSats(); }, SAT_EVERY);
	} else {
		satSeq++; passToken++; // an answer or a sum still on its way is dropped
		satBusy = false; satList = []; satFetched = NaN; satAt0 = 0; satError = ''; satPending = false;
		passes = []; passFor = null; passBusy = false;
		SATV.setList([]);
		findIndex = null;
		if (S.target && S.target.kind === 'sat') setTarget(null);
	}
	satStatus();
	renderPasses();
}
function setSatWhich(w) {
	S.satWhich = w === 'famous' ? 'famous' : 'all';
	prefs.satWhich = S.satWhich;
	savePrefs();
	for (const r of document.querySelectorAll('input[name="satWhich"]')) r.checked = r.value === S.satWhich;
	findIndex = null;
	if (S.satWhich === 'famous' && S.target && S.target.kind === 'sat' && !SAT.FAMOUS[S.target.key]) setTarget(null);
	satStatus();
}
// The line in the settings: how many are up, whether any can be seen now, how old the orbits are.
function satStatus() {
	const el = $('satStatus'), now = Date.now();
	if (!S.sats) { el.textContent = ''; return; }
	if (!satList.length) {
		el.textContent = satBusy ? 'Getting the orbits…'
			: satError === 'stale' ? 'The orbits kept on this phone are more than two weeks old, too old to place the satellites. Connect to the internet for new ones.'
			: satError ? 'The orbits didn’t arrive. Check the connection: they will be tried again.' : '';
		return;
	}
	const list = S.satWhich === 'famous' ? satList.filter((s) => s.famous) : satList;
	const sunAlt = SAT.at(list, new Date(now), satObserver()), dark = sunAlt <= SAT.DARK_SUN;
	const up = list.filter((s) => s.ok && s.el > 0).length, seen = list.filter((s) => SAT.seen(s, sunAlt)).length;
	const which = S.satWhich === 'famous' ? `${up || 'None'} of the ISS, Tiangong and Hubble` : `${up || 'None'} of the ${list.length}`;
	const vis = !up ? '' : !dark ? ' (the sky there is too light to see them now)' : seen ? `, ${seen} of them lit by the Sun where you could see ${seen === 1 ? 'it' : 'them'}` : ', all in the Earth’s shadow just now';
	const age = isFinite(satFetched) ? ` Orbits from CelesTrak, updated ${Q.ago(now - satFetched)}` : ' Orbits from CelesTrak';
	el.textContent = `${which} above the horizon${vis}.${age}${satError ? ' (the latest update didn’t arrive: it will be tried again).' : '.'}`;
}
$('satOpt').addEventListener('change', (e) => { satHint = e.target.checked; setSats(e.target.checked); });
for (const r of document.querySelectorAll('input[name="satWhich"]')) r.addEventListener('change', () => { if (r.checked) setSatWhich(r.value); });
$('setSheet').addEventListener('close', () => {
	if (satHint && S.sats) toast(S.globe ? 'Satellites are on: look up for the moving dots, or tap Find and type “ISS”' : 'Satellites are on: the lilac ones are below your horizon, under your feet', 6000);
	satHint = false;
});
document.addEventListener('visibilitychange', () => { if (S.sats && document.visibilityState === 'visible' && Date.now() - satAt0 > SAT_EVERY) loadSats(); });

// Find: the ISS, Tiangong and Hubble always (picking one turns the setting on), the rest while the
// setting is on and showing them all. "space station", "telescope", "rocket" find them too.
function satFindItems() {
	const out = [], now = Date.now();
	for (const id of Object.keys(SAT.FAMOUS)) {
		const f = SAT.FAMOUS[id], np = nextPass(+id, now);
		const sub = !S.sats ? `${f.what} · turns the satellites on` : !np ? f.what : np.start.t <= now ? `${f.what} · in view now`
			: `${f.what} · next seen ${whenWord(np.start.t, now).toLowerCase()}, ${hm(np.start.t)}`;
		out.push({ kind: 'sat', key: +id, name: f.name, also: f.full.split(',')[0], sub, place: f.also, rank: 0.5 });
	}
	if (S.sats && S.satWhich === 'all') {
		for (const s of satList) if (!s.famous) out.push({ kind: 'sat', key: s.id, name: s.name, sub: s.what + (s.year ? `, launched ${s.year}` : ''), place: s.also, rank: 4 });
	}
	return out;
}
function pickSat(it) {
	if (!S.sats) { setSats(true); toast('Satellites are on (⚙ to turn them off)', 4000); }
	setTarget({ kind: 'sat', key: it.key, name: it.name });
	if (!satList.length) { satPending = true; return; } // aimed at once the orbits arrive
	aimAtSat();
}
// Turns the view to the satellite Find picked. One below the horizon is hidden by the Earth, so the
// Earth goes, to show it under your feet.
function aimAtSat() {
	const t = S.target;
	if (!t || t.kind !== 'sat') return;
	const s = SATV.byId(t.key);
	if (!s) { toast(`No orbit for ${t.name} just now`); setTarget(null); return; }
	SAT.at([s], new Date(), satObserver());
	if (!s.ok) { toast(`${theName(t.name)} can’t be placed from its orbit just now`); return; }
	if (s.el <= 0 && S.globe) { setGlobe(false); toast(`${theName(t.name)} is below your horizon: the Earth is hidden so you can see it under your feet`, 6000); }
	const d = targetDir();
	if (d && S.aimMode === 'drag') aimTowards(d);
}
// The drawn satellite the reticle is on.
function satAt() {
	const L = S.look;
	if (!S.sats || !L) return null;
	const hit = SATV.at(L.fwd, SKY.camera.fov);
	return hit ? hit.s : null;
}

// Passes: the ISS, Tiangong and Hubble over the next 5 days from the place the view is from, worked out
// when the orbits arrive, when the place changes, and when the sheet opens if they are 30 minutes old.
function computePasses(force) {
	if (!S.sats || !satList.length) return;
	if (!force && passFor === S.place && Date.now() - passAt < SAT_EVERY) return;
	const mine = ++passToken, obs = satObserver(), place = S.place, from = Date.now(), todo = satList.filter((s) => s.famous), out = [];
	passBusy = true;
	renderPasses();
	const step = () => {
		if (mine !== passToken) return;
		const s = todo.shift();
		if (s) { out.push(...SAT.passes(s, obs, from, 5)); setTimeout(step, 0); return; }
		out.sort((a, b) => a.start.t - b.start.t);
		passes = out; passFor = place; passAt = from; passBusy = false;
		findIndex = null;
		renderPasses();
	};
	setTimeout(step, 0);
}
const nextPass = (id, now = Date.now()) => passes.find((p) => p.id === id && p.end.t > now) || null;
// One pass in words: the satellite and when; then where it appears, how high it climbs, how it ends.
function passText(p, now = Date.now()) {
	const up = p.start.t <= now, deg = (o) => `${Math.round(o.el)}° up in the ${dir8(o.az)}`;
	const name = `${p.name} · ${up ? 'in view now' : `${whenWord(p.start.t, now)}, ${hm(p.start.t)}`}`;
	const first = up ? `Now ${deg(p.start)}`
		: p.startWhy === 'sunlit' ? `Comes out of the Earth’s shadow ${deg(p.start)}`
		: p.startWhy === 'dark' ? `Shows as the sky darkens, ${deg(p.start)}`
		: `Appears low in the ${dir8(p.start.az)}`;
	const top = p.top.t - p.start.t < 20000 || p.end.t - p.top.t < 20000 ? '' : `, climbs to ${deg(p.top)} at ${hm(p.top.t)}`;
	const last = p.endWhy === 'shadow' ? `, then fades into the Earth’s shadow ${deg(p.end)}`
		: p.endWhy === 'light' ? `, then is lost in the dawn ${deg(p.end)}`
		: p.endWhy === 'later' ? '' : `, and sets in the ${dir8(p.end.az)}`;
	const mins = Math.max(1, Math.round((p.end.t - Math.max(p.start.t, now)) / 60000));
	return { name, sub: `${first}${top}${last}. ${mins} minute${mins === 1 ? '' : 's'}${up ? ' left' : ''}.` };
}
// The next 8 passes in the settings sheet, folded away under a line that gives the first. Tap one: a ring
// where it will appear (or on it, if it is up).
function renderPasses() {
	const box = $('passList'), note = $('passNote'), next = $('passNext'), now = Date.now();
	if (!S.sats) { box.replaceChildren(); note.textContent = next.textContent = ''; return; }
	if (!satList.length || (passBusy && !passes.length)) { box.replaceChildren(); note.textContent = next.textContent = satList.length || satBusy ? 'Working them out…' : ''; return; }
	const list = passes.filter((p) => p.end.t > now).slice(0, 8), place = S.place.name.length <= 30 ? S.place.name : 'here';
	const none = Object.keys(SAT.FAMOUS).map(Number).filter((id) => !passes.some((p) => p.id === id)).map((id) => (id === 25544 ? 'the ISS' : SAT.FAMOUS[id].name));
	const far = none.includes('Hubble') && Math.abs(S.place.lat) > 40 ? ' Hubble orbits near the equator, so it never climbs high enough to see this far north or south.' : '';
	next.textContent = !list.length ? 'none in the next five days' : `${list[0].name}, ${list[0].start.t <= now ? 'in view now' : `${whenWord(list[0].start.t, now).toLowerCase()}, ${hm(list[0].start.t)}`}`;
	note.textContent = (list.length ? `The ISS, Tiangong and Hubble from ${place}, over the next five days, while the sky is dark enough to see them. Times on this phone’s clock.` : `None of the ISS, Tiangong or Hubble can be seen from ${place} in the next five days: they only show while the Sun lights them and the sky is dark.`)
		+ (list.length && none.length ? ` No passes of ${none.join(' or ')} in that time.` : '') + far;
	box.replaceChildren(...list.map((p) => {
		const li = document.createElement('li'), b = document.createElement('button'), t = passText(p, now);
		b.type = 'button';
		b.className = 'res';
		const n = document.createElement('span'), w = document.createElement('span');
		n.className = 'rn'; n.textContent = t.name;
		w.className = 'rw'; w.textContent = t.sub;
		b.append(n, w);
		b.addEventListener('click', () => pickPass(p));
		li.append(b);
		return li;
	}));
}
function pickPass(p) {
	closeSheet($('setSheet'));
	if (p.start.t <= Date.now()) { pickSat({ kind: 'sat', key: p.id, name: p.name }); return; }
	const d = SKY.azAltToScene(p.start.az, p.start.el, 1);
	setTarget({ kind: 'dir', key: `pass:${p.id}:${p.start.t}`, name: `${p.name}, ${hm(p.start.t)}`, d });
	if (S.aimMode === 'drag') aimTowards(d);
	toast(`${theName(p.name)} appears here ${whenWord(p.start.t).toLowerCase()} at ${hm(p.start.t)}`, 5000);
}
// A two-minute warning, once a pass.
function passAlert(now = Date.now()) {
	if (!S.sats || !S.started || document.visibilityState !== 'visible') return;
	for (const p of passes) {
		const k = `${p.id}:${p.start.t}`, dt = p.start.t - now;
		if (dt <= 0 || dt > 120000 || passWarned.has(k)) continue;
		passWarned.add(k);
		toast(`${theName(p.name)} comes into view in ${dt < 75000 ? 'about a minute' : 'about two minutes'}, low in the ${dir8(p.start.az)}`, 8000);
	}
}
// The card for a satellite: what it is, where, how high and far, and whether you could see it.
function satCard(s) {
	const sunAlt = SATV.sun(), dark = sunAlt <= SAT.DARK_SUN, now = Date.now();
	$('cKicker').textContent = s.famous ? s.full : s.what + (s.year ? ` · launched ${s.year}` : '');
	$('cName').textContent = s.name;
	$('cName').style.color = '#ffe7b8';
	const hk = `${dist(s.hKm)} up, ${dist(s.km)} away`;
	let d;
	if (s.el <= 0) {
		const over = S.ready ? ` · over ${G.whereIs(s.lat, s.lon).name}` : '';
		d = `Below your horizon, ${point(s.az)}${over} · ${hk} · ${s.lit ? 'in sunlight' : 'in the Earth’s shadow'}`;
	} else {
		const state = !s.lit ? 'in the Earth’s shadow, so dark' : dark ? 'lit by the Sun: you could see it now' : 'in sunlight, but the sky is too light to see it';
		d = `${Math.round(s.el)}° up, ${point(s.az)} · ${hk} · ${state}`;
	}
	const np = s.famous ? nextPass(s.id, now) : null;
	if (np && np.start.t > now) d += ` · next seen ${whenWord(np.start.t, now).toLowerCase()}, ${hm(np.start.t)}`;
	$('cDetail').textContent = d;
}
$('satWhich').disabled = true;
setSatWhich(prefs.satWhich || 'all');
setSats(prefs.sats === true);

// ---- Near-Earth asteroids: a setting, off by default --------------------------------------------------------------
// Apophis, 2024 YR4 and seven others that are famous for something, where they are in the sky now (neos.js
// does the sums, neoview.js draws them and holds what is said of each). The orbits come with the page, so the
// setting asks nothing of anyone and works offline; they run to the end of 2036, after which none are drawn.
// Nearly always they are far too faint to see, which the card, Find and the settings all say.
let neoHint = false, skyDays = NaN; // skyDays: the moment the sky was last worked out for (the frame loop)
const neoNow = () => { NEO.compute(dateToDays(new Date()), S.place.lat, S.place.lon); };
function setNeos(on) {
	S.neos = !!on;
	prefs.neos = S.neos;
	savePrefs();
	$('neoOpt').checked = S.neos;
	if (S.neos) neoNow();
	else if (S.target && S.target.kind === 'neo') setTarget(null);
	findIndex = null;
	neoStatus();
}
// The line in the settings: how many are up, and whether any can be seen.
function neoStatus() {
	const el = $('neoStatus');
	if (!S.neos) { el.textContent = ''; return; }
	neoNow();
	if (!NEO.inTime()) { el.textContent = 'Their orbits here run from July 2026 to the end of 2036, so they can’t be placed on this phone’s date.'; return; }
	const L = NEO.getList(), up = L.filter((a) => a.altApp > 0), low = (t) => t.charAt(0).toLowerCase() + t.slice(1), a = up.find(NEO.byEye) || up.find((x) => x.mag <= 10);
	el.textContent = `${up.length || 'None'} of the ${L.length} above the horizon${up.length ? `. ${a ? `${a.name}: ${low(NEO.seeText(a))}` : 'All far too faint to see by eye'}` : ' just now'}.`;
}
$('neoOpt').addEventListener('change', (e) => { neoHint = e.target.checked; setNeos(e.target.checked); });
$('setSheet').addEventListener('close', () => {
	if (neoHint && S.neos && NEO.inTime()) {
		const up = NEO.getList().some((a) => a.altApp > 0);
		toast(up || !S.globe ? 'Near-Earth asteroids are on: look for the orange diamonds, or tap Find and type “asteroid”' : 'Near-Earth asteroids are on. All of them are below your horizon now: tap Earth to hide it and see them', 6000);
	}
	neoHint = false;
});
// Find: all nine always (picking one turns the setting on), by name, number or “asteroid”.
function neoFindItems() {
	if (!NEO.covers(dateToDays(new Date()))) return [];
	if (S.neos) neoNow();
	return NEO.getList().map((a, i) => ({ kind: 'neo', key: a.name, name: a.name, also: NEO.ABOUT[a.name].also, place: `near-earth asteroids ${NEO.ABOUT[a.name].also}`, rank: 3 + i / 100,
		sub: `near-Earth asteroid · ${S.neos ? SKY.where(a.az, a.altApp) : 'turns the asteroids on'}` }));
}
// Turns the view to the one Find picked. As with a satellite, one below the horizon is hidden by the Earth, so
// the Earth goes, to show it under your feet.
function pickNeo(it) {
	if (!S.neos) { setNeos(true); toast('Near-Earth asteroids are on (⚙ to turn them off)', 4000); }
	neoNow();
	const a = NEO.byName(it.key);
	if (!a || !a.ok) { toast(`${it.name} can’t be placed on this phone’s date`); return; }
	setTarget({ kind: 'neo', key: a.name, name: a.name });
	if (a.altApp <= 0 && S.globe) { setGlobe(false); toast(`${a.name} is below your horizon: the Earth is hidden so you can see where it is, under your feet`, 6000); }
	if (S.aimMode === 'drag') aimTowards(targetDir());
}
// The drawn asteroid the reticle is on, unless the Sun, the Moon or a planet is nearer the middle.
function neoAt() {
	const L = S.look, hit = S.neos && L ? NEO.at(L.fwd, SKY.camera.fov) : null;
	if (!hit) return null;
	const b = SKY.bodyAt(L.fwd);
	return b && L.fwd.angleTo(SKY.skyDir('body', b.name, _n)) / DEG < hit.angle ? null : hit.a;
}
const _n = new THREE.Vector3();
function neoCard(a) {
	$('cKicker').textContent = `Near-Earth asteroid · in ${SKY.conOf(a.dir)}`;
	$('cName').textContent = a.name;
	$('cName').style.color = NEO.COLOR;
	$('cDetail').textContent = `${cap(SKY.where(a.az, a.altApp))} · ${NEO.magText(a)} · ${SKY.fmtDist(a.km)} · ${NEO.sizeText(a.name)}. ${NEO.seeText(a)}. ${NEO.ABOUT[a.name].note(skyDays)}`;
}
setNeos(prefs.neos === true);

// ---- Rain and storms: a setting, off by default -------------------------------------------------------------------
// The radar for 200 km round the place the view is from, from RainViewer's free Weather Maps API (the
// last hour, every 10 minutes; national radars, the Bureau of Meteorology's in Australia), worked into a
// grid, a motion and storm cells by wx.js, and drawn by wxview.js: in the sky where the rain is, as tall
// as its strength suggests, with each storm's name, distance and where it's heading; and in a small
// radar circle above the card (the way you face at the top), which opens a bigger map with a time slider.
// The moment shown is now (the latest radar, 5 to 15 minutes old, moved on along the motion), or, while
// playing or sliding, any moment from an hour ago (between the frames, moved, so the rain slides) to an
// hour ahead (the latest moved on: a forecast that assumes the rain keeps its shape and speed).
//
// With the setting off nothing is asked of RainViewer. While it is on: its list of frames every 5 minutes
// (while the page is showing), and the four map tiles of each new frame, plus the coverage tiles once per
// place; about 33 requests when turned on (RainViewer allows 100 a minute). The tiles name an area about
// 550 km across, not where you are; the browser keeps them (RainViewer lets them be kept for two days).
const WX_EVERY = 5 * 60000, WX_NOW_EVERY = 60000;
const WX = {
	lay: null, layPlace: null,      // the grid's layout, and the place it was made for
	cache: new Map(),               // frame time (s) → its cleaned grid (or null if no tile came)
	frames: [],                     // [{ time, grid }] oldest … latest
	mo: null,                       // the motion (wx.js)
	cov: null,                      // { here, frac } radar coverage, or null if unknown
	busy: false, seq: 0, timer: 0, error: '', fetchedAt: 0, hint: false,
	now: null,                      // what is shown: { grid, packed, cells, lab, here, nearest, has, t, kind }
	t: null,                        // minutes from now being shown; null: live
	play: null,                     // { start } while the hour-ago-to-hour-ahead loop plays
	buf: { a: new Float32Array(W.N * W.N), b: new Float32Array(W.N * W.N), packed: new Uint8Array(W.N * W.N * 4), tmp: new Float32Array(W.N * W.N) },
	lastCompute: 0, lastScope: 0, scopeKey: '',
};
const round5 = (m) => Math.max(5, Math.round(m / 5) * 5);
const yieldFrame = () => new Promise((ok) => setTimeout(ok, 0));
async function fetchTimed(url, opts = {}) {
	const ctl = typeof AbortController === 'function' ? new AbortController() : null, kill = ctl && setTimeout(() => ctl.abort(), 20000);
	try {
		const r = await fetch(url, { credentials: 'omit', ...opts, signal: ctl ? ctl.signal : undefined });
		if (!r.ok) throw new Error(r.status);
		return r;
	} finally { if (kill) clearTimeout(kill); }
}
async function fetchTile(url, decode) {
	const r = await fetchTimed(url);
	const png = await W.decodePng(await r.arrayBuffer());
	if (png.w !== W.TILE || png.h !== W.TILE) throw new Error('tile size');
	return decode(png.rgba);
}
// Radar coverage round the place: whether a radar reaches it, and how much of the 400 km square.
async function loadCoverage(lay) {
	const per = await Promise.all(lay.tiles.map((t) => fetchTile(W.coverageUrl(t.x, t.y), W.tileCoverage).catch(() => null)));
	if (!per.some(Boolean)) return null;
	const g = W.gather(lay, per, new Uint8Array(W.N * W.N));
	let n = 0;
	for (const v of g) n += v;
	return { here: g[(W.N / 2) * W.N + W.N / 2] === 1, frac: n / g.length };
}
async function loadRadar() {
	if (WX.busy || !S.wx) return;
	const mine = ++WX.seq;
	WX.busy = true;
	wxStatus();
	try {
		const maps = await (await fetchTimed(W.API, { cache: 'no-cache' })).json();
		if (mine !== WX.seq || !S.wx) return;
		const host = maps && maps.host;
		if (host !== 'https://tilecache.rainviewer.com') throw new Error('host');
		const past = ((maps.radar && maps.radar.past) || []).filter((f) => f && Number.isFinite(f.time) && /^\/v2\/radar\/[0-9a-z]+$/.test(f.path || '')).slice(-W.FRAMES);
		if (!past.length) throw new Error('no frames');
		const place = S.place;
		if (WX.layPlace !== place) { WX.lay = W.layout(place.lat, place.lon); WX.layPlace = place; WX.cache.clear(); WX.cov = undefined; }
		const lay = WX.lay;
		if (WX.cov === undefined) WX.cov = await loadCoverage(lay);
		for (const f of past) {
			if (WX.cache.has(f.time)) continue;
			const per = await Promise.all(lay.tiles.map((t) => fetchTile(W.tileUrl(host, f.path, t.x, t.y), W.tileDbz).catch(() => null)));
			if (mine !== WX.seq || !S.wx || WX.lay !== lay) return;
			// A frame with a tile missing is left out (half a picture would look like rain vanishing), and asked for again next time.
			if (per.every(Boolean)) WX.cache.set(f.time, W.gather(lay, per));
			await yieldFrame();
		}
		const keep = new Set(past.map((f) => f.time));
		for (const k of [...WX.cache.keys()]) if (!keep.has(k)) WX.cache.delete(k);
		const frames = past.map((f) => ({ time: f.time, grid: WX.cache.get(f.time) || null }));
		if (!frames.some((f) => f.grid)) throw new Error('no tiles');
		W.clean(frames.map((f) => f.grid));
		await yieldFrame();
		WX.mo = W.motion(frames.map((f) => f.grid));
		WX.frames = frames; WX.fetchedAt = Date.now(); WX.error = '';
		wxCompute();
	} catch (e) {
		if (mine !== WX.seq || !S.wx) return;
		WX.error = 'net';
	} finally {
		if (mine === WX.seq) WX.busy = false;
		wxStatus();
	}
}
function wxPlaceChanged() {
	WX.seq++; WX.busy = false; WX.frames = []; WX.mo = null; WX.now = null; WX.layPlace = null;
	WXV.setGrid(WX.buf.packed.fill(0), false);
	loadRadar();
}
function setWx(on) {
	S.wx = !!on;
	prefs.wx = S.wx;
	savePrefs();
	$('wxOpt').checked = S.wx;
	clearInterval(WX.timer);
	WX.timer = 0;
	WXV.setShown(S.wx);
	if (S.wx) {
		loadRadar();
		WX.timer = setInterval(() => { if (document.visibilityState === 'visible') loadRadar(); }, WX_EVERY);
	} else {
		WX.seq++; WX.busy = false; WX.frames = []; WX.mo = null; WX.now = null; WX.error = ''; WX.t = null; WX.play = null;
		WXV.setGrid(WX.buf.packed.fill(0), false);
		WXV.hideLabels();
		if (S.target && String(S.target.key).startsWith('wx:')) setTarget(null);
	}
	findIndex = null;
	wxStatus();
	dockUi();
}
function setWxRange(km) {
	S.wxRange = [50, 100, 200].includes(km) ? km : 100;
	prefs.wxRange = S.wxRange;
	savePrefs();
	for (const r of document.querySelectorAll('input[name="wxRange"]')) r.checked = +r.value === S.wxRange;
	WX.scopeKey = '';
}
document.addEventListener('visibilitychange', () => { if (S.wx && document.visibilityState === 'visible' && Date.now() - WX.fetchedAt > WX_EVERY) loadRadar(); });

// The moment shown: { grid, t (s), kind: 'radar' | 'now' | 'forecast' }, or null with no radar yet.
const latestFrame = () => { for (let k = WX.frames.length - 1; k >= 0; k--) if (WX.frames[k].grid) return WX.frames[k]; return null; };
function wxMoment() {
	const fr = WX.frames.filter((f) => f.grid), last = latestFrame();
	if (!last || !WX.mo) return null;
	const nowS = Date.now() / 1000, t = nowS + (WX.t || 0) * 60;
	if (t >= last.time) return { grid: W.advect(last.grid, WX.mo, (t - last.time) / 60, WX.buf.a), t, kind: WX.t > 0 ? 'forecast' : 'now' };
	if (t <= fr[0].time) { WX.buf.a.set(fr[0].grid); return { grid: WX.buf.a, t: fr[0].time, kind: 'radar' }; }
	let k = fr.length - 2;
	while (k > 0 && fr[k].time > t) k--;
	const a = fr[k], b = fr[k + 1], gap = (b.time - a.time) / 60;
	return { grid: W.between(a.grid, b.grid, (t - a.time) / (b.time - a.time), WX.mo, WX.buf.a, WX.buf.b, gap), t, kind: 'radar' };
}
// Works out and shows the moment: the sky's texture, the radar circle's picture, the cells, the forecast here.
function wxCompute() {
	WX.lastCompute = performance.now();
	const m = wxMoment();
	if (!m) { WX.now = null; return; }
	let has = false;
	for (let c = 0; c < m.grid.length; c++) if (m.grid[c] >= 12) { has = true; break; }
	const packed = W.pack(m.grid, WX.buf.packed, WX.buf.tmp);
	WXV.setGrid(packed, has);
	WXV.setScopeGrid(m.grid);
	const live = WX.t === null, last = latestFrame(), cl = W.cells(m.grid, WX.mo);
	WX.now = {
		packed, cells: cl.list, lab: cl.lab, has, t: m.t, kind: m.kind, live,
		here: live ? W.here(last.grid, (Date.now() / 1000 - last.time) / 60, WX.mo) : WX.now && WX.now.here,
		nearest: W.nearestRain(m.grid),
	};
	WX.scopeKey = '';
	if (live) findIndex = null;
}
// Shows a moment (minutes from now; null: live): at once, or (soon) at the next frame that is free, so
// dragging the slider doesn't queue up a sum per step.
function setWxTime(min, soon) {
	WX.t = min === null || min === undefined ? null : Math.max(-60, Math.min(60, min));
	const sl = $('wxSlider');
	if (sl && !soon) sl.value = String(WX.t === null ? 0 : WX.t);
	if (soon) { WX.dirty = true; return; }
	WX.dirty = false;
	wxCompute();
	wxSheetText();
}
// The hour ago to the hour ahead, once round (8 seconds), then back to now.
function wxPlay(on) {
	WX.play = on && WX.frames.length ? { start: performance.now() } : null;
	if (!WX.play) setWxTime(null);
	for (const b of [$('wxPlayBtn'), $('wxBigPlay')]) { b.setAttribute('aria-pressed', String(!!WX.play)); b.textContent = WX.play ? '❚❚' : '▶'; }
}
const timeWord = (t) => hm(new Date(t * 1000));

// Per frame: the play loop, now moved on each minute, the ⚡ timer, and the radar circle.
function wxTick(now) {
	if (!S.wx) return;
	if (WX.play) {
		const k = (now - WX.play.start) / 8000;
		if (k >= 1) wxPlay(false);
		else { const min = Math.round((-60 + 120 * k) / 2.5) * 2.5; if (min !== WX.t && now - WX.lastCompute > 120) setWxTime(min); }
	} else if (WX.dirty && now - WX.lastCompute > 100) { WX.dirty = false; wxCompute(); wxSheetText(); }
	else if (WX.t === null && WX.frames.length && now - WX.lastCompute > WX_NOW_EVERY) wxCompute();
	if (!$('wxDock').hidden && now - WX.lastScope > 40) {
		WX.lastScope = now;
		const L = S.look, az = L ? L.az : 0, key = `${Math.round(az * 2)}|${scopeKm()}|${WX.now ? WX.now.t : 0}|${Math.round(camera.fov)}|${S.ready ? 1 : 0}`;
		if (key !== WX.scopeKey) { WX.scopeKey = key; drawScope($('wxScope'), az, false); }
		wxCaption();
	}
	if ($('wxSheet').open && now - (WX.lastBig || 0) > 100) { WX.lastBig = now; drawScope($('wxBig'), 0, true); }
}
// The horizontal field of view, degrees.
const hfov = () => 2 * Math.atan(Math.tan(camera.fov * DEG / 2) * camera.aspect) / DEG;
// The radar circle's range, km. The setting is kept as 50, 100 or 200 (km); with miles those are 30, 60 and
// 120 miles, so the rings are round numbers too.
const scopeKm = () => (inMiles() ? { 50: 30, 100: 60, 200: 120 }[S.wxRange] * 1.609344 : S.wxRange);
function drawScope(cv, up, big) {
	const L = S.look, cov = WX.cov;
	if (S.ready && WX.landFor !== S.place) { WX.landFor = S.place; WXV.setScopeLand(S.place.lat, S.place.lon, G.ringsNear(S.place.lat, S.place.lon, 320)); }
	WXV.drawScope(cv, {
		up: big ? 0 : (L ? L.az : 0), view: L ? { az: L.az, fov: hfov() } : null, rangeKm: scopeKm(), big,
		cells: WX.now ? WX.now.cells : [],
		dark: !!cov && !cov.here && cov.frac < 0.05, darkText: 'No radar here',
	});
}

// ---- The words -------------------------------------------------------------------------------------------------
// How far the radar is read round the place (200 km), in words.
const radarReach = () => (inMiles() ? '125 miles' : '200 km');
// Rain by the hour, from mm. Britain drives in miles and measures rain in mm, so with miles it is both.
function rainRate(mm) {
	const r = mm >= 20 ? Math.round(mm / 5) * 5 : Math.round(mm), t = `${nf(r)} mm`, inches = r / 25.4;
	return inMiles() ? `${t} (${inches < 0.1 ? 'under 0.1' : inches.toFixed(1)} in)` : t;
}
function trackShort(c) {
	const t = c.track;
	return t.kind === 'here' ? 'over you now' : t.kind === 'coming' ? `heading your way · ~${round5(t.min)} min`
		: t.kind === 'passing' ? `passing ${t.km < 12 ? 'close by' : `${dist(t.km)} ${point(t.sideAz)}`}` : t.kind === 'away' ? 'moving away'
		: t.kind === 'still' ? 'hardly moving' : '';
}
function trackLong(c) {
	const t = c.track;
	return t.kind === 'here' ? 'It is over you now.'
		: t.kind === 'coming' ? `Heading your way: it could reach you in about ${round5(t.min)} minutes, if it keeps going as it is.`
		: t.kind === 'passing' ? `It should pass about ${dist(t.km)} to the ${t.side} of you in about ${round5(t.min)} minutes.`
		: t.kind === 'away' ? 'It is moving away from you.'
		: t.kind === 'still' ? 'It is hardly moving.'
		: 'It is too far off to say whether it will reach you.';
}
function trackTitle(c) {
	const t = c.track;
	return t.kind === 'here' ? 'Over you now' : t.kind === 'coming' ? `Here in ~${round5(t.min)} min` : t.kind === 'passing' ? 'Passing by'
		: t.kind === 'away' ? 'Moving away' : t.kind === 'still' ? 'Hardly moving' : 'Far off';
}
function radarWhen() {
	const last = latestFrame();
	if (!last) return '';
	const age = Math.max(0, Math.round((Date.now() / 1000 - last.time) / 60));
	return `Radar from ${timeWord(last.time)} (${age} min ago), moved on to now`;
}
// The forecast here in one line (the caption) or a sentence or two (the sheet).
function hereLine(long) {
	const n = WX.now, cov = WX.cov;
	if (cov && !cov.here) return long ? 'No weather radar reaches this place, so there is nothing to show here.' : 'No radar reaches here';
	if (!n || !n.here) return '';
	const h = n.here, word = (z) => (z >= W.STORM_DBZ ? 'a storm' : z >= 40 ? 'heavy rain' : 'rain');
	if (h.raining) {
		const what = W.rainWord(h.now);
		if (!long) return `${cap(what)} here now${h.ease ? ` · easing in ~${round5(h.ease)} min` : ''}`;
		return `${cap(what)} here now${h.now >= W.STORM_DBZ ? ', with lightning likely' : ''}. ${h.ease ? `It should ease in about ${round5(h.ease)} minutes.` : 'No sign of it easing within the hour and a half.'}`;
	}
	if (h.arrive) {
		const what = word(h.peak);
		if (!long) return `${cap(what)} here in ~${round5(h.arrive)} min`;
		return `${cap(what)} could reach you in about ${round5(h.arrive)} minutes${h.peak >= W.STORM_DBZ ? ', with lightning likely' : ''}, if it keeps moving as it is. Storms change fast, so treat it as a rough guide.`;
	}
	const nr = n.nearest;
	if (!nr) return `No rain within ${radarReach()}${long ? '.' : ''}`;
	if (!long) return `Dry for the next hour · rain ${dist(nr.km)} ${point(nr.az)}`;
	return `No rain on its way here in the next hour and a half. The nearest rain is ${dist(nr.km)} to the ${W.pointWord(nr.az)}.`;
}
function wxCaption() {
	const el = $('wxCaption');
	let text;
	if (WX.play || WX.t !== null) text = WX.now ? `${timeWord(WX.now.t)} · ${WX.now.kind === 'forecast' ? 'forecast' : WX.now.kind === 'now' ? 'now' : 'radar'}` : '';
	else if (!WX.frames.length) text = WX.busy ? 'Getting the radar…' : WX.error ? 'The radar didn’t arrive' : '';
	else text = hereLine(false);
	if (el.textContent !== text) el.textContent = text;
	el.hidden = !text;
}
// The line under the setting.
function wxStatus() {
	const el = $('wxStatus');
	if (!S.wx) { el.textContent = ''; return; }
	if (!WX.frames.length) {
		el.textContent = WX.busy ? 'Getting the radar…' : WX.error ? 'The radar didn’t arrive. Check the connection: it will be tried again in a few minutes.' : '';
		return;
	}
	const n = WX.now, mo = WX.mo, cov = WX.cov, storms = n ? n.cells.filter((c) => c.storm).length : 0, showers = n ? n.cells.length - storms : 0;
	const drift = mo && mo.global.n ? ` Rain is moving ${W.pointWord(W.bearing(mo.global.vx, mo.global.vy))} at about ${speed(Math.hypot(mo.global.vx, mo.global.vy) * 60)}.` : '';
	const count = !n ? '' : !n.has ? ` No rain within ${radarReach()}.` : ` Within ${radarReach()}: ${storms ? `${storms} thunderstorm${storms === 1 ? '' : 's'}` : 'no thunderstorms'}${showers ? `, ${showers} heavier shower${showers === 1 ? '' : 's'}` : ''}.`;
	const c = cov ? (cov.here ? (cov.frac < 0.98 ? ` Radar reaches ${Math.round(cov.frac * 100)}% of that area.` : '') : ' No weather radar reaches this place.') : '';
	el.textContent = `${radarWhen()}.${count}${drift}${c}${WX.error ? ' (The latest update didn’t arrive: it will be tried again.)' : ''}`;
}
$('wxOpt').addEventListener('change', (e) => { WX.hint = e.target.checked; setWx(e.target.checked); });
for (const r of document.querySelectorAll('input[name="wxRange"]')) r.addEventListener('change', () => { if (r.checked) setWxRange(+r.value); });
$('setSheet').addEventListener('close', () => {
	if (WX.hint && S.wx) toast('Rain and storms are on: look along the horizon, and see the radar circle at the bottom', 6000);
	WX.hint = false;
});

// ---- The card --------------------------------------------------------------------------------------------------
// What the reticle's line of sight passes through: the first rain on it that shows (as the sky draws it),
// and the storm cell there (or right beside it), if any.
function wxAt() {
	const L = S.look, n = WX.now;
	if (!S.wx || !n || !n.has || !L) return null;
	const r = W.ray(n.packed, L.fwd);
	if (!r || !r.hit || r.alpha < 0.15) return null;
	const c0 = r.hit.c, i0 = c0 % W.N, j0 = (c0 / W.N) | 0;
	let id = -1;
	for (let d = 0; d <= 3 && id < 0; d++) for (let dj = -d; dj <= d && id < 0; dj++) for (let di = -d; di <= d; di++) {
		const i = i0 + di, j = j0 + dj;
		if (i < 0 || j < 0 || i >= W.N || j >= W.N) continue;
		const v = n.lab[j * W.N + i];
		if (v >= 0) { id = v; break; }
	}
	const cell = id >= 0 ? n.cells.find((c) => c.id === id) || null : null;
	return { km: r.hit.km, dbz: r.hit.dbz, az: W.bearing(r.hit.east, r.hit.north), cell, alpha: r.alpha };
}
function wxCard(h) {
	const c = h.cell, live = WX.t === null;
	const when = live ? radarWhen() : `${WX.now.kind === 'forecast' ? 'Forecast for' : 'Radar at'} ${timeWord(WX.now.t)}`;
	if (c) {
		$('cKicker').textContent = `${c.name} · ${dist(c.km)} ${W.pointWord(c.az)}`;
		$('cName').textContent = live ? trackTitle(c) : c.name;
		const rate = W.rainRate(c.maxDbz), parts = [];
		if (live) parts.push(trackLong(c));
		if (c.kmh >= 2) parts.push(`Moving ${W.pointWord(c.heading)} at about ${speed(c.kmh)}.`);
		parts.push(`Heaviest rain about ${rainRate(rate)} an hour${c.hail ? '; lightning likely, and hail possible' : c.storm ? '; lightning likely' : ''}.`);
		parts.push(`Top perhaps ${dist(c.top)} up (guessed from its strength). ${when}.`);
		$('cDetail').textContent = parts.join(' ');
	} else {
		$('cKicker').textContent = `${cap(W.rainWord(h.dbz))} · ${dist(h.km)} ${W.pointWord(h.az)}`;
		$('cName').textContent = h.km < 3 ? 'Rain over you' : cap(W.rainWord(h.dbz));
		const v = WX.mo ? W.velocityAt(WX.mo, 0, 0) : null, kmh = v ? Math.hypot(v.vx, v.vy) * 60 : 0;
		$('cDetail').textContent = `${kmh >= 2 ? `Rain round here is moving ${W.pointWord(W.bearing(v.vx, v.vy))} at about ${speed(kmh)}. ` : ''}${when}.`;
	}
}

// ---- Names in the sky -------------------------------------------------------------------------------------------
function placeWxLabels() {
	if (!S.wx || !WX.now) { WXV.hideLabels(); return; }
	const items = [], live = WX.t === null;
	for (const c of WX.now.cells.slice(0, 10)) {
		if (c.km < 4) continue; // overhead: the card says so
		const el = WXV.elevationOf(c.km, c.top * 0.8) + 0.8; // (it fades towards its top)
		items.push({ az: c.az, el, text: `${c.storm ? '⚡ ' : ''}${c.name} · ${dist(c.km, { short: true })}`, sub: live ? trackShort(c) : '', cls: c.storm ? 'storm' : '' });
	}
	WXV.placeLabels(items);
}
// The dock (the radar circle and ▶) sits above the card, on the left.
function dockUi() {
	const on = S.wx && S.started;
	$('wxDock').hidden = !on;
	if (!on) $('wxCaption').hidden = true;
}
let dockBottom = -1;
function placeDock() {
	const d = $('wxDock');
	if (d.hidden) return;
	const card = $('card').getBoundingClientRect(), b = Math.round(innerHeight - card.top + 10);
	if (b !== dockBottom) { dockBottom = b; d.style.bottom = `${b}px`; }
	SKY.claimRect(d.getBoundingClientRect());
}

// ---- Find ----------------------------------------------------------------------------------------------------------
// A storm's name in Find and on the chip; a link to it gives its distance in km whatever the units (viewSubject).
const wxName = (c) => `${c.name}, ${dist(c.km)} ${point(c.az)}`;
function wxFindItems() {
	if (!S.wx) return [{ kind: 'wxon', key: 'wxon', name: 'Rain and storms nearby', sub: 'turns the rain radar on', place: 'storm rain radar weather thunderstorm lightning', rank: 3 }];
	if (!WX.now || WX.t !== null) return [];
	return WX.now.cells.slice(0, 12).map((c) => ({ kind: 'wx', key: `wx:${c.id}`, name: wxName(c), sub: trackShort(c) || 'on the radar now', place: 'storm rain radar weather thunderstorm shower', rank: 1, cell: c }));
}
function pickWx(it) {
	if (it.kind === 'wxon') { setWx(true); toast('Rain and storms are on: the radar is on its way', 4000); return; }
	const c = it.cell, d = WXV.dirOf(c.az, Math.max(1, WXV.elevationOf(c.km, c.top) * 0.6));
	setTarget({ kind: 'dir', key: it.key, name: it.name, d, cell: c });
	if (S.aimMode === 'drag') aimTowards(d);
}

$('wxPlayBtn').addEventListener('click', () => wxPlay(!WX.play));

// ---- The radar sheet -----------------------------------------------------------------------------------------------
function wxSheetText() {
	if (!$('wxSheet').open) return;
	const n = WX.now, sl = $('wxSlider'), v = +sl.value;
	$('wxSliderTime').textContent = WX.t === null ? 'Now' : `${timeWord(n ? n.t : Date.now() / 1000)} · ${v > 0 ? 'forecast' : v < 0 ? 'radar' : 'now'}`;
	$('wxHere').textContent = !WX.frames.length ? (WX.busy ? 'Getting the radar…' : 'No radar yet.') : hereLine(true);
	const box = $('wxList');
	const list = n && WX.t === null ? n.cells.filter((c) => c.km <= 200).slice(0, 8) : [];
	box.replaceChildren(...list.map((c) => {
		const li = document.createElement('li'), b = document.createElement('button'), a = document.createElement('span'), w = document.createElement('span');
		b.type = 'button'; b.className = 'res';
		a.className = 'rn'; a.textContent = `${c.storm ? '⚡ ' : ''}${c.name}, ${dist(c.km)} ${W.pointWord(c.az)}`;
		w.className = 'rw'; w.textContent = `${cap(trackShort(c) || 'on the radar')}${c.kmh >= 2 ? ` · moving ${W.pointWord(c.heading)} at ${speed(c.kmh)}` : ''}`;
		b.append(a, w);
		b.addEventListener('click', () => { closeSheet($('wxSheet')); pickWx({ kind: 'wx', key: `wx:${c.id}`, name: wxName(c), cell: c }); });
		li.append(b);
		return li;
	}));
	$('wxListHead').hidden = !list.length;
}
$('wxScopeBtn').addEventListener('click', () => {
	openSheet($('wxSheet'));
	requestAnimationFrame(() => { WXV.drawLegend($('wxLegend')); drawScope($('wxBig'), 0, true); });
	wxSheetText();
});
$('wxSheet').addEventListener('close', () => { if (!WX.play) setWxTime(null); });
$('wxSlider').addEventListener('input', (e) => { if (WX.play) { WX.play = null; for (const b of [$('wxPlayBtn'), $('wxBigPlay')]) { b.setAttribute('aria-pressed', 'false'); b.textContent = '▶'; } } setWxTime(+e.target.value === 0 ? null : +e.target.value, true); });
$('wxBigPlay').addEventListener('click', () => wxPlay(!WX.play));
$('wxSheetNow').addEventListener('click', () => { wxPlay(false); setWxTime(null); });
for (const r of document.querySelectorAll('input[name="wxRange"]')) r.checked = +r.value === S.wxRange;
setWxRange(prefs.wxRange || 100);
setWx(prefs.wx === true);

// Names. All of them share one declutter (skyview.js's claim grid): the top bar and the card are
// taken first, then the sky's bodies and compass points, then the globe's names (the
// opposite-side marker, which may sit on the reticle, then the strongest earthquakes in view, then
// countries and oceans, biggest first), then the asteroids' and the satellites' (neoview.js,
// satview.js), then the sky's stars and constellations. Countries only
// appear where the globe is solid: more than ~1,600 km away and drawn more than 22 px across.
const pool = [], labelBox = $('labels');
function labelEl(i) {
	if (!pool[i]) { const d = document.createElement('div'); d.className = 'pl'; labelBox.append(d); pool[i] = { el: d, text: '', cls: '' }; }
	return pool[i];
}
const tmp = new THREE.Vector3(), camSpace = new THREE.Vector3();
let nEarth = 0;
// The magnitudes of the strongest earthquakes in view (8 at most), each to the right of its dot.
function placeQuakeLabels(w, h) {
	if (!S.quakes || !S.globe) return;
	// Strongest first. Each dot in view (60 at most) takes its own room, then its magnitude if there
	// is room beside it: so a weaker one's magnitude, and the countries' names after them, are never
	// written over a stronger one's dot, while in a tight cluster the strongest still get theirs.
	let n = 0, seen = 0;
	for (const q of quakes) {
		if (seen >= 60) break;
		camSpace.copy(q.v).applyMatrix4(camera.matrixWorldInverse);
		if (camSpace.z > -0.001) continue;
		tmp.copy(q.v).project(camera);
		const x = (tmp.x + 1) / 2 * w, y = (1 - tmp.y) / 2 * h;
		if (x < 0 || x > w || y < 0 || y > h) continue;
		seen++;
		SKY.claim(x, y, Math.max(2, q.px - 6), Math.max(2, q.px - 2)); // (claim adds 3 px each side, 1 above and below)
		if (n >= 8 || nEarth >= 32) continue;
		// To the right of the dot, or to its left if the right is taken. (What Find picked has a ring
		// round it: the magnitude goes outside the ring.)
		const text = `M${q.mag.toFixed(1)}`, bw = text.length * 7.6 + 4, bh = 16, gap = S.target && S.target.key === 'quake:' + q.id ? 26 : q.px / 2 + 5;
		if (y - bh / 2 < 0 || y + bh / 2 > h) continue;
		let left = x + gap;
		if (left + bw > w - 4 || !SKY.claim(left + bw / 2, y, bw, bh)) {
			left = x - gap - bw;
			if (left < 4 || !SKY.claim(left + bw / 2, y, bw, bh)) continue;
		}
		const p = labelEl(nEarth++);
		if (p.text !== text) { p.el.textContent = text; p.text = text; }
		if (p.cls !== 'pl quake') { p.el.className = 'pl quake'; p.cls = 'pl quake'; }
		p.el.style.transform = `translate(${left.toFixed(1)}px, ${(y - bh / 2).toFixed(1)}px)`;
		p.el.style.opacity = String(Math.min(1, S.fade * 1.2));
		p.el.hidden = false;
		n++;
	}
}
function placeEarthLabels() {
	const w = innerWidth, h = innerHeight, focal = h / (2 * Math.tan(camera.fov * DEG / 2));
	nEarth = 0;
	const list = !labels.length || !S.globe ? [] : anti ? [anti, ...labels] : labels;
	let reticleTaken = false;
	// After the opposite-side marker: the reticle, then the earthquakes, then everything else.
	const takeReticle = () => { SKY.claim(w / 2, h / 2, 48, 48); reticleTaken = true; placeQuakeLabels(w, h); };
	for (const l of list) {
		if (nEarth >= 32) break;
		if (!reticleTaken && l !== anti) takeReticle();
		const d = l.v.distanceTo(P);
		if (d < 0.25) continue;
		camSpace.copy(l.v).applyMatrix4(camera.matrixWorldInverse);
		if (camSpace.z > -0.01) continue;
		const px = l.kind === 'land' ? l.size / d * focal : 999;
		if (px < 22) continue;
		tmp.copy(l.v).project(camera);
		// What Find picked has its name dropped below the ring drawn round it.
		const x = (tmp.x + 1) / 2 * w, y = (1 - tmp.y) / 2 * h + (S.target && S.target.kind === 'earth' && S.target.key === l.text ? 36 : 0);
		const big = l.kind === 'land' && px > 160, opp = l.kind === 'opp';
		const fs = l.kind === 'sea' ? 11 : big ? 15 : 13, bw = l.text.length * fs * 0.6 + (opp ? 34 : 10), bh = fs + 8;
		// Names are centred on their point; the opposite-side marker's ring is centred on it instead,
		// with the words to its right, clear of the reticle (tte.css: a 14 px ring in a 16 px line).
		const left = opp ? x - 7 : x - bw / 2;
		if (left < 4 || left + bw > w - 4 || y - bh / 2 < 0 || y + bh / 2 > h) continue;
		if (!SKY.claim(left + bw / 2, y, bw, bh)) continue;
		const p = labelEl(nEarth++), cls = 'pl' + (l.kind === 'sea' ? ' sea' : opp ? ' opp' : big ? ' big' : '');
		if (p.text !== l.text) { p.el.textContent = l.text; p.text = l.text; }
		if (p.cls !== cls) { p.el.className = cls; p.cls = cls; }
		p.el.style.transform = opp ? `translate(${left.toFixed(1)}px, ${(y - 8).toFixed(1)}px)` : `translate(${(left + 5).toFixed(1)}px, ${(y - bh / 2).toFixed(1)}px)`;
		p.el.style.opacity = String(Math.min(1, S.fade * 1.2));
		p.el.hidden = false;
	}
	if (!reticleTaken) takeReticle();
	for (let i = nEarth; i < pool.length; i++) pool[i].el.hidden = true;
}
function placeLabels() {
	SKY.resetOcc();
	SKY.claimRect($('hudTop').getBoundingClientRect());
	SKY.claimRect($('card').getBoundingClientRect());
	placeDock();
	placeTarget();
	SKY.placeLabels(() => { placeWxLabels(); placeEarthLabels(); NEO.placeLabels(); SATV.placeLabels(SKY.camera); });
}

// ---- Readouts ---------------------------------------------------------------------------------------------
// The card names what is under the reticle: in the sky (a body, a bright star or the
// constellation), or, from 2° below the horizon, the place on the far side of the Earth; with the
// settings on, a satellite, an earthquake or an asteroid the reticle is on comes before either.
function readouts() {
	const L = S.look;
	if (!L) return;
	$('aimText').textContent = L.dep > 88 ? 'Looking straight down' : L.dep < -88 ? 'Looking straight up'
		: L.dep >= 0 ? `Looking ${Math.round(L.az)}° ${point(L.az)} · ${Math.round(L.dep)}° down`
		: `Looking ${Math.round(L.az)}° ${point(L.az)} · ${Math.round(-L.dep)}° up`;
	const cal = $('calib');
	const showCal = src.calibrating || (src.accuracy !== null && src.accuracy > 25 && src.status === 'ok');
	cal.hidden = !showCal;
	if (showCal) cal.textContent = src.calibrating ? 'Settling the compass: hold the phone flat over the floor for a moment.' : 'The compass is unsure here: move the phone in a figure of eight, away from metal.';
	const card = $('card'), st = satAt(), wh = st ? null : wxAt(), earth = !st && !wh && S.globe && !!L.hit && L.dep >= EARTH_FROM, qk = st || wh ? null : quakeAt(), na = st || wh || qk || earth ? null : neoAt();
	card.classList.toggle('quake', !!qk);
	card.classList.toggle('wx', !!wh);
	card.classList.toggle('sky', !earth && !qk && !wh);
	$('retryBtn').hidden = !(earth && S.worldError && !S.ready) || !!qk || !!st || !!wh;
	if (st) { satCard(st); return; }
	if (wh) { $('cName').style.color = ''; wxCard(wh); return; }
	if (qk) { $('cName').style.color = ''; quakeCard(qk); return; }
	if (na) { neoCard(na); return; }
	if (!earth) {
		const d = SKY.describe(L.fwd);
		$('cKicker').textContent = d.kicker;
		$('cName').textContent = d.name;
		$('cName').style.color = d.color;
		$('cDetail').textContent = d.detail;
		return;
	}
	$('cName').style.color = '';
	if (!S.ready) {
		const failed = !!S.worldError;
		$('cKicker').textContent = failed ? 'The map of the world didn’t load' : 'One moment';
		$('cName').textContent = failed ? 'No map to show' : 'Loading the world…';
		$('cDetail').textContent = failed ? 'Check the connection, then try again.' : '';
		return;
	}
	const where = G.whereIs(L.hit.lat, L.hit.lon), deep = E.deepestPoint(L.dep);
	const through = deep > 5150 ? 'through both cores' : deep > 2891 ? 'through the outer core' : deep > 660 ? 'through the lower mantle' : deep > 35 ? 'through the upper mantle' : 'through the crust';
	// A Sun, Moon or planet in the same direction, out beyond the far side, an asteroid, or what Find picked.
	const b = SKY.bodyAt(L.fwd), nb = !b && S.neos ? NEO.at(L.fwd, SKY.camera.fov, true) : null;
	let beyond = b ? SKY.bodyTitle(b).replace(/^The /, 'the ') : nb ? nb.a.name : '';
	if (!beyond && S.target && S.target.kind !== 'earth') {
		const d = targetDir();
		if (d && d.angleTo(L.fwd) < 6 * camera.fov / 67 * DEG) beyond = S.target.name;
	}
	$('cKicker').textContent = (L.dep > 88 ? 'Straight down, the other side of the world' : 'Straight through the Earth') + (beyond ? ` · ${beyond} beyond` : '');
	$('cName').textContent = cap(where.name);
	$('cDetail').textContent = `${dist(L.hit.km)} away in a straight line, ${through} (${dist(L.hit.arcKm)} round the surface)`;
}

// ---- The frame loop -----------------------------------------------------------------------------------------
// The sky is worked out for now once a second (and at once when the place changes): the
// stars move a quarter of a degree a minute, the Moon about half that against them.
let lastT = performance.now(), lastDom = 0, lastSky = -1e9, skyPlace = null, lastQuakeAge = 0, lastPassAlert = 0;
const STILL = matchMedia('(prefers-reduced-motion: reduce)');
function frame(now) {
	const dt = Math.min((now - lastT) / 1000, 0.1);
	lastT = now;
	// The earthquakes: shown while there is a list; their ages (brightness, the pulse) once a minute.
	if (S.quakes && now - lastQuakeAge > 60000) { lastQuakeAge = now; quakeGeometry(); }
	if (quakeDots) {
		quakeDots.visible = quakeStalks.visible = S.quakes && quakes.length > 0;
		quakeDots.material.uniforms.pulse.value = STILL.matches ? 0 : 0.5 + 0.5 * Math.sin(now / 300);
		quakeStalks.material.opacity = 0.5 * S.fade;
	}
	if (now - lastSky > 1000 || skyPlace !== S.place) {
		lastSky = now; skyPlace = S.place;
		skyDays = dateToDays(new Date());
		SKY.setTime(skyDays, S.place.lat, S.place.lon);
		if (S.neos) NEO.compute(skyDays, S.place.lat, S.place.lon);
	}
	applyLinkView(now);
	if (aimAnim) aimAnim(now);
	updateCamera();
	SATV.update(now, new Date(), satObserver(), { shown: S.sats, which: S.satWhich, fullSky: !S.globe });
	NEO.update({ shown: S.neos, fullSky: !S.globe });
	wxTick(now);
	if (now - lastPassAlert > 5000) { lastPassAlert = now; passAlert(); }
	S.fade += (1 - S.fade) * Math.min(1, dt * 4);
	if (renderer) {
		uniforms.satMix.value += ((S.satTarget || 0) - uniforms.satMix.value) * Math.min(1, dt * 3);
		uniforms.fade.value = S.fade;
		uniforms.opacity.value = S.stream ? 0.8 : 0.95;
		renderer.clear();
		renderer.render(SKY.scene, SKY.camera);
		WXV.render(SKY.camera, S.stream ? 0.8 : 0.92);
		if (S.globe) {
			renderer.clearDepth();
			renderer.render(scene, camera);
		}
	}
	placeLabels();
	if (now - lastDom > 100) { lastDom = now; readouts(); }
	requestAnimationFrame(frame);
}

setPlace(S.place);
S.az = S.place.lat >= 0 ? 180 : 0; // start facing the equator, with the horizon across the middle
resize();
if (S.nogl) toast("This browser can't draw the sky and the globe (no WebGL): the names and the card still work");
if (!window.DeviceOrientationEvent || !('ontouchstart' in window)) $('introHint').textContent = 'No motion sensors here? Drag the view to look around, and scroll to zoom.';
openSheet($('intro'));
requestAnimationFrame(frame);

// An installable app that works offline (sw.js), on https or localhost only.
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
	navigator.serviceWorker.register('/sw.js').catch(() => { /* the page works without it */ });
}

window.__TTE = {
	S, src, SKY,
	setAim(az, dep) { S.aimMode = 'drag'; S.az = az; S.dep = dep; },
	setPlace,
	setNight,
	placeFromLink,
	startCamera, stopCamera,
	get camPending() { return camPending; },
	get ready() { return S.ready; },
	visibleLabels() { return pool.filter((p) => !p.el.hidden).map((p) => p.text); },
	skyLabels() { return [...labelBox.children].filter((el) => !el.hidden && !el.classList.contains('pl') && !el.classList.contains('sat-label')).map((el) => el.textContent); },
	neoLabels() { return [...labelBox.querySelectorAll('.neo')].filter((el) => !el.hidden).map((el) => el.textContent); },
	satLabels() { return [...labelBox.querySelectorAll('.sat-label:not(.neo)')].filter((el) => !el.hidden).map((el) => ({ text: el.textContent, cls: el.className })); },
	setGlobe,
	get compassLive() { return compassLive(); },
	loadWorld,
	find: (q) => findMatches(q).map((it) => ({ name: it.name, sub: it.sub, kind: it.kind })),
	get aiming() { return !!aimAnim; },
	targetInCamera() { const d = targetDir(); return d ? d.clone().applyQuaternion(SKY.camera.quaternion.clone().invert()).toArray() : null; },
	targetUi() { return { chip: !$('targetChip').hidden, mark: !$('targetMark').hidden, arrow: !$('targetArrow').hidden, name: S.target && S.target.name }; },
	viewLink, viewFromLink,
	get linkView() { return linkView; },
	setQuakes: (on) => setQuakes(on, true),
	setUnits: chooseUnits,
	get units() { return inMiles() ? 'mi' : 'km'; },
	loadQuakes,
	get quakes() { return quakes.map((q) => ({ id: q.id, mag: q.mag, lat: q.lat, lon: q.lon, depth: q.depth, time: q.time, place: q.place, km: q.km, arc: q.arc, t: q.t, dir: q.dir && q.dir.toArray(), r: q.v.length() })); },
	get quakeState() { return { on: S.quakes, n: quakes.length, at: quakesAt, error: quakeError, busy: quakeBusy, shown: !!quakeDots && quakeDots.visible, drawn: quakeDots ? quakeDots.geometry.drawRange.count : 0 }; },
	quakeAt: () => { const q = quakeAt(); return q ? q.id : null; },
	setSats, setSatWhich, loadSats, computePasses, SAT, SATV,
	get satState() { return { on: S.sats, which: S.satWhich, n: satList.length, fetched: satFetched, error: satError, busy: satBusy, drawn: SATV.drawn(), passBusy, passes: passes.length }; },
	get sats() { return satList.map((s) => ({ id: s.id, name: s.name, famous: s.famous, ok: s.ok, az: s.az, el: s.el, km: s.km, hKm: s.hKm, lat: s.lat, lon: s.lon, lit: s.lit, drawn: !!s.drawn, tone: s.tone })); },
	get passes() { return passes.map((p) => ({ ...p, text: passText(p) })); },
	satAt: () => { const s = satAt(); return s ? s.id : null; },
	setNeos, NEO,
	get neos() { return NEO.getList().map((a) => ({ name: a.name, ok: a.ok, az: a.az, alt: a.alt, altApp: a.altApp, mag: a.mag, au: a.au, km: a.km, drawn: a.drawn, tone: a.tone, dir: a.dir.toArray() })); },
	neoAt: () => { const a = neoAt(); return a ? a.name : null; },
	passAlert,
	W, WXV, WX, setWx, loadRadar, wxCompute, setWxTime,
	wxAt: () => { const h = wxAt(); return h ? { km: h.km, dbz: h.dbz, cell: h.cell ? { name: h.cell.name, km: h.cell.km, az: h.cell.az, track: h.cell.track } : null } : null; },
	wxLabels() { return [...labelBox.querySelectorAll('.wx-label')].filter((el) => !el.hidden).map((el) => el.textContent); },
	get wxDrawing() { return WXV.drawing(); },
};
