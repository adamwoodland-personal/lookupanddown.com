// Where the view starts before a place is known (until the phone gives a position, and for good if
// location is refused): the city of the browser's time zone, or failing that the nearest guess. Nothing
// is looked up online; the place sheet searches any place (places.js). No DOM, so it runs under Node.
//
// [name, lat, lon, time zone]. A zone that isn't here gets the city in the same part of the world whose
// clock is closest to it, summer and winter; where several tie, the first listed, so the order within a
// clock matters: the one nearest most of the zones left out comes first (Kyiv for the Baltics and Sofia,
// Vienna for the Balkans, Manila for Borneo and Macau, Fortaleza for Brazil's north-east).
export const CITIES = [
	['Brisbane', -27.47, 153.03, 'Australia/Brisbane'], ['Sydney', -33.87, 151.21, 'Australia/Sydney'],
	['Melbourne', -37.81, 144.96, 'Australia/Melbourne'], ['Perth', -31.95, 115.86, 'Australia/Perth'],
	['Adelaide', -34.93, 138.6, 'Australia/Adelaide'], ['Darwin', -12.46, 130.84, 'Australia/Darwin'],
	['Hobart', -42.88, 147.33, 'Australia/Hobart'], ['Auckland', -36.85, 174.76, 'Pacific/Auckland'],
	['Suva', -18.14, 178.44, 'Pacific/Fiji'], ['Port Moresby', -9.44, 147.18, 'Pacific/Port_Moresby'],
	['Honolulu', 21.31, -157.86, 'Pacific/Honolulu'],
	['Tokyo', 35.68, 139.69, 'Asia/Tokyo'], ['Seoul', 37.57, 126.98, 'Asia/Seoul'],
	['Manila', 14.6, 120.98, 'Asia/Manila'], ['Shanghai', 31.23, 121.47, 'Asia/Shanghai'],
	['Hong Kong', 22.32, 114.17, 'Asia/Hong_Kong'], ['Taipei', 25.03, 121.57, 'Asia/Taipei'],
	['Singapore', 1.35, 103.82, 'Asia/Singapore'], ['Kuala Lumpur', 3.14, 101.69, 'Asia/Kuala_Lumpur'],
	['Bangkok', 13.76, 100.5, 'Asia/Bangkok'], ['Ho Chi Minh City', 10.82, 106.63, 'Asia/Ho_Chi_Minh'],
	['Jakarta', -6.21, 106.85, 'Asia/Jakarta'], ['Yangon', 16.87, 96.2, 'Asia/Yangon'],
	['Dhaka', 23.81, 90.41, 'Asia/Dhaka'], ['Kathmandu', 27.72, 85.32, 'Asia/Kathmandu'],
	['Mumbai', 19.08, 72.88, 'Asia/Kolkata'], ['Colombo', 6.93, 79.86, 'Asia/Colombo'],
	['Tashkent', 41.3, 69.24, 'Asia/Tashkent'], ['Karachi', 24.86, 67.01, 'Asia/Karachi'],
	['Dubai', 25.2, 55.27, 'Asia/Dubai'], ['Baku', 40.41, 49.87, 'Asia/Baku'],
	['Tbilisi', 41.72, 44.78, 'Asia/Tbilisi'], ['Yerevan', 40.18, 44.51, 'Asia/Yerevan'],
	['Tehran', 35.69, 51.39, 'Asia/Tehran'], ['Riyadh', 24.71, 46.68, 'Asia/Riyadh'],
	['Baghdad', 33.31, 44.37, 'Asia/Baghdad'], ['Beirut', 33.89, 35.5, 'Asia/Beirut'],
	['Jerusalem', 31.77, 35.21, 'Asia/Jerusalem'], ['Yekaterinburg', 56.84, 60.61, 'Asia/Yekaterinburg'],
	['Omsk', 54.99, 73.37, 'Asia/Omsk'], ['Novosibirsk', 55.03, 82.92, 'Asia/Novosibirsk'],
	['Krasnoyarsk', 56.01, 92.87, 'Asia/Krasnoyarsk'], ['Irkutsk', 52.29, 104.28, 'Asia/Irkutsk'],
	['Vladivostok', 43.12, 131.89, 'Asia/Vladivostok'],
	['Moscow', 55.76, 37.62, 'Europe/Moscow'], ['Istanbul', 41.01, 28.98, 'Europe/Istanbul'],
	['Kyiv', 50.45, 30.52, 'Europe/Kyiv'], ['Helsinki', 60.17, 24.94, 'Europe/Helsinki'],
	['Bucharest', 44.43, 26.1, 'Europe/Bucharest'], ['Athens', 37.98, 23.73, 'Europe/Athens'],
	['Vienna', 48.21, 16.37, 'Europe/Vienna'], ['Warsaw', 52.23, 21.01, 'Europe/Warsaw'],
	['Budapest', 47.5, 19.04, 'Europe/Budapest'], ['Prague', 50.09, 14.42, 'Europe/Prague'],
	['Berlin', 52.52, 13.41, 'Europe/Berlin'], ['Copenhagen', 55.68, 12.57, 'Europe/Copenhagen'],
	['Stockholm', 59.33, 18.07, 'Europe/Stockholm'], ['Oslo', 59.91, 10.75, 'Europe/Oslo'],
	['Rome', 41.9, 12.5, 'Europe/Rome'], ['Zurich', 47.37, 8.54, 'Europe/Zurich'],
	['Amsterdam', 52.37, 4.9, 'Europe/Amsterdam'], ['Brussels', 50.85, 4.35, 'Europe/Brussels'],
	['Paris', 48.86, 2.35, 'Europe/Paris'], ['Madrid', 40.42, -3.7, 'Europe/Madrid'],
	['Lisbon', 38.72, -9.14, 'Europe/Lisbon'], ['London', 51.51, -0.13, 'Europe/London'],
	['Dublin', 53.35, -6.26, 'Europe/Dublin'],
	['Cairo', 30.04, 31.24, 'Africa/Cairo'], ['Nairobi', -1.29, 36.82, 'Africa/Nairobi'],
	['Addis Ababa', 9.03, 38.74, 'Africa/Addis_Ababa'], ['Johannesburg', -26.2, 28.05, 'Africa/Johannesburg'],
	['Khartoum', 15.5, 32.56, 'Africa/Khartoum'], ['Tripoli', 32.89, 13.19, 'Africa/Tripoli'],
	['Lagos', 6.52, 3.38, 'Africa/Lagos'], ['Kinshasa', -4.32, 15.31, 'Africa/Kinshasa'],
	['Algiers', 36.75, 3.06, 'Africa/Algiers'], ['Tunis', 36.81, 10.18, 'Africa/Tunis'],
	['Casablanca', 33.57, -7.59, 'Africa/Casablanca'], ['Dakar', 14.72, -17.47, 'Africa/Dakar'],
	['Accra', 5.6, -0.19, 'Africa/Accra'], ['Abidjan', 5.36, -4.01, 'Africa/Abidjan'],
	['Reykjavík', 64.15, -21.94, 'Atlantic/Reykjavik'],
	['New York', 40.71, -74.01, 'America/New_York'], ['Toronto', 43.65, -79.38, 'America/Toronto'],
	['Halifax', 44.65, -63.58, 'America/Halifax'], ['St John’s', 47.56, -52.71, 'America/St_Johns'],
	['Chicago', 41.88, -87.63, 'America/Chicago'], ['Winnipeg', 49.9, -97.14, 'America/Winnipeg'],
	['Denver', 39.74, -104.99, 'America/Denver'], ['Edmonton', 53.55, -113.49, 'America/Edmonton'],
	['Phoenix', 33.45, -112.07, 'America/Phoenix'], ['Los Angeles', 34.05, -118.24, 'America/Los_Angeles'],
	['Vancouver', 49.28, -123.12, 'America/Vancouver'], ['Anchorage', 61.22, -149.9, 'America/Anchorage'],
	['Guatemala City', 14.63, -90.51, 'America/Guatemala'], ['Mexico City', 19.43, -99.13, 'America/Mexico_City'],
	['Havana', 23.11, -82.37, 'America/Havana'], ['Kingston', 17.97, -76.79, 'America/Jamaica'],
	['San Juan', 18.47, -66.11, 'America/Puerto_Rico'], ['Caracas', 10.48, -66.9, 'America/Caracas'],
	['Bogotá', 4.71, -74.07, 'America/Bogota'], ['Quito', -0.18, -78.47, 'America/Guayaquil'],
	['Lima', -12.05, -77.04, 'America/Lima'], ['La Paz', -16.5, -68.15, 'America/La_Paz'],
	['Manaus', -3.12, -60.02, 'America/Manaus'], ['Santiago', -33.45, -70.67, 'America/Santiago'],
	['Fortaleza', -3.73, -38.53, 'America/Fortaleza'], ['São Paulo', -23.55, -46.63, 'America/Sao_Paulo'],
	['Asunción', -25.26, -57.58, 'America/Asuncion'], ['Montevideo', -34.9, -56.16, 'America/Montevideo'],
	['Buenos Aires', -34.6, -58.38, 'America/Argentina/Buenos_Aires'],
];
// The names of the same zones that some browsers still give: Chrome and Edge say Asia/Calcutta where
// Firefox and Safari say Asia/Kolkata. Then a few zones whose clock agrees best with somewhere far off, and
// UTC, which says nothing about where: London.
const SAME = {
	'Asia/Calcutta': 'Asia/Kolkata', 'Asia/Saigon': 'Asia/Ho_Chi_Minh', 'Asia/Rangoon': 'Asia/Yangon', 'Asia/Katmandu': 'Asia/Kathmandu',
	'Asia/Istanbul': 'Europe/Istanbul', 'Europe/Kiev': 'Europe/Kyiv', 'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
	'America/Cordoba': 'America/Argentina/Buenos_Aires', 'America/Mendoza': 'America/Argentina/Buenos_Aires',
	'America/Regina': 'America/Winnipeg', 'Asia/Bishkek': 'Asia/Tashkent', 'Africa/El_Aaiun': 'Africa/Casablanca',
	UTC: 'Europe/London', 'Etc/UTC': 'Europe/London', GMT: 'Europe/London', 'Etc/GMT': 'Europe/London',
};

// A zone's hours ahead of UTC in January and in July of a year: two zones that agree now but not in half
// a year's time (Phoenix and Denver) aren't the same clock.
export function clock(zone, year) {
	const f = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
	return [0, 6].map((month) => {
		const t = Date.UTC(year, month, 1), p = {};
		for (const x of f.formatToParts(t)) p[x.type] = +x.value;
		return (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - t) / 3600000;
	});
}
// The row of CITIES to start from.
export function cityFor(tz, year = new Date().getFullYear()) {
	const zone = SAME[tz] || tz || '', hit = CITIES.find((c) => c[3] === zone);
	if (hit) return hit;
	// "America/Argentina/Salta": Argentina's, else the Americas'. The Indian and Atlantic oceans have too
	// few cities here to choose from, so for those (and zones with no region) it is any with that clock.
	const within = (n) => CITIES.filter((c) => c[3].startsWith(zone.split('/').slice(0, n).join('/') + '/'));
	let near = zone.split('/').length > 2 ? within(2) : [];
	if (!near.length) near = within(1);
	if (!near.length || /^Atlantic/.test(zone)) near = CITIES;
	let best = CITIES[0], bd = Infinity;
	try {
		const mine = clock(zone, year);
		for (const c of near) {
			const o = clock(c[3], year), d = Math.abs(o[0] - mine[0]) + Math.abs(o[1] - mine[1]);
			if (d < bd) { bd = d; best = c; }
		}
	} catch (e) { /* a zone this browser doesn't know */ }
	return best;
}
