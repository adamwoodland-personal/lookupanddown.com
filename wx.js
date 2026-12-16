// The rain and storms setting: the sums, with no DOM and no three.js, so they run under Node
// too (ReferenceFiles/lookupanddown-weather/core-test.mjs).
//
// The radar comes from RainViewer's free Weather Maps API (personal and educational use, credited with
// a link): the last two hours of the world's national radars, every 10 minutes, as map tiles. Its free
// tier now sends one colour scheme only ("Universal Blue") and stops at zoom 7; a 512-pixel tile at
// zoom 6 is the same detail as zoom 7's, about 1 km a pixel at Brisbane, so four of them cover 200 km
// round the place the view is from. Each tile's colours are turned back into radar strength (dBZ) with
// RainViewer's published colour table, read from the PNG's own bytes (decodePng: the browser's canvas
// would alter semi-transparent colours), then laid on a 400 × 400 km grid centred on the place, 1 km a
// cell, north up.
//
// From the last hour's six frames the page works out where the rain is going: the grid is cut into
// 40 km blocks, and each block is matched 20 minutes later (a coarse search, then a fine one, then a
// sub-cell fit), giving a velocity per block; their median smooths out the odd mismatch, and blocks
// with no rain borrow from their neighbours or the overall drift. Moving the latest frame along those
// velocities gives "now" (the latest frame is 5 to 15 minutes old) and the next hour, and following
// them backwards from the place says when rain will reach it. This is the simplest kind of radar
// nowcast: it assumes the rain keeps its shape and speed, which storms don't for long, so beyond about
// an hour it is a guess.
//
// Storms: every patch of 35 dBZ and more (about 5 mm of rain an hour) is a cell; one reaching 45 dBZ
// (about 25 mm an hour) is a thunderstorm (lightning likely: such cores nearly always mean a charged
// cloud), and 55 dBZ (100 mm an hour) an intense one, where hail is possible. Radar doesn't measure how
// tall a storm is here, so its height is estimated from its strength (topKm): weak rain reaches about
// 4 km, a strong storm 12 to 15 km, as summer storms do.

export const TILE = 512, Z = 6;          // RainViewer tiles: 512 px at zoom 6
export const N = 400, CELL_KM = 1;       // the grid: 400 × 400 cells of 1 km
export const HALF_KM = N * CELL_KM / 2;  // 200 km each way
export const FRAMES = 7;                 // the last hour, 10 minutes apart
export const STEP_MIN = 10;
export const API = 'https://api.rainviewer.com/public/weather-maps.json';
export const tileUrl = (host, path, x, y) => `${host}${path}/${TILE}/${Z}/${x}/${y}/2/0_0.png`;
export const coverageUrl = (x, y) => `https://tilecache.rainviewer.com/v2/coverage/0/${TILE}/${Z}/${x}/${y}/0/0_0.png`;
const R_EARTH = 6371;
export const R_EFF = 8500; // the radius light seems to follow, bent by the air (4/3 of the Earth's)
const DEG = Math.PI / 180;

// ---- PNG ----------------------------------------------------------------------------------------------
// 8-bit greyscale, RGB, palette, grey + alpha or RGBA, not interlaced (RainViewer sends RGBA), to RGBA.
async function inflate(bytes) {
	const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
	return new Uint8Array(await new Response(s).arrayBuffer());
}
export async function decodePng(buf) {
	const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
	const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
	if (b.length < 33 || SIG.some((v, i) => b[i] !== v)) throw new Error('not a PNG');
	const u32 = (p) => ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;
	let p = 8, w = 0, h = 0, depth = 0, ct = 0, il = 0, plte = null, trns = null;
	const idat = [];
	while (p + 8 <= b.length) {
		const len = u32(p), type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]), d = b.subarray(p + 8, p + 8 + len);
		if (type === 'IHDR') { w = u32(p + 8); h = u32(p + 12); depth = d[8]; ct = d[9]; il = d[12]; }
		else if (type === 'PLTE') plte = d;
		else if (type === 'tRNS') trns = d;
		else if (type === 'IDAT') idat.push(d);
		else if (type === 'IEND') break;
		p += 12 + len;
	}
	const bpp = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ct];
	if (!w || !h || depth !== 8 || il || !bpp || (ct === 3 && !plte)) throw new Error('unsupported PNG');
	let total = 0;
	for (const d of idat) total += d.length;
	const z = new Uint8Array(total);
	let o = 0;
	for (const d of idat) { z.set(d, o); o += d.length; }
	const raw = await inflate(z), stride = w * bpp;
	if (raw.length < h * (stride + 1)) throw new Error('short PNG');
	const px = new Uint8Array(h * stride);
	for (let y = 0; y < h; y++) {
		const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, row = y * stride, prev = row - stride;
		for (let x = 0; x < stride; x++) {
			const a = x >= bpp ? px[row + x - bpp] : 0, up = y ? px[prev + x] : 0, c = x >= bpp && y ? px[prev + x - bpp] : 0;
			let v = raw[src + x];
			if (f === 1) v += a;
			else if (f === 2) v += up;
			else if (f === 3) v += (a + up) >> 1;
			else if (f === 4) { const pp = a + up - c, pa = Math.abs(pp - a), pb = Math.abs(pp - up), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c; }
			px[row + x] = v;
		}
	}
	if (ct === 6) return { w, h, rgba: px };
	const rgba = new Uint8Array(w * h * 4);
	for (let i = 0; i < w * h; i++) {
		let r, g, bl, al = 255;
		if (ct === 0) { r = g = bl = px[i]; }
		else if (ct === 4) { r = g = bl = px[i * 2]; al = px[i * 2 + 1]; }
		else if (ct === 2) { r = px[i * 3]; g = px[i * 3 + 1]; bl = px[i * 3 + 2]; }
		else { const k = px[i]; r = plte[k * 3]; g = plte[k * 3 + 1]; bl = plte[k * 3 + 2]; al = trns && k < trns.length ? trns[k] : 255; }
		rgba.set([r, g, bl, al], i * 4);
	}
	return { w, h, rgba };
}

// ---- RainViewer's "Universal Blue" colours, back to dBZ --------------------------------------------------------
// From rainviewer.com/files/rainviewer_api_colors_table.csv (rain; snow isn't asked for). -10 to 14 dBZ are
// a see-through grey (drizzle and clutter), 15-34 blues, 35-44 yellow to orange, 45-54 reds, 55-64
// pinks, 65-74 white; 75 and over all one green.
const UB = '63615914 66635a19 69665c1e 6c685d24 6f6b5f29 726e612e 75706234 78736439 7c75653e 7f786744 827b6949 857d6a4e 88806c54 8b826d59 8e856f5e 92887164 9e93756e aa9e7978 b6a97e82 c2b4828c cec08796 d2c48ba0 d6c88faa dacc93b4 ded097be '
	+ '88ddeeff 6cd1ebff 51c5e8ff 36bae5ff 1baee2ff 00a3e0ff 009ad5ff 0091caff 0088bfff 007fb4ff 0077aaff 0070a3ff 00699cff 006295ff 005b8eff 005588ff 005180ff 004e78ff 004a70ff 004768ff '
	+ 'ffee00ff ffe000ff ffd200ff ffc500ff ffb700ff ffaa00ff ff9f00ff ff9500ff ff8b00ff ff8100ff ff4400ff f23600ff e62800ff d91b00ff cd0d00ff c10000ff a80000ff 8f0000ff 760000ff 5d0000ff '
	+ 'ffaaffff ff9fffff ff95ffff ff8bffff ff81ffff ff77ffff ff6cffff ff62ffff ff58ffff ff4effff ffffffff';
export const PALETTE = UB.trim().split(/\s+/).map((h, i) => ({ dbz: Math.min(-10 + i, 65), rgba: [0, 2, 4, 6].map((k) => parseInt(h.slice(k, k + 2), 16)) }));
PALETTE.push({ dbz: 75, rgba: [0, 255, 0, 255] });
const exact = new Map(), near = new Map();
for (const e of PALETTE) { const k = ((e.rgba[0] << 24) | (e.rgba[1] << 16) | (e.rgba[2] << 8) | e.rgba[3]) >>> 0; if (!exact.has(k)) exact.set(k, e.dbz); }
// A colour's dBZ: exact, else the nearest table colour (edges blended by the tile renderer). Clear → 0.
export function dbzOfColor(r, g, b, a) {
	if (a < 8) return 0;
	const k = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
	let v = exact.get(k);
	if (v !== undefined) return v;
	v = near.get(k);
	if (v !== undefined) return v;
	let best = 0, bd = Infinity;
	for (const e of PALETTE) {
		const c = e.rgba, d = (c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2 + 2 * (c[3] - a) ** 2;
		if (d < bd) { bd = d; best = e.dbz; }
	}
	if (near.size < 50000) near.set(k, best);
	return best;
}
// A whole tile: dBZ per pixel, Float32; anything under 5 dBZ (clutter, the faintest drizzle) is 0.
export function tileDbz(rgba) {
	const n = rgba.length / 4, out = new Float32Array(n);
	for (let i = 0; i < n; i++) {
		const a = rgba[i * 4 + 3];
		if (a < 8) continue;
		const z = dbzOfColor(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2], a);
		out[i] = z >= 5 ? z : 0;
	}
	return out;
}
// The coverage tiles: radar reaches where they are see-through (a dark veil lies over the rest).
export function tileCoverage(rgba) {
	const n = rgba.length / 4, out = new Uint8Array(n);
	for (let i = 0; i < n; i++) out[i] = rgba[i * 4 + 3] < 64 ? 1 : 0;
	return out;
}

// ---- Glitches -------------------------------------------------------------------------------------------------------
// The radar now and then shows a small square block of "storm" for a frame or two: on 11 Dec 2026 at
// 06:10 UTC a 4 × 7 km rectangle of 60 dBZ over Moreton Bay, gone the next frame, and others like it
// round Brisbane that afternoon (some coming back at one spot, like clutter). They are small (15 to 31
// km² of rain), and either come from nowhere (no rain of 25 dBZ or more within 15 km ten minutes before)
// or are blocky (half or more of their pixels the same strength as the ones right and below: real cores
// were 0.1 to 0.4), while the real storms that started in those frames were 60 km² and more and smooth.
// So a patch of rain of 25 dBZ and more, with a core of 45 and more, of 40 km² or less, that is new or
// blocky is dropped from that frame (with the weak rain within 3 km of it). A real small storm that pops
// up is missed for its first frame.
// frames: oldest … latest grids (null for a missing one), cleaned in place; returns how many were dropped.
export function clean(frames) {
	const R = Math.round(15 / CELL_KM);
	let dropped = 0;
	for (let k = frames.length - 1; k >= 0; k--) {
		const g = frames[k], prev = k ? frames[k - 1] : null;
		if (!g) continue;
		// Summed-area table of the previous frame's rain of 25 dBZ and more.
		const S = new Int32Array((N + 1) * (N + 1));
		if (prev) for (let j = 0; j < N; j++) { let row = 0; for (let i = 0; i < N; i++) { row += prev[j * N + i] >= 25 ? 1 : 0; S[(j + 1) * (N + 1) + i + 1] = S[j * (N + 1) + i + 1] + row; } }
		const near = (i, j) => { const x0 = Math.max(0, i - R), y0 = Math.max(0, j - R), x1 = Math.min(N, i + R + 1), y1 = Math.min(N, j + R + 1); return S[y1 * (N + 1) + x1] - S[y0 * (N + 1) + x1] - S[y1 * (N + 1) + x0] + S[y0 * (N + 1) + x0] > 0; };
		const seen = new Uint8Array(N * N), stack = [];
		for (let s = 0; s < N * N; s++) {
			if (seen[s] || g[s] < 25) continue;
			const px = [];
			let max = 0, before = false;
			seen[s] = 1; stack.push(s);
			while (stack.length) {
				const c = stack.pop(), i = c % N, j = (c / N) | 0;
				px.push(c);
				if (g[c] > max) max = g[c];
				for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
					const x = i + di, y = j + dj;
					if (x < 0 || y < 0 || x >= N || y >= N) continue;
					const q = y * N + x;
					if (!seen[q] && g[q] >= 25) { seen[q] = 1; stack.push(q); }
				}
			}
			if (max < STORM_DBZ || px.length * CELL_KM * CELL_KM > 40) continue;
			if (prev) { for (const c of px) if (near(c % N, (c / N) | 0)) { before = true; break; } }
			else before = true; // (the oldest frame: nothing to compare with)
			let same = 0, tot = 0;
			const inside = new Set(px);
			for (const c of px) if (inside.has(c + 1) && inside.has(c + N)) { tot++; if (g[c + 1] === g[c] && g[c + N] === g[c]) same++; }
			const blocky = tot >= 4 && same / tot >= 0.5;
			if (before && !blocky) continue;
			// Out, with the weaker rain right round it (within 3 km).
			for (const c of px) {
				const i = c % N, j = (c / N) | 0;
				for (let dj = -3; dj <= 3; dj++) for (let di = -3; di <= 3; di++) { const x = i + di, y = j + dj; if (x >= 0 && y >= 0 && x < N && y < N) g[y * N + x] = 0; }
			}
			dropped++;
		}
	}
	return dropped;
}

// ---- Rain rate and words ------------------------------------------------------------------------------------------
// Marshall-Palmer: Z = 200 R^1.6 (R in mm an hour).
export const rainRate = (dbz) => (dbz <= 0 ? 0 : Math.pow(Math.pow(10, dbz / 10) / 200, 1 / 1.6));
export function rainWord(dbz) {
	return dbz >= 55 ? 'extreme rain' : dbz >= 50 ? 'very heavy rain' : dbz >= 40 ? 'heavy rain' : dbz >= 30 ? 'moderate rain' : dbz >= 18 ? 'light rain' : 'drizzle';
}
// A storm's likely top, from its strength (see the top of the file): km.
export const topKm = (dbz) => Math.max(2.5, Math.min(15, 1.5 + 0.23 * (dbz - 5)));
export const CELL_DBZ = 35, STORM_DBZ = 45, HAIL_DBZ = 55, RAIN_DBZ = 18;
export function cellKind(maxDbz) {
	return maxDbz >= HAIL_DBZ ? { name: 'Intense thunderstorm', storm: true, hail: true }
		: maxDbz >= 50 ? { name: 'Strong thunderstorm', storm: true, hail: false }
		: maxDbz >= STORM_DBZ ? { name: 'Thunderstorm', storm: true, hail: false }
		: maxDbz >= 40 ? { name: 'Heavy shower', storm: false, hail: false }
		: { name: 'Shower', storm: false, hail: false };
}
const POINTS = ['north', 'north-north-east', 'north-east', 'east-north-east', 'east', 'east-south-east', 'south-east', 'south-south-east', 'south', 'south-south-west', 'south-west', 'west-south-west', 'west', 'west-north-west', 'north-west', 'north-north-west'];
export const pointWord = (az) => POINTS[Math.round(((az % 360) + 360) % 360 / 22.5) % 16];
export const bearing = (east, north) => ((Math.atan2(east, north) / DEG) + 360) % 360;

// ---- The grid round a place --------------------------------------------------------------------------------------
// Cell (i, j): i east, j south (row 0 is the north edge); its middle is east(i) km east and north(j) km north
// of the place. Each cell takes the tile pixel under its middle (azimuthal equidistant about the place, on
// a sphere), so the grid is true to distance and direction from the place, as the sky view needs.
export const eastOf = (i) => (i + 0.5 - N / 2) * CELL_KM;
export const northOf = (j) => (N / 2 - j - 0.5) * CELL_KM;
function worldPx(lat, lon) {
	const n = (1 << Z) * TILE, s = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * DEG);
	return { X: ((lon + 180) / 360) * n, Y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n };
}
export function destination(lat, lon, east, north) {
	const d = Math.hypot(east, north) / R_EARTH, th = Math.atan2(east, north), f1 = lat * DEG;
	const f2 = Math.asin(Math.sin(f1) * Math.cos(d) + Math.cos(f1) * Math.sin(d) * Math.cos(th));
	const l2 = lon * DEG + Math.atan2(Math.sin(th) * Math.sin(d) * Math.cos(f1), Math.cos(d) - Math.sin(f1) * Math.sin(f2));
	return { lat: f2 / DEG, lon: ((l2 / DEG + 540) % 360) - 180 };
}
// The other way: km east and north of (lat0, lon0) for a point, on the same azimuthal equidistant map.
export function localKm(lat0, lon0, lat, lon) {
	const f1 = lat0 * DEG, f2 = lat * DEG, dl = (lon - lon0) * DEG;
	const c = Math.sin(f1) * Math.sin(f2) + Math.cos(f1) * Math.cos(f2) * Math.cos(dl), d = Math.acos(Math.max(-1, Math.min(1, c))) * R_EARTH;
	const th = Math.atan2(Math.sin(dl) * Math.cos(f2), Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl));
	return [d * Math.sin(th), d * Math.cos(th)];
}
// The tiles the grid needs, and for each cell the tile pixel it takes: slot × TILE² + row × TILE + column, or −1.
export function layout(lat, lon) {
	const tiles = [], key = new Map(), idx = new Int32Array(N * N).fill(-1), n = 1 << Z;
	for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
		const p = destination(lat, lon, eastOf(i), northOf(j)), w = worldPx(p.lat, p.lon);
		const tx = ((Math.floor(w.X / TILE) % n) + n) % n, ty = Math.floor(w.Y / TILE);
		if (ty < 0 || ty >= n) continue;
		const k = tx * 1000 + ty;
		let slot = key.get(k);
		if (slot === undefined) { slot = tiles.length; key.set(k, slot); tiles.push({ x: tx, y: ty }); }
		const px = Math.min(TILE - 1, Math.floor(w.X - Math.floor(w.X / TILE) * TILE)), py = Math.min(TILE - 1, Math.floor(w.Y - ty * TILE));
		idx[j * N + i] = slot * TILE * TILE + py * TILE + px;
	}
	return { lat, lon, tiles, idx };
}
// The grid from one frame's tiles (an array by slot; a missing tile leaves its cells at 0). Any typed array.
export function gather(lay, perSlot, out = new Float32Array(N * N)) {
	const T2 = TILE * TILE;
	for (let c = 0; c < N * N; c++) {
		const k = lay.idx[c];
		if (k < 0) { out[c] = 0; continue; }
		const t = perSlot[(k / T2) | 0];
		out[c] = t ? t[k % T2] : 0;
	}
	return out;
}

// ---- Where the rain is going ---------------------------------------------------------------------------------------
// Velocities are km a minute: vx east, vy north.
//
// First the overall drift: the whole grid 20 and 30 minutes later, shifted every way up to about 100 km
// an hour (on a 4 km grid, then to the 2 km cell, then a sub-cell fit), the best match for each pair of
// frames, and the median of those. Scattered summer storms grow and die within half an hour, so smaller
// blocks matched on their own wander (tried first: on the 11 Dec 2026 storms 40 km blocks forecast
// worse than not moving the rain at all, while the overall drift did better than both). Then, for each
// of nine overlapping 200 km regions (3 × 3), the same match searched close to the overall drift; a
// region's own drift counts in proportion to how much rain it has and how well its pairs agree, so a
// region with a few showers keeps the overall drift.
const M = N / 2, Q = N / 4;              // the 2 km and 4 km grids' sizes
const RC = [-120, 0, 120], RW = 100;     // region middles (km) and size (2 km cells: 200 km)
const strength = (z) => Math.max(0, Math.min(43, z - 12)) / 43;
function shrink(src, n, out) {        // average 2 × 2 (src n×n → out n/2 × n/2)
	const m = n / 2;
	for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
		const a = 2 * j * n + 2 * i;
		out[j * m + i] = (src[a] + src[a + 1] + src[a + n] + src[a + n + 1]) / 4;
	}
	return out;
}
function levels(grid) {
	const g1 = new Float32Array(N * N);
	for (let c = 0; c < N * N; c++) g1[c] = strength(grid[c]);
	const g2 = shrink(g1, N, new Float32Array(M * M));
	return { g2, g4: shrink(g2, M, new Float32Array(Q * Q)) };
}
// Sum of squared differences between A's window [x0, x1) × [y0, y1) and B shifted by (sx, sy), over the
// cells where either has rain (n: the grids' size). The windows keep a margin, so B is never read off the edge.
function ssd(A, B, n, x0, y0, x1, y1, sx, sy) {
	let s = 0;
	for (let y = y0; y < y1; y++) {
		const ra = y * n, rb = (y + sy) * n + sx;
		for (let x = x0; x < x1; x++) { const a = A[ra + x], b = B[rb + x]; if (a || b) { const d = a - b; s += d * d; } }
	}
	return s;
}
// The shift that best carries a window of A (2 km cells) onto B: searched within ±r4 four-km cells of
// (cx, cy), then to the 2 km cell, then a sub-cell fit. { x, y } in 2 km cells (y runs south), with how
// clear the best is (its score over the search's median: small is clear), or null for no rain.
function bestShift(A, B, win, r4, cx = 0, cy = 0) {
	const m4 = r4 + Math.max(Math.abs(cx), Math.abs(cy)) + 1;
	const x0 = Math.max(win.x0 >> 1, m4), y0 = Math.max(win.y0 >> 1, m4), x1 = Math.min(win.x1 >> 1, Q - m4), y1 = Math.min(win.y1 >> 1, Q - m4);
	if (x1 - x0 < 4 || y1 - y0 < 4) return null;
	let best = Infinity, bx = cx, by = cy;
	const all = [];
	for (let sy = cy - r4; sy <= cy + r4; sy++) for (let sx = cx - r4; sx <= cx + r4; sx++) {
		const s = ssd(A.g4, B.g4, Q, x0, y0, x1, y1, sx, sy);
		all.push(s);
		if (s < best) { best = s; bx = sx; by = sy; }
	}
	all.sort((a, b) => a - b);
	const med = all[all.length >> 1];
	if (!(med > 0)) return null;
	const m2 = 2 * m4 + 3;
	const X0 = Math.max(win.x0, m2), Y0 = Math.max(win.y0, m2), X1 = Math.min(win.x1, M - m2), Y1 = Math.min(win.y1, M - m2);
	const S = (x, y) => ssd(A.g2, B.g2, M, X0, Y0, X1, Y1, x, y);
	let fx = 2 * bx, fy = 2 * by, fb = S(fx, fy);
	for (let y = 2 * by - 2; y <= 2 * by + 2; y++) for (let x = 2 * bx - 2; x <= 2 * bx + 2; x++) { const s = S(x, y); if (s < fb) { fb = s; fx = x; fy = y; } }
	const sub = (m, c, p) => { const den = m - 2 * c + p; return den > 1e-9 ? Math.max(-0.5, Math.min(0.5, (m - p) / (2 * den))) : 0; };
	return { x: fx + sub(S(fx - 1, fy), fb, S(fx + 1, fy)), y: fy + sub(S(fx, fy - 1), fb, S(fx, fy + 1)), clear: best / med };
}
const median = (a) => { const s = [...a].sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; };
const clamp01 = (x) => Math.max(0, Math.min(1, x));
// The motion from frames oldest … latest, STEP_MIN apart (null for a frame that didn't arrive):
// { global: { vx, vy, n (pairs that matched), spread (km/h) }, field: { fx, fy, w } (3 × 3 regions, row 0
// north, column 0 west; w how much each region's own drift counts), vx, vy (per 1 km cell) }.
export function motion(frames) {
	const lv = frames.map((f) => (f ? levels(f) : null)), pairs = [];
	for (const gap of [2, 3]) for (let k = 0; k + gap < lv.length; k++) {
		if (lv[k] && lv[k + gap]) pairs.push({ a: lv[k], b: lv[k + gap], dt: gap * STEP_MIN, r4: Math.ceil(gap * STEP_MIN * 1.7 / 4) });
	}
	const toV = (s, dt) => ({ vx: s.x * 2 / dt, vy: -s.y * 2 / dt });
	const gv = [];
	for (const p of pairs) {
		const s = bestShift(p.a, p.b, { x0: 0, y0: 0, x1: M, y1: M }, p.r4);
		if (s && s.clear < 0.8) { p.s = s; gv.push(toV(s, p.dt)); }
	}
	const gx = median(gv.map((v) => v.vx)), gy = median(gv.map((v) => v.vy));
	const spread = gv.length ? median(gv.map((v) => Math.hypot(v.vx - gx, v.vy - gy))) * 60 : 0;
	const global = { vx: gx, vy: gy, n: gv.length, spread };
	const fx = new Float32Array(9).fill(gx), fy = new Float32Array(9).fill(gy), w = new Float32Array(9);
	if (gv.length) {
		for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
			// The region's middle in 2 km cells (row 0 is the north, so its middle is RC[2] = 120 km north).
			const ci = M / 2 + RC[c] / 2, cj = M / 2 - RC[2 - r] / 2;
			const win = { x0: Math.round(ci - RW / 2), y0: Math.round(cj - RW / 2), x1: Math.round(ci + RW / 2), y1: Math.round(cj + RW / 2) };
			let rain = 0;
			const A0 = pairs.find((p) => p.s);
			for (let y = Math.max(0, win.y0); y < Math.min(M, win.y1); y++) for (let x = Math.max(0, win.x0); x < Math.min(M, win.x1); x++) if (A0.a.g2[y * M + x] > 0.15) rain++;
			const vs = [];
			for (const p of pairs) {
				if (!p.s) continue;
				const s = bestShift(p.a, p.b, win, 3, Math.round(p.s.x / 2), Math.round(p.s.y / 2));
				if (s && s.clear < 0.8) vs.push(toV(s, p.dt));
			}
			if (vs.length < 3) continue;
			const mx = median(vs.map((v) => v.vx)), my = median(vs.map((v) => v.vy)), mad = median(vs.map((v) => Math.hypot(v.vx - mx, v.vy - my))) * 60;
			const k = r * 3 + c, wk = clamp01(1 - mad / 10) * clamp01(rain / 200) * clamp01((vs.length - 2) / 4);
			w[k] = wk; fx[k] = gx + wk * (mx - gx); fy[k] = gy + wk * (my - gy);
		}
	}
	const field = { fx, fy, w };
	const vx = new Float32Array(N * N), vy = new Float32Array(N * N);
	for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
		const v = fieldAt(field, eastOf(i), northOf(j));
		vx[j * N + i] = v.vx; vy[j * N + i] = v.vy;
	}
	return { global, field, vx, vy };
}
// The field at a point (km east, north of the place): bilinear between the region middles, clamped.
function fieldAt(F, east, north) {
	const gi = Math.max(0, Math.min(1.999, (east - RC[0]) / (RC[1] - RC[0]))), gj = Math.max(0, Math.min(1.999, (RC[2] - north) / (RC[1] - RC[0])));
	const i0 = Math.floor(gi), j0 = Math.floor(gj), a = gi - i0, c = gj - j0, k = j0 * 3 + i0;
	const lerp = (A) => (A[k] * (1 - a) + A[k + 1] * a) * (1 - c) + (A[k + 3] * (1 - a) + A[k + 4] * a) * c;
	return { vx: lerp(F.fx), vy: lerp(F.fy) };
}
export const velocityAt = (mo, east, north) => fieldAt(mo.field, east, north);
// A grid's value at a point (km east, north), bilinear; 0 outside.
export function sample(g, east, north) {
	const x = east / CELL_KM + N / 2 - 0.5, y = N / 2 - 0.5 - north / CELL_KM;
	if (x < 0 || y < 0 || x > N - 1 || y > N - 1) return 0;
	const i = Math.floor(x), j = Math.floor(y), a = x - i, c = y - j, k = j * N + i;
	const i1 = i < N - 1 ? 1 : 0, j1 = j < N - 1 ? N : 0;
	return (g[k] * (1 - a) + g[k + i1] * a) * (1 - c) + (g[k + j1] * (1 - a) + g[k + j1 + i1] * a) * c;
}
// The grid moved on by `minutes` (negative: back) along the motion: each cell takes what was upwind
// (midpoint back-trajectory).
export function advect(src, mo, minutes, out = new Float32Array(N * N)) {
	if (!minutes) { out.set(src); return out; }
	for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
		const c = j * N + i, e = eastOf(i), n = northOf(j);
		const h = velocityAt(mo, e - mo.vx[c] * minutes / 2, n - mo.vy[c] * minutes / 2);
		out[c] = sample(src, e - h.vx * minutes, n - h.vy * minutes);
	}
	return out;
}
// Between two frames gapMin apart (f = 0 … 1), each moved towards the moment so the rain slides rather
// than fades.
export function between(a, b, f, mo, out = new Float32Array(N * N), tmp = new Float32Array(N * N), gapMin = STEP_MIN) {
	if (f <= 0.001) return out === a ? out : (out.set(a), out);
	if (f >= 0.999) return out === b ? out : (out.set(b), out);
	advect(a, mo, f * gapMin, out);
	advect(b, mo, -(1 - f) * gapMin, tmp);
	for (let c = 0; c < N * N; c++) out[c] = out[c] * (1 - f) + tmp[c] * f;
	return out;
}

// ---- Storm cells -------------------------------------------------------------------------------------------------------
// Each 8-connected patch of CELL_DBZ and more, at least 3 km²: its heaviest point (where it is), its size,
// its motion, and where it goes from the place's point of view, from its own pixels: whether any comes
// within 2 km (and when), else how close it passes and when, or that it is moving away.
export function cells(grid, mo, maxMin = 120) {
	const lab = new Int32Array(N * N).fill(-1), out = [], stack = [];
	for (let s = 0; s < N * N; s++) {
		if (lab[s] >= 0 || grid[s] < CELL_DBZ) continue;
		const id = out.length, px = [];
		lab[s] = id; stack.push(s);
		while (stack.length) {
			const c = stack.pop(), i = c % N, j = (c / N) | 0;
			px.push(c);
			for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
				const x = i + di, y = j + dj;
				if (x < 0 || y < 0 || x >= N || y >= N) continue;
				const k = y * N + x;
				if (lab[k] < 0 && grid[k] >= CELL_DBZ) { lab[k] = id; stack.push(k); }
			}
		}
		if (px.length < 3) { for (const c of px) lab[c] = -2; continue; }
		let max = 0, at = px[0], sw = 0, se = 0, sn = 0;
		for (const c of px) { const z = grid[c], w = Math.pow(10, z / 10); if (z > max) { max = z; at = c; } sw += w; se += w * eastOf(c % N); sn += w * northOf((c / N) | 0); }
		const east = eastOf(at % N), north = northOf((at / N) | 0), v = velocityAt(mo, se / sw, sn / sw), sp = Math.hypot(v.vx, v.vy);
		// From its pixels: now within 2 km? Else the closest any comes, and the first to come within 2 km.
		let nearNow = Infinity, cpa = Infinity, cpaT = 0, arrive = Infinity;
		for (const c of px) {
			const e = eastOf(c % N), n = northOf((c / N) | 0), d0 = Math.hypot(e, n);
			if (d0 < nearNow) nearNow = d0;
			if (sp < 0.03) continue;
			const t = Math.max(0, -(e * v.vx + n * v.vy) / (sp * sp)), d = Math.hypot(e + v.vx * t, n + v.vy * t);
			if (d < cpa) { cpa = d; cpaT = t; }
			if (d <= 2) { const tin = t - Math.sqrt(Math.max(0, 4 - d * d)) / sp; if (tin < arrive) arrive = Math.max(0, tin); }
		}
		const kind = cellKind(max), dist = Math.hypot(east, north);
		let track;
		if (nearNow <= 2) track = { kind: 'here' };
		else if (sp < 0.03) track = { kind: 'still' };
		else if (arrive <= maxMin) track = { kind: 'coming', min: arrive };
		else if (cpaT <= 1 || cpa >= nearNow - 1) track = { kind: 'away' };
		else if (cpaT > maxMin) track = { kind: 'far' };
		else {
			let ex = 0, ny = 0, bd = Infinity; // the side it passes on: where its nearest pixel is at that moment
			for (const c of px) { const e = eastOf(c % N) + v.vx * cpaT, n = northOf((c / N) | 0) + v.vy * cpaT, d = Math.hypot(e, n); if (d < bd) { bd = d; ex = e; ny = n; } }
			const sideAz = bearing(ex, ny);
			track = { kind: 'passing', km: cpa, min: cpaT, side: pointWord(sideAz), sideAz };
		}
		out.push({ id, east, north, km: dist, az: bearing(east, north), edgeKm: nearNow, maxDbz: Math.round(max), areaKm2: px.length * CELL_KM * CELL_KM,
			vx: v.vx, vy: v.vy, kmh: sp * 60, heading: bearing(v.vx, v.vy), top: topKm(max), ...kind, track, px: px.length });
	}
	// The ones to name first: coming your way, then the strongest, then the nearest.
	const rank = (c) => (c.track.kind === 'here' ? 0 : c.track.kind === 'coming' ? 1 : 2) * 1000 - c.maxDbz * 5 + c.km * 0.5;
	const order = [...out].sort((a, b) => rank(a) - rank(b));
	return { list: order.filter((c) => c.km <= HALF_KM), lab }; // (the grid's corners, past 200 km, are left out)
}

// ---- Here: when will it rain? -----------------------------------------------------------------------------------------
// The rain over the place from now to `ahead` minutes on, following the motion back from it (the latest
// frame is `ageMin` old). Each step takes the heaviest rain within about 2 km of the trajectory point.
export function here(latest, ageMin, mo, ahead = 90, step = 5) {
	const series = [], age = Math.max(0, Math.round(ageMin));
	let e = 0, n = 0;
	// One minute at a time back along the motion; every `step` minutes from now, the rain there.
	for (let back = 0; back <= age + ahead; back++) {
		if (back >= age && (back - age) % step === 0) {
			let m = 0;
			for (const [de, dn] of [[0, 0], [1.5, 0], [-1.5, 0], [0, 1.5], [0, -1.5]]) m = Math.max(m, sample(latest, e + de, n + dn));
			series.push({ min: back - age, dbz: m });
		}
		const v = velocityAt(mo, e, n);
		e -= v.vx; n -= v.vy;
	}
	const now = series[0] ? series[0].dbz : 0;
	const first = series.find((s) => s.dbz >= RAIN_DBZ) || null;
	let ease = null;
	if (now >= RAIN_DBZ) { const k = series.findIndex((s) => s.dbz < RAIN_DBZ - 3); ease = k > 0 ? series[k].min : null; }
	const peakAfter = (from) => series.filter((s) => s.min >= from && s.min <= from + 30).reduce((m, s) => Math.max(m, s.dbz), 0);
	return { series, now, raining: now >= RAIN_DBZ, arrive: first && first.min > 0 ? first.min : null, ease, peak: first ? peakAfter(first.min) : 0 };
}
// The nearest rain of RAIN_DBZ or more: km and bearing, or null.
export function nearestRain(grid) {
	let best = Infinity, at = -1;
	for (let c = 0; c < N * N; c++) {
		if (grid[c] < RAIN_DBZ) continue;
		const d = Math.hypot(eastOf(c % N), northOf((c / N) | 0));
		if (d < best) { best = d; at = c; }
	}
	return at < 0 ? null : { km: best, az: bearing(eastOf(at % N), northOf((at / N) | 0)) };
}

// ---- For the sky view --------------------------------------------------------------------------------------------------
// The texture: red = dBZ × 3, green = the top in km × 12 (from the strongest rain within 2 km, so a
// storm's core stands as a tower and its rim is lower). Row 0 is the north edge.
export function pack(grid, out = new Uint8Array(N * N * 4), tmp = new Float32Array(N * N)) {
	// A separable 5 × 5 maximum.
	const R = 2;
	for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
		let m = 0;
		for (let d = -R; d <= R; d++) { const x = i + d; if (x >= 0 && x < N) { const v = grid[j * N + x]; if (v > m) m = v; } }
		tmp[j * N + i] = m;
	}
	for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
		let m = 0;
		for (let d = -R; d <= R; d++) { const y = j + d; if (y >= 0 && y < N) { const v = tmp[y * N + i]; if (v > m) m = v; } }
		const c = j * N + i, z = grid[c];
		out[c * 4] = Math.min(255, Math.round(z * 3));
		out[c * 4 + 1] = m > 0 ? Math.min(255, Math.round(topKm(m) * 12)) : 0;
		out[c * 4 + 2] = 0;
		out[c * 4 + 3] = 255;
	}
	return out;
}
// How thick the rain looks: extinction per km of sight line, for a dBZ (the shader uses the same).
// Steep, so a storm's core (0.18 a km at 45 dBZ, 0.3 at 50) stands solid while light rain (0.01 at 20) stays a veil.
// Rain is drawn weaker with height, 12 dB down at its top, as radar sees it: the core is low down.
export const aloft = (dbz, h, top) => { const f = h / Math.max(top, 0.1); return dbz - 12 * f * f; };
export const sigma = (dbz) => (dbz < 12 ? 0 : 0.01 * Math.pow(10, (dbz - 20) / 20));
// The sight line from the place in direction d (scene frame: x east, y up, z south; unit), marched as the
// shader marches it, out to 200 km (a circle, fading over its last 10 km): how opaque the rain along it is, and the first point where it becomes noticeable
// (km east and north, its distance, the dBZ there), or null. h0: the eye's height, km.
export function ray(packed, d, h0 = 0.002, steps = 96) {
	const dh = Math.hypot(d.x, d.z);
	if (d.y < -0.002) return null;
	let Lmax = 400;
	const a = dh * dh / (2 * R_EFF), b = d.y, cc = h0 - 16;
	const Lh = a > 1e-12 ? (-b + Math.sqrt(b * b - 4 * a * cc)) / (2 * a) : -cc / Math.max(b, 1e-6);
	Lmax = Math.min(Lmax, Lh, dh > 1e-6 ? HALF_KM / dh : Infinity);
	let A = 0, hit = null;
	for (let s = 0; s < steps; s++) {
		const t0 = s / steps, t1 = (s + 1) / steps, L0 = Lmax * t0 * t0, L1 = Lmax * t1 * t1, L = (L0 + L1) / 2, dL = L1 - L0;
		const e = d.x * L, n = -d.z * L, hs = L * dh, h = L * d.y + hs * hs / (2 * R_EFF) + h0;
		const x = Math.round(e / CELL_KM + N / 2 - 0.5), y = Math.round(N / 2 - 0.5 - n / CELL_KM);
		if (x < 0 || y < 0 || x >= N || y >= N) continue;
		const c = y * N + x, z = packed[c * 4] / 3, top = packed[c * 4 + 1] / 12;
		if (z < 12 || h > top) continue;
		const soft = Math.min(1, Math.max(0, (top - h) / 1.5)) * Math.min(1, Math.max(0, (HALF_KM - hs) / 10)), ze = aloft(z, h, top);
		if (ze < 12) continue;
		const al = 1 - Math.exp(-sigma(ze) * dL * soft);
		A += (1 - A) * al;
		if (!hit && A > 0.12) hit = { east: e, north: n, km: Math.hypot(e, n), dbz: z, c };
		if (A > 0.97) break;
	}
	return { alpha: A, hit };
}
// Colours for the rain, by dBZ (the sky view's palette texture and the radar circle share them): pale blue
// light rain, blue, teal-green moderate, yellow and orange heavy, red very heavy, magenta extreme.
const STOPS = [[10, [150, 190, 255]], [20, [95, 145, 255]], [28, [60, 110, 245]], [33, [40, 190, 170]], [38, [110, 220, 80]], [42, [255, 225, 60]], [47, [255, 150, 40]], [52, [255, 60, 45]], [57, [225, 60, 220]], [65, [255, 200, 255]]];
export function color(dbz) {
	if (dbz <= STOPS[0][0]) return STOPS[0][1];
	for (let k = 1; k < STOPS.length; k++) {
		const [z1, c1] = STOPS[k];
		if (dbz <= z1) { const [z0, c0] = STOPS[k - 1], f = (dbz - z0) / (z1 - z0); return c0.map((v, i) => Math.round(v + (c1[i] - v) * f)); }
	}
	return STOPS[STOPS.length - 1][1];
}
