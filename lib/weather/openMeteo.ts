import "server-only";

// open-meteo.com — confirmed live: genuinely free, no API key or signup
// required at all, for both geocoding and forecast. Chosen specifically
// because the earlier Sportradar-trial-key lesson this session was "don't
// build on a dependency that quietly stops working" — this has no key to
// expire and no account to lapse.
const GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";

interface GeocodeResponse {
  results?: Array<{ latitude: number; longitude: number }>;
}

export async function geocodeCity(city: string, state: string | null): Promise<{ latitude: number; longitude: number } | null> {
  const params = new URLSearchParams({ name: city, count: "1", country: "US" });
  const res = await fetch(`${GEOCODE_URL}?${params}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Open-Meteo geocoding failed for ${city}, ${state}: ${res.status}`);
  const data = (await res.json()) as GeocodeResponse;
  const first = data.results?.[0];
  return first ? { latitude: first.latitude, longitude: first.longitude } : null;
}

interface ForecastResponse {
  hourly?: {
    time: string[]; // ISO, no timezone suffix — confirmed live to be local to the forecast location
    temperature_2m: number[];
    precipitation_probability: number[];
    wind_speed_10m: number[];
  };
}

export interface HourlyForecast {
  temperatureF: number;
  windMph: number;
  precipitationChance: number;
}

// Confirmed live: with no `timezone` param, Open-Meteo's `hourly.time`
// values are plain UTC wall-clock strings (no offset suffix, but the
// response's own `timezone`/`utc_offset_seconds` fields confirm GMT/0) —
// deliberately left this way rather than requesting `timezone=auto`, so
// this can compare directly against kickoffMs (already real UTC epoch ms
// from lib/espn/proTeamSchedules.ts) with no local-time conversion at all.
export async function getKickoffForecast(
  latitude: number,
  longitude: number,
  kickoffMs: number
): Promise<HourlyForecast | null> {
  const params = new URLSearchParams({
    latitude: String(latitude),
    longitude: String(longitude),
    hourly: "temperature_2m,precipitation_probability,wind_speed_10m",
    temperature_unit: "fahrenheit",
    wind_speed_unit: "mph",
    forecast_days: "16", // Open-Meteo's real max — confirmed live, not guessed
  });
  const res = await fetch(`${FORECAST_URL}?${params}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Open-Meteo forecast failed for ${latitude},${longitude}: ${res.status}`);
  const data = (await res.json()) as ForecastResponse;
  const hourly = data.hourly;
  if (!hourly) return null;

  let closestIndex = -1;
  let closestDiff = Infinity;
  hourly.time.forEach((t, i) => {
    // The API returns bare "2026-09-01T00:00" with no trailing "Z" — new
    // Date() parses that as the RUNTIME's local timezone, not UTC, which
    // would silently corrupt this comparison on any non-UTC machine.
    // Appending "Z" forces the UTC interpretation the data actually is.
    const diff = Math.abs(new Date(`${t}Z`).getTime() - kickoffMs);
    if (diff < closestDiff) {
      closestDiff = diff;
      closestIndex = i;
    }
  });
  // More than 16 days out — Open-Meteo's window doesn't reach this game
  // yet, not a fetch failure.
  if (closestIndex === -1 || closestDiff > 60 * 60 * 1000) return null;

  return {
    temperatureF: hourly.temperature_2m[closestIndex],
    windMph: hourly.wind_speed_10m[closestIndex],
    precipitationChance: hourly.precipitation_probability[closestIndex],
  };
}
