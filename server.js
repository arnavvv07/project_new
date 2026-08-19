// server.js
// Serves the Transit app (public/index.html) and proxies the two APIs
// whose keys must stay secret (TomTom, OpenAQ). Google Maps and Mapbox
// keys are sent to the browser via /api/config — that's normal for those
// two, restrict them by domain in each provider's dashboard.

require('dotenv').config();
const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

const {
  GOOGLE_MAPS_API_KEY = '',
  MAPBOX_API_KEY = '',
  TOMTOM_API_KEY = '',
  OPENAQ_API_KEY = ''
} = process.env;

// ---- serve the app ----
app.use(express.static(path.join(__dirname, 'public')));

// ---- config endpoint: gives the browser the two keys that are safe to expose ----
app.get('/api/config', (req, res) => {
  res.json({
    googleMapsApiKey: GOOGLE_MAPS_API_KEY,
    mapboxApiKey: MAPBOX_API_KEY
  });
});

// ---- TomTom proxy: keeps TOMTOM_API_KEY on the server ----
app.get('/api/tomtom/flow', async (req, res) => {
  const { lat, lng } = req.query;
  if (!lat || !lng) return res.status(400).json({ error: 'lat and lng are required' });
  if (!TOMTOM_API_KEY) return res.status(503).json({ error: 'TOMTOM_API_KEY not configured on server' });

  try {
    const url = `https://api.tomtom.com/traffic/services/4/flowSegmentData/absolute/10/json?point=${lat},${lng}&key=${TOMTOM_API_KEY}`;
    const r = await fetch(url);
    if (!r.ok) return res.status(r.status).json({ error: 'TomTom request failed' });
    const data = await r.json();
    const seg = data && data.flowSegmentData;
    if (!seg || !seg.freeFlowSpeed) return res.status(502).json({ error: 'No traffic data for this point' });

    const ratio = seg.currentSpeed / seg.freeFlowSpeed;
    const level = ratio > 0.75 ? 'low' : (ratio > 0.45 ? 'med' : 'high');
    res.json({ level, ratio, currentSpeed: seg.currentSpeed, freeFlowSpeed: seg.freeFlowSpeed });
  } catch (err) {
    res.status(500).json({ error: 'TomTom proxy error', detail: err.message });
  }
});

// ---- OpenAQ proxy: keeps OPENAQ_API_KEY on the server ----
function pm25ToAqi(pm) {
  const bp = [
    [0.0, 12.0, 0, 50], [12.1, 35.4, 51, 100], [35.5, 55.4, 101, 150],
    [55.5, 150.4, 151, 200], [150.5, 250.4, 201, 300], [250.5, 350.4, 301, 400], [350.5, 500.4, 401, 500]
  ];
  for (const [cLo, cHi, iLo, iHi] of bp) {
    if (pm >= cLo && pm <= cHi) return Math.round(((iHi - iLo) / (cHi - cLo)) * (pm - cLo) + iLo);
  }
  return 500;
}

app.get('/api/openaq/aqi', async (req, res) => {
  const { lat, lng } = req.query;
  if (!lat || !lng) return res.status(400).json({ error: 'lat and lng are required' });
  if (!OPENAQ_API_KEY) return res.status(503).json({ error: 'OPENAQ_API_KEY not configured on server' });

  try {
    const headers = { 'X-API-Key': OPENAQ_API_KEY };
    const locUrl = `https://api.openaq.org/v3/locations?coordinates=${lat},${lng}&radius=25000&limit=1&order_by=distance`;
    const locRes = await fetch(locUrl, { headers });
    if (!locRes.ok) return res.status(locRes.status).json({ error: 'OpenAQ locations request failed' });
    const locData = await locRes.json();
    const loc = locData && locData.results && locData.results[0];
    const sensor = loc && (loc.sensors || []).find(s => s.parameter && s.parameter.name === 'pm25');
    if (!sensor) return res.status(404).json({ error: 'No nearby PM2.5 sensor found' });

    const latestRes = await fetch(`https://api.openaq.org/v3/sensors/${sensor.id}/latest`, { headers });
    if (!latestRes.ok) return res.status(latestRes.status).json({ error: 'OpenAQ latest request failed' });
    const latestData = await latestRes.json();
    const value = latestData && latestData.results && latestData.results[0] && latestData.results[0].value;
    if (value == null) return res.status(404).json({ error: 'No recent PM2.5 reading' });

    res.json({ aqi: pm25ToAqi(value), pm25: value });
  } catch (err) {
    res.status(500).json({ error: 'OpenAQ proxy error', detail: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`Transit app running on http://localhost:${PORT}`);
});
