// The rain and storms setting, drawn. wx.js does the sums; tte.js fetches the radar and decides
// what moment is shown.
//
// In the sky: the rain as a see-through volume where it really is. Every screen pixel's line of sight is
// marched out from the place (72 steps, closer together near you), over a curved Earth (the radius light
// seems to follow, 4/3 of the real one, so a storm 150 km away sinks about 1.3 km behind the horizon),
// through the radar grid: where the line is lower than the rain's estimated top it gathers colour by the
// rain's strength, thicker for heavier rain, a little paler higher up. So a storm 40 km away stands on the
// horizon as a tall coloured column, one 150 km away is a low hump, and rain overhead tints the whole sky
// above you. The march is drawn at half the screen's size (in CSS pixels) and stretched over the sky,
// before the glass Earth, so the Earth still covers the view below the horizon.
//
// Names: each storm cell's name and distance above its top, with where it is heading. They share the sky's
// declutter (SKY.claim).
//
// The radar circle: a small map round the place, the way you face at the top (the big one in the sheet is
// north up), with range rings, north, your view's wedge and the storms' tracks.
import * as THREE from './lib/three.module.js';
import * as SKY from './skyview.js';
import * as W from './wx.js';
import { dist } from './units.js';

const DEG = Math.PI / 180;
let renderer = null, rt = null, gridTex = null, palTex = null, march = null, comp = null, shown = false, anyRain = false;
const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const SCALE = 0.5;

function quad(mat) {
	const g = new THREE.BufferGeometry();
	g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
	const m = new THREE.Mesh(g, mat);
	m.frustumCulled = false;
	const s = new THREE.Scene();
	s.add(m);
	return s;
}
export function init(r) {
	renderer = r;
	if (!r) return;
	gridTex = new THREE.DataTexture(new Uint8Array(W.N * W.N * 4), W.N, W.N, THREE.RGBAFormat);
	gridTex.magFilter = gridTex.minFilter = THREE.LinearFilter;
	gridTex.generateMipmaps = false;
	gridTex.needsUpdate = true;
	const pal = new Uint8Array(256 * 4);
	for (let i = 0; i < 256; i++) { const c = W.color(i / 3); pal.set([c[0], c[1], c[2], 255], i * 4); }
	palTex = new THREE.DataTexture(pal, 256, 1, THREE.RGBAFormat);
	palTex.magFilter = palTex.minFilter = THREE.LinearFilter;
	palTex.generateMipmaps = false;
	palTex.needsUpdate = true;
	rt = new THREE.WebGLRenderTarget(2, 2, { depthBuffer: false, stencilBuffer: false });
	rt.texture.minFilter = rt.texture.magFilter = THREE.LinearFilter;
	rt.texture.generateMipmaps = false;
	const vs = 'varying vec2 vNdc; void main() { vNdc = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }';
	march = new THREE.ShaderMaterial({
		uniforms: {
			uGrid: { value: gridTex }, uPal: { value: palTex }, uInvProj: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() },
			uHalf: { value: W.HALF_KM }, uReff: { value: W.R_EFF }, uH0: { value: 0.002 }, uSeed: { value: 0 },
		},
		depthTest: false, depthWrite: false,
		vertexShader: vs,
		fragmentShader: `uniform sampler2D uGrid; uniform sampler2D uPal; uniform mat4 uInvProj; uniform mat4 uCamWorld;
			uniform float uHalf; uniform float uReff; uniform float uH0; uniform float uSeed;
			varying vec2 vNdc;
			float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
			void main() {
				vec4 v = uInvProj * vec4(vNdc, 1.0, 1.0);
				vec3 d = normalize((uCamWorld * vec4(normalize(v.xyz / v.w), 0.0)).xyz); // x east, y up, z south
				if (d.y < -0.002) { gl_FragColor = vec4(0.0); return; }
				float dh = length(d.xz);
				float qa = dh * dh / (2.0 * uReff), qb = d.y, qc = uH0 - 16.0;
				float Lmax = qa > 1e-12 ? (-qb + sqrt(qb * qb - 4.0 * qa * qc)) / (2.0 * qa) : -qc / max(qb, 1e-6);
				Lmax = min(Lmax, 400.0);
				if (dh > 1e-6) Lmax = min(Lmax, uHalf / dh); // a circle 200 km round, as the storms named
				float jit = hash(gl_FragCoord.xy + uSeed);
				vec4 acc = vec4(0.0);
				for (int i = 0; i < 112; i++) {
					float t0 = float(i) / 112.0, t1 = float(i + 1) / 112.0;
					float L0 = Lmax * t0 * t0, L1 = Lmax * t1 * t1, L = mix(L0, L1, jit), dL = L1 - L0;
					float e = d.x * L, n = -d.z * L, hs = L * dh, h = L * d.y + hs * hs / (2.0 * uReff) + uH0;
					vec2 uv = vec2(0.5 + e / (2.0 * uHalf), 0.5 - n / (2.0 * uHalf));
					if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) continue;
					vec4 g = texture2D(uGrid, uv);
					float z = g.r * 85.0, top = g.g * 21.25;
					if (z < 12.0 || h > top) continue;
					float soft = clamp((top - h) / 1.5, 0.0, 1.0) * clamp((uHalf - hs) / 10.0, 0.0, 1.0);
					float hf = h / max(top, 0.1), ze = z - 12.0 * hf * hf; // weaker with height (W.aloft)
					if (ze < 12.0) continue;
					float al = 1.0 - exp(-0.01 * pow(10.0, (ze - 20.0) / 20.0) * dL * soft); // W.sigma
					vec3 col = texture2D(uPal, vec2(ze / 85.0, 0.5)).rgb;
					acc.rgb += (1.0 - acc.a) * al * col;
					acc.a += (1.0 - acc.a) * al;
					if (acc.a > 0.97) break;
				}
				gl_FragColor = acc;
			}`,
	});
	comp = new THREE.ShaderMaterial({
		uniforms: { uTex: { value: rt.texture }, uOpacity: { value: 0.9 }, uTexel: { value: new THREE.Vector2(0.5, 0.5) } },
		depthTest: false, depthWrite: false, transparent: true,
		blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
		vertexShader: vs,
		// A light blur, which smooths the march's dither.
		fragmentShader: `uniform sampler2D uTex; uniform float uOpacity; uniform vec2 uTexel; varying vec2 vNdc;
			void main() {
				vec2 uv = vNdc * 0.5 + 0.5, o = uTexel * 0.75;
				vec4 c = texture2D(uTex, uv) * 0.36 + (texture2D(uTex, uv + vec2(o.x, o.y)) + texture2D(uTex, uv + vec2(-o.x, o.y)) + texture2D(uTex, uv + vec2(o.x, -o.y)) + texture2D(uTex, uv + vec2(-o.x, -o.y))) * 0.16;
				gl_FragColor = c * uOpacity;
			}`,
	});
	march.scene = quad(march);
	comp.scene = quad(comp);
}
export function resize(w, h) {
	if (!rt) return;
	const W2 = Math.max(2, Math.round(w * SCALE)), H2 = Math.max(2, Math.round(h * SCALE));
	rt.setSize(W2, H2);
	comp.uniforms.uTexel.value.set(1 / W2, 1 / H2);
}
export function setShown(on) { shown = !!on; }
// The grid for the moment shown, packed by W.pack (dBZ × 3, top km × 12): into the texture.
export function setGrid(packed, hasRain) {
	if (!gridTex) return;
	gridTex.image.data.set(packed);
	gridTex.needsUpdate = true;
	anyRain = !!hasRain;
}
// Draws the rain over what is already on the screen (the sky), from the sky's camera.
// (The dither is fixed: one that moved each frame would shimmer.)
export function render(camera, opacity) {
	if (!renderer || !shown || !anyRain) return false;
	march.uniforms.uInvProj.value.copy(camera.projectionMatrixInverse);
	march.uniforms.uCamWorld.value.copy(camera.matrixWorld);
	comp.uniforms.uOpacity.value = opacity;
	const prev = renderer.getRenderTarget();
	renderer.setRenderTarget(rt);
	renderer.clear(true, false, false);
	renderer.render(march.scene, quadCam);
	renderer.setRenderTarget(prev);
	renderer.render(comp.scene, quadCam);
	return true;
}
export const drawing = () => !!renderer && shown && anyRain;

// ---- Names in the sky ------------------------------------------------------------------------------------------------
let labelsEl = null;
const pool = [];
export function initLabels(el) { labelsEl = el; }
function label(i) {
	if (!pool[i]) {
		const el = document.createElement('div');
		el.className = 'wx-label';
		el.hidden = true;
		const a = document.createElement('span'), b = document.createElement('span');
		a.className = 'wl1'; b.className = 'wl2'; b.hidden = true;
		el.append(a, b);
		labelsEl.append(el);
		pool[i] = { el, a, b, t1: '', t2: '', cls: '' };
	}
	return pool[i];
}
// A direction in the sky (scene frame) for an azimuth and an elevation, degrees.
export const dirOf = (az, el) => SKY.azAltToScene(az, el, 1);
// The elevation of a point h km up, s km away (along the ground), over the curved Earth.
export const elevationOf = (s, h) => Math.atan2(h - s * s / (2 * W.R_EFF), Math.max(0.05, s)) / DEG;
const _p = new THREE.Vector3();
// items: [{ az, el, text, sub, cls }], in order of importance (the first ones win the room).
export function placeLabels(items) {
	let n = 0;
	for (const it of items) {
		if (n >= 14) break;
		const p = SKY.project(_p.copy(dirOf(it.az, it.el)).multiplyScalar(SKY.R * 0.9));
		if (!p.on || p.x < 0 || p.x > innerWidth || p.y < 0 || p.y > innerHeight) continue;
		const w = Math.max(it.text.length, it.sub ? it.sub.length * 0.85 : 0) * 7 + 8, h = it.sub ? 30 : 16, y = p.y - h / 2 - 6;
		if (!SKY.claim(p.x, y, w, h)) continue;
		const L = label(n++), cls = 'wx-label' + (it.cls ? ' ' + it.cls : '');
		if (L.t1 !== it.text) { L.a.textContent = it.text; L.t1 = it.text; }
		const sub = it.sub || '';
		if (L.t2 !== sub) { L.b.textContent = sub; L.t2 = sub; L.b.hidden = !sub; }
		if (L.cls !== cls) { L.el.className = cls; L.cls = cls; }
		L.el.style.transform = `translate3d(${p.x.toFixed(1)}px,${y.toFixed(1)}px,0) translate(-50%,-50%)`;
		L.el.hidden = false;
	}
	for (let i = n; i < pool.length; i++) if (!pool[i].el.hidden) pool[i].el.hidden = true;
	return n;
}
export function hideLabels() { for (const p of pool) if (!p.el.hidden) p.el.hidden = true; }

// ---- The radar circle -------------------------------------------------------------------------------------------------
// The rain as a picture: one pixel a km, coloured as in the sky, see-through where it's dry.
const rain = typeof document !== 'undefined' ? document.createElement('canvas') : null;
if (rain) { rain.width = W.N; rain.height = W.N; }
export function setScopeGrid(grid) {
	if (!rain) return;
	const ctx = rain.getContext('2d'), img = ctx.createImageData(W.N, W.N), d = img.data;
	for (let c = 0; c < W.N * W.N; c++) {
		const z = grid[c];
		if (z < 12) continue;
		const col = W.color(z);
		d[c * 4] = col[0]; d[c * 4 + 1] = col[1]; d[c * 4 + 2] = col[2]; d[c * 4 + 3] = z < 18 ? 120 : 235;
	}
	ctx.putImageData(img, 0, 0);
}
// The land round the place, as a path in km (x east, y south), from the country outlines: so the
// circle shows the coast. rings: [[[lon, lat], …], …].
let land = null;
export function setScopeLand(lat, lon, rings) {
	if (typeof Path2D === 'undefined') return;
	land = null;
	if (!rings || !rings.length) return;
	const p = new Path2D();
	for (const ring of rings) {
		for (let i = 0; i < ring.length; i++) {
			const [e, n] = W.localKm(lat, lon, ring[i][1], ring[i][0]);
			if (i) p.lineTo(e, -n); else p.moveTo(e, -n);
		}
		p.closePath();
	}
	land = p;
}
// Draws the circle on a canvas (sized here to its CSS box): up = the bearing at the top (the view's
// heading, or 0 for north up); view: { az, fov } for the wedge; rangeKm; cells (with east, north, vx,
// vy, storm); dark: true when there is no radar here.
export function drawScope(cv, o) {
	const r0 = cv.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2), S = Math.round(r0.width * dpr);
	if (!S) return;
	if (cv.width !== S || cv.height !== S) { cv.width = cv.height = S; }
	const ctx = cv.getContext('2d'), R = S / 2 - 1 * dpr, k = R / o.rangeKm, rot = -(o.up || 0) * DEG;
	ctx.setTransform(1, 0, 0, 1, 0, 0);
	ctx.clearRect(0, 0, S, S);
	ctx.save();
	ctx.translate(S / 2, S / 2);
	ctx.beginPath(); ctx.arc(0, 0, R, 0, Math.PI * 2);
	ctx.fillStyle = 'rgba(4, 10, 16, 0.82)'; ctx.fill();
	ctx.clip();
	ctx.save();
	ctx.rotate(rot);
	if (land) {
		ctx.save(); ctx.scale(k, k);
		ctx.fillStyle = 'rgba(70, 92, 80, 0.5)'; ctx.fill(land, 'evenodd');
		ctx.strokeStyle = 'rgba(165, 200, 215, 0.55)'; ctx.lineWidth = (o.big ? 1.2 : 1) * dpr / k; ctx.stroke(land);
		ctx.restore();
	}
	if (rain && !o.dark) { ctx.imageSmoothingEnabled = true; ctx.drawImage(rain, -W.HALF_KM * k, -W.HALF_KM * k, W.N * W.CELL_KM * k, W.N * W.CELL_KM * k); }
	// Rings
	ctx.strokeStyle = 'rgba(143, 179, 196, 0.35)'; ctx.lineWidth = 1 * dpr;
	for (const f of [0.5, 1]) { ctx.beginPath(); ctx.arc(0, 0, R * f - (f === 1 ? 1.5 * dpr : 0), 0, Math.PI * 2); ctx.stroke(); }
	// Storm tracks: an arrow for 30 minutes' travel.
	for (const c of o.cells || []) {
		if (Math.hypot(c.east, c.north) > o.rangeKm * 1.05) continue;
		const x = c.east * k, y = -c.north * k, dx = c.vx * 30 * k, dy = -c.vy * 30 * k, len = Math.hypot(dx, dy);
		ctx.strokeStyle = ctx.fillStyle = c.storm ? '#ffe7b8' : 'rgba(233, 246, 255, 0.85)';
		ctx.lineWidth = (c.storm ? 1.6 : 1.1) * dpr;
		if (len > 3 * dpr) {
			ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + dx, y + dy); ctx.stroke();
			const a = Math.atan2(dy, dx), hl = Math.min(6 * dpr, len * 0.6);
			ctx.beginPath(); ctx.moveTo(x + dx, y + dy); ctx.lineTo(x + dx - hl * Math.cos(a - 0.5), y + dy - hl * Math.sin(a - 0.5)); ctx.lineTo(x + dx - hl * Math.cos(a + 0.5), y + dy - hl * Math.sin(a + 0.5)); ctx.closePath(); ctx.fill();
		}
		if (c.storm) { ctx.beginPath(); ctx.arc(x, y, 2.2 * dpr, 0, Math.PI * 2); ctx.fill(); }
	}
	// North
	ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
	ctx.fillStyle = '#ff9c86'; ctx.font = `700 ${Math.round(10 * dpr)}px system-ui, sans-serif`;
	ctx.fillText('N', 0, -R + 8 * dpr);
	ctx.restore();
	// The view's wedge (in screen terms: the heading minus what is at the top).
	if (o.view) {
		const a = (o.view.az - (o.up || 0)) * DEG - Math.PI / 2, h = (o.view.fov / 2) * DEG;
		ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, R, a - h, a + h); ctx.closePath();
		ctx.fillStyle = 'rgba(76, 242, 255, 0.10)'; ctx.fill();
		ctx.strokeStyle = 'rgba(76, 242, 255, 0.45)'; ctx.lineWidth = 1 * dpr;
		ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(R * Math.cos(a - h), R * Math.sin(a - h)); ctx.moveTo(0, 0); ctx.lineTo(R * Math.cos(a + h), R * Math.sin(a + h)); ctx.stroke();
	}
	// You
	ctx.fillStyle = '#4cf2ff'; ctx.beginPath(); ctx.arc(0, 0, 2.6 * dpr, 0, Math.PI * 2); ctx.fill();
	if (o.dark) { ctx.fillStyle = 'rgba(143, 179, 196, 0.9)'; ctx.font = `${Math.round(10 * dpr)}px system-ui, sans-serif`; ctx.fillText(o.darkText || 'No radar', 0, R * 0.45); }
	// The range
	if (o.big) { ctx.fillStyle = 'rgba(143, 179, 196, 0.9)'; ctx.font = `${Math.round(11 * dpr)}px system-ui, sans-serif`; ctx.textAlign = 'left'; ctx.fillText(dist(o.rangeKm / 2, { short: true }), R * 0.5 * 0.72 + 3 * dpr, R * 0.5 * 0.72); ctx.fillText(dist(o.rangeKm, { short: true }), R * 0.72 + 3 * dpr, R * 0.72); }
	ctx.restore();
}
// The colour key, as a strip.
export function drawLegend(cv) {
	const r0 = cv.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2), w = Math.round(r0.width * dpr), h = Math.round(r0.height * dpr);
	if (!w || !h) return;
	cv.width = w; cv.height = h;
	const ctx = cv.getContext('2d');
	for (let x = 0; x < w; x++) { const z = 12 + (x / w) * (63 - 12), c = W.color(z); ctx.fillStyle = `rgb(${c[0]},${c[1]},${c[2]})`; ctx.fillRect(x, 0, 1, h); }
}
