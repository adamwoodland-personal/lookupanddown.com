# Look Up and Down

**https://lookupanddown.com/**

Point your phone up to see the sky above you, right now: the Sun, the Moon, the planets, the stars, the constellations and the Milky Way. Point it down and the Earth turns to glass, so you see straight through it to the other side of the world, from underneath.

Night mode (the ☾ button) draws the night sky even in the daytime, so the stars, the constellations and the Milky Way show where they really are; with the camera on, the camera picture is dimmed so they show over it.

Share, on the card, sends a link to the place and to what the view is on: whoever opens it is turned to the same thing (a planet or star where it is in the sky when the link is opened; a place through the Earth in exactly the same direction). The place in the link is rounded to 0.01° (about a kilometre), and a GPS position or a searched street address is not named.

Satellites are a setting, off by default (tap ⚙ and tick **Satellites**): the International Space Station, China's Tiangong, the Hubble Space Telescope and about 150 of the brightest satellites and old rocket stages move across the sky where they really are, with a bright dot for one you could see now and a dim ring for one in the Earth's shadow. Hide the Earth to see the ones under your feet, with the country or ocean each is over. The settings list when the ISS, Tiangong and Hubble next pass over while the sky is dark, with a toast two minutes before each.

Near-Earth asteroids are a setting, off by default (tap ⚙ and tick **Near-Earth asteroids**): an orange diamond marks where each of nine well-known ones is in the sky now (Apophis, 2024 YR4, Bennu, Ryugu, Itokawa, Eros, Didymos, Phaethon and Kamoʻoalewa). Nearly always they are far too faint to see by eye, and the card says so. The exception is Apophis on 13 April 2029, when it skims past the Earth (and misses) and should be easy to see by eye, best from Europe, Africa and western Asia.

Rain and storms are a setting, off by default (tap ⚙ and tick **Rain and storms**): the weather radar for 200 km round you, from [RainViewer](https://www.rainviewer.com/), is drawn in the sky where the rain really is, as tall as its strength suggests, with each storm named, its distance and where it is heading, and when rain may reach you. A radar circle at the bottom opens a map that plays from an hour ago to an hour ahead (ahead assumes the rain keeps its shape and speed). Just for fun: not a warning service.

Earthquakes are a setting too, off by default (tap ⚙ and tick **Earthquakes**): the last seven days' earthquakes of magnitude 4.5 and above, from the US Geological Survey's public list, appear inside the glass Earth where they happened, each at its real depth. Put the circle on one and the card gives its magnitude, place and depth, how far it is through the Earth, and an estimate of how long its waves took to reach you. It is a look back, not a warning: the list is published some minutes after each earthquake.

An article, [What is on the other side of the world?](https://lookupanddown.com/antipodes/) (`antipodes/`, with `guide.css`), lists the antipodes of 33 cities, worked out from the page's own map by a script kept outside this repo, so the article and the app agree.

A card names whatever is in the middle of the view: a planet, star or constellation above the horizon; below it, the country or ocean on the far side, how far away it is, and which of the Earth's layers the line of sight passes through. Without a compass (on a computer, say) you drag to look around.

Just for fun. Everything runs in the browser; the location and camera picture never leave the phone. Only a place name you type into the "looking from" search is sent, to Photon (OpenStreetMap) or Open-Meteo's place finder. With earthquakes turned on, the page downloads the USGS's public list, the same for everyone; your position is not sent. With satellites turned on, it downloads the orbits from this site itself. With rain and storms turned on, it downloads the radar pictures of your area from RainViewer (each covers about 550 km, so RainViewer learns roughly which region you are in, not where you are).

## How it's built

Static files, no build step, no backend:

- `index.html`, `tte.css`, `tte.js`: the page, the glass Earth (drawn from the inside) and the controls.
- `skyview.js`: the sky, drawn first, from a camera with the same attitude.
- `places.js`: the "looking from" place search (Photon, then Open-Meteo's place finder), as on [weathermodels.app](https://weathermodels.app/).
- `cities.js`: the city it starts from when there is no location, guessed from the browser's time zone. `units.js`: kilometres and metres, or miles and feet (the same file as [scanthehorizon.app](https://scanthehorizon.app/)'s).
- `quakes.js`: the earthquakes setting's list (the USGS feed, checked and trimmed) and wording. `quake-times.js`: how long the waves take, by distance and depth (generated from the ak135 model; do not edit by hand).
- `sats.js`: the satellites setting's sums (where each satellite is, whether sunlight is on it, the visible passes). `satview.js`: their dots and names. The orbits are `/live/satellites.json`, a copy of CelesTrak's that an AWS Lambda refreshes every two hours; it is not in this repo (`live/` is ignored), and the Lambda's code is kept outside it.
- `neos.js`: the near-Earth asteroids setting's sums (where each one is from where you stand, and how bright). `neodata.js`: their orbits, from JPL Horizons, up to the end of 2036 (generated by a script kept outside this repo; do not edit by hand). `neoview.js`: their diamonds, names and the words on the card.
- `wx.js`: the rain and storms setting's sums, with no DOM, so they run under Node (decoding RainViewer's radar pictures, the grid round the place, the motion, the storm cells, the forecast here). `wxview.js`: the rain drawn in the sky, the storms' names and the radar circle. The radar is fetched only while the setting is on, and the service worker never caches it.
- `earth.js`: the Preliminary Reference Earth Model (layers, depths). `geo.js`: what lies at a latitude and longitude. `texture.js`: the coastline and border overlay.
- `orientation.js`: the phone's attitude, the iPhone compass calibration and the World Magnetic Model 2025.
- Copied from [orrery.live](https://orrery.live/) (also MIT): `sky/astro.js`, `sky/vsop87.js`, `sky/constellation-names.js`, `guide-orbits.js`, `stars.js`, `constellations.js`.
- `lib/`: [three.js](https://threejs.org/) (MIT), [topojson-client](https://github.com/topojson/topojson-client) (ISC) and [satellite.js](https://github.com/shashwatak/satellite-js) 7.2.0 (MIT; the nine functions used, bundled into one file).
- `sw.js`, `manifest.json` and the icons: an installable app that works offline once opened (apart from the place search, the earthquake list and the rain radar; the satellites use the last orbits downloaded). Bump `CACHE` in `sw.js` whenever a precached file changes.

## Data and credits

- Earth imagery: NASA Blue Marble (public domain). Country outlines: [Natural Earth](https://www.naturalearthdata.com/) via world-atlas (public domain).
- Stars: [HYG database](https://codeberg.org/astronexus/hyg) (CC BY-SA 4.0), in `stars.js`.
- Constellation figures: [d3-celestial](https://github.com/ofrohn/d3-celestial) (BSD-3, © Olaf Frohn), in `constellations.js`. Boundaries: IAU (Delporte 1930) via Roman (1987), CDS VI/42.
- Milky Way: NASA/Goddard Space Flight Center Scientific Visualization Studio, Deep Star Maps 2020; Gaia DR2: ESA/Gaia/DPAC.
- Earthquakes: the [US Geological Survey's real-time feed](https://earthquake.usgs.gov/earthquakes/feed/) (public domain), fetched only while the setting is on. Wave travel times: the ak135 Earth model (Kennett, Engdahl and Buland, 1995).
- Satellites: orbits from [CelesTrak](https://celestrak.org/) (its "visual" group of bright satellites), positions with the SGP4 model in satellite.js.
- Near-Earth asteroids: orbits and brightness from [JPL Horizons](https://ssd.jpl.nasa.gov/horizons/). The directions agree with its own to within 0.02° for all nine, Apophis's 2029 pass included.
- Rain radar: [RainViewer](https://www.rainviewer.com/) (its free Weather Maps API, for personal and educational use), which gathers national weather radars, the Bureau of Meteorology's in Australia; fetched only while the setting is on.
- Earth's interior: PREM (Dziewonski and Anderson, 1981). Magnetic declination: NOAA World Magnetic Model 2025 (public domain).

## Licence

The code is MIT-licensed (see `LICENSE`). The data files keep their own licences, listed above.

Design, code and content developed with the assistance of AI (Anthropic Claude).
