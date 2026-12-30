// Golden-vector tests: this TypeScript port must agree with the committed
// cross-language reference vectors generated from DataPipeline/earthpy/
// geodesy.py (Assets/Geospatial/Tests/EditMode/GeospatialGoldenVectors.json),
// the same file the C# EditMode suite asserts against.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  destinationPoint,
  ecefToGeodetic,
  geodeticToEcef,
  haversineDistance,
  initialBearing,
  julianDayFromDate,
  julianDayTerrestrial,
  LocalTangentFrame,
  mod,
  solarPosition,
  wrapLongitude,
} from "../src/geo/geodesy";
import { azimuthFromNorth, environmentAt } from "../src/scene/environment";

interface GoldenLocation {
  name: string;
  latitude: number;
  longitude: number;
  height: number;
  ecef: [number, number, number];
  ecef_round_trip: [number, number, number];
  enu_offset: [number, number, number];
  enu_ecef: [number, number, number];
  enu_round_trip: [number, number, number];
}

interface GoldenVectors {
  tolerances: Record<string, number>;
  locations: GoldenLocation[];
  bearings: { from: string; to: string; degrees: number }[];
  distances: { from: string; to: string; metres: number }[];
  destinations: {
    from: string;
    bearing_degrees: number;
    distance_metres: number;
    latitude: number;
    longitude: number;
  }[];
  julian_days: { label: string; iso: string; julian_day: number; julian_day_terrestrial: number }[];
  solar: {
    label: string;
    location: string;
    altitude_degrees: number;
    azimuth_degrees: number;
    declination_degrees: number;
    hour_angle_degrees: number;
    equation_of_time_minutes: number;
    is_up: boolean;
  }[];
}

const vectorsPath = fileURLToPath(
  new URL(
    "../../Assets/Geospatial/Tests/EditMode/GeospatialGoldenVectors.json",
    import.meta.url,
  ),
);
const vectors = JSON.parse(readFileSync(vectorsPath, "utf8")) as GoldenVectors;
const tol = vectors.tolerances;
const ANGLE = tol["angle_degrees"] ?? 1e-6;
const POSITION = tol["position_metres"] ?? 1e-3;
const ECEF_TOL = tol["ecef_metres"] ?? 1e-6;

const byName = new Map(vectors.locations.map((loc) => [loc.name, loc]));

function expectClose(actual: number, expected: number, tolerance: number, label: string): void {
  expect(Math.abs(actual - expected), `${label}: ${actual} vs ${expected}`).toBeLessThanOrEqual(
    tolerance,
  );
}

function angleDiff(a: number, b: number): number {
  return mod(a - b + 180, 360) - 180;
}

function expectAngleClose(actual: number, expected: number, tolerance: number, label: string): void {
  expect(Math.abs(angleDiff(actual, expected)), `${label}: ${actual} vs ${expected}`).toBeLessThanOrEqual(
    tolerance,
  );
}

describe("golden locations: geodetic <-> ECEF", () => {
  it("converts every reference location to ECEF within tolerance", () => {
    for (const loc of vectors.locations) {
      const ecef = geodeticToEcef(loc.latitude, loc.longitude, loc.height);
      expectClose(ecef.x, loc.ecef[0], ECEF_TOL, `${loc.name} ecef.x`);
      expectClose(ecef.y, loc.ecef[1], ECEF_TOL, `${loc.name} ecef.y`);
      expectClose(ecef.z, loc.ecef[2], ECEF_TOL, `${loc.name} ecef.z`);
    }
  });

  it("round-trips every reference ECEF back to geodetic", () => {
    for (const loc of vectors.locations) {
      const geo = ecefToGeodetic(loc.ecef[0], loc.ecef[1], loc.ecef[2]);
      const [lat, lon, h] = loc.ecef_round_trip;
      expectAngleClose(geo.latitude, lat, ANGLE, `${loc.name} round-trip lat`);
      // Longitude is meaningless at the poles; skip it there.
      if (Math.abs(lat) < 89.9999) {
        expectAngleClose(geo.longitude, lon, ANGLE, `${loc.name} round-trip lon`);
      }
      expectClose(geo.height, h, POSITION, `${loc.name} round-trip height`);
    }
  });
});

describe("golden locations: local ENU frame", () => {
  it("localToEcef / ecefToLocal agree with the reference offsets", () => {
    for (const loc of vectors.locations) {
      const frame = new LocalTangentFrame(loc.latitude, loc.longitude, loc.height);
      const [e, n, u] = loc.enu_offset;

      const ecef = frame.localToEcef(e, n, u);
      expectClose(ecef.x, loc.enu_ecef[0], POSITION, `${loc.name} enu_ecef.x`);
      expectClose(ecef.y, loc.enu_ecef[1], POSITION, `${loc.name} enu_ecef.y`);
      expectClose(ecef.z, loc.enu_ecef[2], POSITION, `${loc.name} enu_ecef.z`);

      const local = frame.ecefToLocal(loc.enu_ecef[0], loc.enu_ecef[1], loc.enu_ecef[2]);
      expectClose(local.x, e, POSITION, `${loc.name} enu east`);
      expectClose(local.y, n, POSITION, `${loc.name} enu north`);
      expectClose(local.z, u, POSITION, `${loc.name} enu up`);
    }
  });

  it("localToGeodetic reproduces the reference round trip", () => {
    for (const loc of vectors.locations) {
      const frame = new LocalTangentFrame(loc.latitude, loc.longitude, loc.height);
      const geo = frame.localToGeodetic(loc.enu_offset[0], loc.enu_offset[1], loc.enu_offset[2]);
      expectAngleClose(geo.latitude, loc.enu_round_trip[0], ANGLE, `${loc.name} enu->lat`);
      expectAngleClose(geo.longitude, loc.enu_round_trip[1], ANGLE, `${loc.name} enu->lon`);
      expectClose(geo.height, loc.enu_round_trip[2], POSITION, `${loc.name} enu->height`);
    }
  });
});

describe("golden bearings, distances, destinations", () => {
  it("matches every reference bearing", () => {
    for (const b of vectors.bearings) {
      const from = byName.get(b.from);
      const to = byName.get(b.to);
      if (!from || !to) throw new Error(`unknown location in bearing ${b.from}->${b.to}`);
      const actual = initialBearing(from.latitude, from.longitude, to.latitude, to.longitude);
      expectAngleClose(actual, b.degrees, ANGLE, `${b.from}->${b.to} bearing`);
    }
  });

  it("matches every reference distance", () => {
    for (const d of vectors.distances) {
      const from = byName.get(d.from);
      const to = byName.get(d.to);
      if (!from || !to) throw new Error(`unknown location in distance ${d.from}->${d.to}`);
      const actual = haversineDistance(from.latitude, from.longitude, to.latitude, to.longitude);
      expectClose(actual, d.metres, POSITION, `${d.from}->${d.to} distance`);
    }
  });

  it("matches every reference destination", () => {
    for (const d of vectors.destinations) {
      const from = byName.get(d.from);
      if (!from) throw new Error(`unknown location in destination ${d.from}`);
      const actual = destinationPoint(from.latitude, from.longitude, d.bearing_degrees, d.distance_metres);
      expectAngleClose(actual.latitude, d.latitude, ANGLE, `${d.from} dest lat`);
      expectAngleClose(actual.longitude, d.longitude, ANGLE, `${d.from} dest lon`);
    }
  });
});

describe("golden Julian days", () => {
  it("matches UTC and terrestrial Julian days from ISO instants", () => {
    for (const jd of vectors.julian_days) {
      const date = new Date(jd.iso);
      expectClose(julianDayFromDate(date), jd.julian_day, 1e-6, `${jd.label} JD`);
      expectClose(julianDayTerrestrial(date), jd.julian_day_terrestrial, 1e-6, `${jd.label} JD(TT)`);
    }
  });
});

describe("golden solar positions", () => {
  it("matches altitude/azimuth/declination/hour angle/EoT for all 70 cases", () => {
    const jdByLabel = new Map(vectors.julian_days.map((j) => [j.label, j.julian_day]));
    for (const s of vectors.solar) {
      const jd = jdByLabel.get(s.label);
      const loc = byName.get(s.location);
      if (jd === undefined || !loc) throw new Error(`bad solar case ${s.label}/${s.location}`);
      const actual = solarPosition(jd, loc.latitude, loc.longitude);
      const where = `${s.label} @ ${s.location}`;
      expectAngleClose(actual.altitudeDegrees, s.altitude_degrees, ANGLE, `${where} altitude`);
      expectAngleClose(actual.azimuthDegrees, s.azimuth_degrees, ANGLE, `${where} azimuth`);
      expectAngleClose(actual.declinationDegrees, s.declination_degrees, ANGLE, `${where} declination`);
      expectAngleClose(actual.hourAngleDegrees, s.hour_angle_degrees, ANGLE, `${where} hour angle`);
      expectClose(actual.equationOfTimeMinutes, s.equation_of_time_minutes, ANGLE, `${where} EoT`);
      expect(actual.isUp).toBe(s.is_up);
    }
  });
});

describe("longitude wrapping and edge cases", () => {
  it("wraps into [-180, 180) with 180 mapping to -180", () => {
    expect(wrapLongitude(0)).toBe(0);
    expect(wrapLongitude(180)).toBe(-180);
    expect(wrapLongitude(-180)).toBe(-180);
    expect(wrapLongitude(540)).toBe(-180);
    expect(wrapLongitude(181)).toBeCloseTo(-179, 12);
    expect(wrapLongitude(-181)).toBeCloseTo(179, 12);
    expect(wrapLongitude(78.4867)).toBeCloseTo(78.4867, 12);
  });

  it("is stable at the poles and across the antimeridian", () => {
    const pole = ecefToGeodetic(...Object.values(geodeticToEcef(90, 30, 100)) as [number, number, number]);
    expectClose(pole.latitude, 90, 1e-9, "north pole latitude");

    const anti = geodeticToEcef(0, 180, 0);
    expectClose(anti.x, -6378137.0, 1e-6, "antimeridian x");
    expectClose(Math.abs(anti.y), 0, 1e-3, "antimeridian |y|");

    const frame = new LocalTangentFrame(0, 180, 0);
    const east = frame.localToGeodetic(1000, 0, 0);
    expectAngleClose(east.longitude, -179.99102, 1e-4, "east of antimeridian wraps west");
  });
});


describe("azimuthFromNorth (geodesy convention conversion)", () => {
  const cases: Array<{ label: string; date: Date; lat: number; lon: number; azMin: number; azMax: number }> = [
    // Northern summer solstice, solar noon at lat 40: sun due south.
    { label: "solstice noon lat40", date: new Date(Date.UTC(2026, 5, 21, 12, 0, 0)), lat: 40, lon: 0, azMin: 174, azMax: 186 },
    // Equinox afternoon 15:00 UTC at lat 40 lon 0: sun WSW (~237 deg).
    { label: "equinox 15:00 lat40", date: new Date(Date.UTC(2026, 2, 20, 15, 0, 0)), lat: 40, lon: 0, azMin: 228, azMax: 246 },
    // Equinox morning 09:00 UTC at lat 40 lon 0: sun ESE/SE (~115 deg).
    { label: "equinox 09:00 lat40", date: new Date(Date.UTC(2026, 2, 20, 9, 0, 0)), lat: 40, lon: 0, azMin: 104, azMax: 128 },
  ];
  for (const c of cases) {
    it(c.label, () => {
      const julian = julianDayFromDate(c.date);
      const sun = solarPosition(julian, c.lat, c.lon);
      const az = azimuthFromNorth(sun.azimuthDegrees, sun.hourAngleDegrees);
      expect(az).toBeGreaterThanOrEqual(c.azMin);
      expect(az).toBeLessThanOrEqual(c.azMax);
    });
  }
});


describe("environmentAt sunDirection (Babylon ENU vector)", () => {
  // Recompute alt/az from the scene vector (x=east, y=up, z=-north) and
  // check against known solar geometry. This locks the convention that
  // QA round m2d found flipped: noon sun must sit due SOUTH (az ~180),
  // so shadows fall north.
  const azAltFromVector = (date: Date, lat: number, lon: number) => {
    const st = environmentAt(date, lat, lon);
    const v = st.sunDirection;
    const alt = (Math.asin(v.y) * 180) / Math.PI;
    let az = (Math.atan2(v.x, -v.z) * 180) / Math.PI;
    if (az < 0) az += 360;
    return { alt, az, stateAz: st.sunAzimuth };
  };
  it("summer solstice noon lat 40: sun due south, alt ~73", () => {
    const { alt, az } = azAltFromVector(new Date(Date.UTC(2026, 5, 21, 12, 0, 0)), 40, 0);
    expect(az).toBeGreaterThanOrEqual(174);
    expect(az).toBeLessThanOrEqual(186);
    expect(alt).toBeGreaterThanOrEqual(70);
    expect(alt).toBeLessThanOrEqual(77);
  });
  it("equinox 09:00 lat 40: sun ESE/SE", () => {
    const { az } = azAltFromVector(new Date(Date.UTC(2026, 2, 20, 9, 0, 0)), 40, 0);
    expect(az).toBeGreaterThanOrEqual(104);
    expect(az).toBeLessThanOrEqual(128);
  });
  it("equinox 15:00 lat 40: sun WSW", () => {
    const { az } = azAltFromVector(new Date(Date.UTC(2026, 2, 20, 15, 0, 0)), 40, 0);
    expect(az).toBeGreaterThanOrEqual(228);
    expect(az).toBeLessThanOrEqual(246);
  });
});
