// Kilometres and metres, or miles and feet: the Units setting. The same file is in lookupanddown.com and
// scanthehorizon.app (separate origins, so it can't be shared): keep the two in step.
//
// Only the words change. Everything worked out, stored or put in a link stays metric, and each number is
// turned into the visitor's units here, as it is written. Miles and feet are the default only where the
// browser's language says the United States, Liberia or Myanmar (a language with no region, such as plain
// "en", doesn't say, so it stays metric); once chosen in Settings, the choice is what counts.
const MI = 1.609344, FT = 0.3048; // km in a mile, metres in a foot
const nf = (n) => Math.round(n).toLocaleString('en-GB');
export const UNITS = ['km', 'mi']; // as stored
export const regionUnits = (lang = typeof navigator !== 'undefined' ? navigator.language : '') => (/^[a-z]{2,3}(-[a-z]{4})?-(us|lr|mm)\b/i.test(lang || '') ? 'mi' : 'km');

let miles = false;
export const inMiles = () => miles;
export function setUnits(u) { miles = u === 'mi'; words(); }

// A distance, from km: "14 km", "9 miles". fine: one decimal under 10 ("4.3 km", "2.7 miles"), and feet for
// the last few hundred metres. short: "mi", where there is no room for the word (names on the drawing).
export function dist(km, { fine = false, short = false } = {}) {
	if (!miles) return `${fine && km < 10 ? km.toFixed(1) : nf(km)} km`;
	const v = km / MI;
	if (fine && v < 0.2) return `${nf(Math.round(km * 100 / FT) * 10)} ft`;
	if (!fine && v < 0.5 && km >= 0.5) return short ? '<1 mi' : 'under a mile';
	const n = fine && v < 9.95 ? v.toFixed(1) : nf(v);
	return `${n} ${short ? 'mi' : n === '1' ? 'mile' : 'miles'}`;
}
// A height, or a short distance, from metres: "556 m", "1,824 ft". rough: a figure that isn't exact (read
// from the elevation data, or a GPS fix's ±) isn’t made to look it: to 10 ft.
export function metres(m, { rough = false } = {}) {
	if (!miles) return `${nf(m)} m`;
	const ft = m / FT, step = rough && ft >= 100 ? 10 : 1;
	return `${nf(Math.round(ft / step) * step)} ft`;
}
// A speed, from km/h.
export const speed = (kmh) => (miles ? `${nf(kmh / MI)} mph` : `${nf(kmh)} km/h`);

// Words already in the page: <span data-mi="24 miles">38 km</span> holds the metric ones (so they are what
// search engines and a page without scripts show) and carries the others. They are swapped when the units
// change, options in a list too.
const metric = new WeakMap();
function words() {
	if (typeof document === 'undefined') return;
	for (const el of document.querySelectorAll('[data-mi]')) {
		if (!metric.has(el)) metric.set(el, el.textContent);
		const t = miles ? el.dataset.mi : metric.get(el);
		if (el.textContent !== t) el.textContent = t;
	}
}
