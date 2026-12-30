// EARTH - WGS84 geodesy primitives (TypeScript port).
//
// Faithful port of Assets/Geospatial/Runtime/EarthGeodetic.cs, which mirrors
// DataPipeline/earthpy/geodesy.py. All three implementations are kept in
// agreement by the golden vectors in
// Assets/Geospatial/Tests/EditMode/GeospatialGoldenVectors.json; the Vitest
// suite in web/tests/geodesy.test.ts asserts this port against that file.
//
// Angles are DEGREES at every public API boundary. Heights are METRES above
// the WGS84 ellipsoid. This port covers geodetic<->ECEF, ECEF<->local ENU
// (and inverses), longitude wrapping, haversine distance, initial bearing,
// destination point, Julian day (UTC and terrestrial), and the NOAA/Meeus
// solar terms + solar position. The Meeus lunar series port is deferred to
// the environment milestone; its golden vectors are not asserted here yet.

export const SEMI_MAJOR_AXIS = 6378137.0;
export const FLATTENING = 1.0 / 298.257223563;
export const SEMI_MINOR_AXIS = SEMI_MAJOR_AXIS * (1.0 - FLATTENING);
export const ECCENTRICITY_SQUARED = FLATTENING * (2.0 - FLATTENING);
export const SECOND_ECCENTRICITY_SQUARED =
  ECCENTRICITY_SQUARED / (1.0 - ECCENTRICITY_SQUARED);
export const MEAN_RADIUS = 6371008.8;

const DEG_TO_RAD = Math.PI / 180.0;
const RAD_TO_DEG = 180.0 / Math.PI;

export interface GeodeticPosition {
  latitude: number;
  longitude: number;
  height: number;
}

export interface EcefPoint {
  x: number;
  y: number;
  z: number;
}

/** Positive modulo (sign of the divisor), matching Python's %. */
export function mod(value: number, modulus: number): number {
  const r = value % modulus;
  return r < 0 ? r + modulus : r;
}

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/** Wrap a longitude into [-180, 180). 180 and -180 both map to -180. */
export function wrapLongitude(degrees: number): number {
  return mod(degrees + 180.0, 360.0) - 180.0;
}

/** Convert WGS84 geodetic coordinates to ECEF metres. */
export function geodeticToEcef(
  latDeg: number,
  lonDeg: number,
  height: number,
): EcefPoint {
  const lat = latDeg * DEG_TO_RAD;
  const lon = lonDeg * DEG_TO_RAD;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);

  const n =
    SEMI_MAJOR_AXIS / Math.sqrt(1.0 - ECCENTRICITY_SQUARED * sinLat * sinLat);

  return {
    x: (n + height) * cosLat * Math.cos(lon),
    y: (n + height) * cosLat * Math.sin(lon),
    z: (n * (1.0 - ECCENTRICITY_SQUARED) + height) * sinLat,
  };
}

/** Convert ECEF metres to WGS84 geodetic coordinates (Bowring + Newton). */
export function ecefToGeodetic(x: number, y: number, z: number): GeodeticPosition {
  const a = SEMI_MAJOR_AXIS;
  const b = SEMI_MINOR_AXIS;
  const e2 = ECCENTRICITY_SQUARED;
  const ep2 = SECOND_ECCENTRICITY_SQUARED;

  if (x === 0.0 && y === 0.0) {
    const sign = z >= 0.0 ? 1.0 : -1.0;
    return { latitude: sign * 90.0, longitude: 0.0, height: Math.abs(z) - b };
  }

  const r = Math.sqrt(x * x + y * y);

  // Bowring's initial estimate.
  const theta = Math.atan2(z * a, r * b);
  const sinTheta = Math.sin(theta);
  const cosTheta = Math.cos(theta);
  let lat = Math.atan2(
    z + ep2 * b * sinTheta * sinTheta * sinTheta,
    r - e2 * a * cosTheta * cosTheta * cosTheta,
  );

  // Newton refinement on the geodetic latitude.
  let height = 0.0;
  for (let i = 0; i < 5; i++) {
    const sinLat = Math.sin(lat);
    const n = a / Math.sqrt(1.0 - e2 * sinLat * sinLat);
    height = r / Math.cos(lat) - n;
    const latNew = Math.atan2(z, r * (1.0 - (e2 * n) / (n + height)));
    if (Math.abs(latNew - lat) < 1e-15) {
      lat = latNew;
      break;
    }
    lat = latNew;
  }

  const sinLatFinal = Math.sin(lat);
  const nFinal = a / Math.sqrt(1.0 - e2 * sinLatFinal * sinLatFinal);
  height = r / Math.cos(lat) - nFinal;
  const lon = Math.atan2(y, x);

  return { latitude: lat * RAD_TO_DEG, longitude: lon * RAD_TO_DEG, height };
}

/**
 * A local topocentric (ENU) frame anchored to a geodetic origin.
 * x = East, y = North, z = Up, all in metres. This is the floating-origin
 * frame the ground scenes live in: ECEF magnitudes (~6.4e6 m) never reach
 * float32 rendering, only small local offsets do.
 */
export class LocalTangentFrame {
  readonly latitude: number;
  readonly longitude: number;
  readonly height: number;
  private readonly origin: EcefPoint;
  private readonly east: EcefPoint;
  private readonly north: EcefPoint;
  private readonly up: EcefPoint;

  constructor(latDeg: number, lonDeg: number, height: number) {
    this.latitude = latDeg;
    this.longitude = lonDeg;
    this.height = height;
    this.origin = geodeticToEcef(latDeg, lonDeg, height);

    const lat = latDeg * DEG_TO_RAD;
    const lon = lonDeg * DEG_TO_RAD;
    const sinLat = Math.sin(lat);
    const cosLat = Math.cos(lat);
    const sinLon = Math.sin(lon);
    const cosLon = Math.cos(lon);

    this.east = { x: -sinLon, y: cosLon, z: 0 };
    this.north = { x: -sinLat * cosLon, y: -sinLat * sinLon, z: cosLat };
    this.up = { x: cosLat * cosLon, y: cosLat * sinLon, z: sinLat };
  }

  ecefToLocal(x: number, y: number, z: number): EcefPoint {
    const dx = x - this.origin.x;
    const dy = y - this.origin.y;
    const dz = z - this.origin.z;
    return {
      x: this.east.x * dx + this.east.y * dy + this.east.z * dz,
      y: this.north.x * dx + this.north.y * dy + this.north.z * dz,
      z: this.up.x * dx + this.up.y * dy + this.up.z * dz,
    };
  }

  localToEcef(x: number, y: number, z: number): EcefPoint {
    return {
      x: this.origin.x + this.east.x * x + this.north.x * y + this.up.x * z,
      y: this.origin.y + this.east.y * x + this.north.y * y + this.up.y * z,
      z: this.origin.z + this.east.z * x + this.north.z * y + this.up.z * z,
    };
  }

  geodeticToLocal(latDeg: number, lonDeg: number, height: number): EcefPoint {
    const ecef = geodeticToEcef(latDeg, lonDeg, height);
    return this.ecefToLocal(ecef.x, ecef.y, ecef.z);
  }

  localToGeodetic(x: number, y: number, z: number): GeodeticPosition {
    const ecef = this.localToEcef(x, y, z);
    return ecefToGeodetic(ecef.x, ecef.y, ecef.z);
  }
}

/** Great-circle distance in metres (haversine, mean radius). */
export function haversineDistance(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const p1 = lat1 * DEG_TO_RAD;
  const p2 = lat2 * DEG_TO_RAD;
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLon = (lon2 - lon1) * DEG_TO_RAD;

  const a =
    Math.sin(dLat * 0.5) * Math.sin(dLat * 0.5) +
    Math.cos(p1) * Math.cos(p2) * Math.sin(dLon * 0.5) * Math.sin(dLon * 0.5);

  return 2.0 * MEAN_RADIUS * Math.asin(Math.sqrt(clamp(a, 0.0, 1.0)));
}

/** Initial great-circle bearing, degrees clockwise from north. */
export function initialBearing(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const p1 = lat1 * DEG_TO_RAD;
  const p2 = lat2 * DEG_TO_RAD;
  const dLon = (lon2 - lon1) * DEG_TO_RAD;

  const y = Math.sin(dLon) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dLon);

  return Math.atan2(y, x) * RAD_TO_DEG;
}

/** Point reached by travelling a distance along a bearing (mean sphere). */
export function destinationPoint(
  latDeg: number,
  lonDeg: number,
  bearingDeg: number,
  distanceM: number,
): { latitude: number; longitude: number } {
  const lat = latDeg * DEG_TO_RAD;
  const lon = lonDeg * DEG_TO_RAD;
  const brng = bearingDeg * DEG_TO_RAD;
  const angular = distanceM / MEAN_RADIUS;

  const lat2 = Math.asin(
    Math.sin(lat) * Math.cos(angular) +
      Math.cos(lat) * Math.sin(angular) * Math.cos(brng),
  );

  const lon2 =
    lon +
    Math.atan2(
      Math.sin(brng) * Math.sin(angular) * Math.cos(lat),
      Math.cos(angular) - Math.sin(lat) * Math.sin(lat2),
    );

  return { latitude: lat2 * RAD_TO_DEG, longitude: wrapLongitude(lon2 * RAD_TO_DEG) };
}

/** Julian Day for a UTC calendar date; `day` may carry a fraction. */
export function julianDay(year: number, month: number, day: number): number {
  let y = year;
  let m = month;
  if (m <= 2) {
    y -= 1;
    m += 12;
  }

  const a = Math.floor(y / 100);
  const b = 2 - a + Math.floor(a / 4);

  return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + day + b - 1524.5;
}

/** Julian Day from a JS Date, read in UTC. */
export function julianDayFromDate(date: Date): number {
  const fraction =
    (date.getUTCHours() +
      date.getUTCMinutes() / 60.0 +
      (date.getUTCSeconds() + date.getUTCMilliseconds() / 1000.0) / 3600.0) /
    24.0;

  return julianDay(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()) + fraction;
}

/**
 * Approximate TT - UT1 in seconds (Espenak & Meeus polynomials), ported from
 * the reference. `month` is a double (month + fraction) in the original.
 */
export function deltaTSeconds(year: number, month: number): number {
  const y = year + (month - 1) / 12.0;

  if (y < 1900.0) {
    const t = y - 1860.0;
    return (
      7.62 +
      0.5737 * t -
      0.251754 * t * t +
      0.01680668 * t * t * t -
      0.0004473624 * t * t * t * t +
      (t * t * t * t * t) / 233174.0
    );
  }

  if (y < 1910.0) {
    const t = y - 1910.0;
    return -2.79 + 1.494119 * t - 0.0598939 * t * t + 0.0061966 * t * t * t - 0.000197 * t * t * t * t;
  }

  if (y < 1941.0) {
    const t = y - 1920.0;
    return 21.2 + 0.84493 * t - 0.0761 * t * t + 0.0020936 * t * t * t;
  }

  if (y < 1961.0) {
    const t = y - 1950.0;
    return 29.07 + 0.407 * t - (t * t) / 233.0 + (t * t * t) / 2547.0;
  }

  if (y < 1986.0) {
    const t = y - 1975.0;
    return 45.45 + 1.067 * t - (t * t) / 260.0 - (t * t * t) / 246.0 + (t * t * t) / 250.0;
  }

  if (y < 2005.0) {
    const t = y - 2000.0;
    return (
      63.86 +
      0.3345 * t -
      0.060374 * t * t +
      0.0017275 * t * t * t +
      0.000651814 * t * t * t * t +
      (t * t * t * t * t) / 233174.0
    );
  }

  if (y < 2050.0) {
    const t = y - 2000.0;
    return 62.92 + 0.32217 * t + 0.005589 * t * t;
  }

  if (y < 2150.0) {
    const u = (y - 1820.0) / 100.0;
    return -20.0 + 32.0 * u * u - 0.5628 * (2150.0 - y);
  }

  const uFar = (y - 1820.0) / 100.0;
  return -20.0 + 32.0 * uFar * uFar;
}

/** Julian Day in Terrestrial Time for a UTC Date. */
export function julianDayTerrestrial(date: Date): number {
  return julianDayFromDate(date) + deltaTSeconds(date.getUTCFullYear(), date.getUTCMonth() + 1) / 86400.0;
}

export interface SolarTerms {
  meanLongitude: number;
  meanAnomaly: number;
  eccentricity: number;
  apparentLongitude: number;
  obliquity: number;
  equationOfTime: number;
}

/** Compute the shared solar terms (NOAA / Meeus). */
export function computeSolarTerms(julian: number): SolarTerms {
  const t = (julian - 2451545.0) / 36525.0;

  const l0 = mod(280.46646 + t * (36000.76983 + t * 0.0003032), 360.0);
  const m = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);

  const c =
    Math.sin(m * DEG_TO_RAD) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    Math.sin(2.0 * m * DEG_TO_RAD) * (0.019993 - 0.000101 * t) +
    Math.sin(3.0 * m * DEG_TO_RAD) * 0.000289;

  const trueLong = l0 + c;
  const omega = 125.04 - 1934.136 * t;
  const apparentLong = mod(trueLong - 0.00569 - 0.00478 * Math.sin(omega * DEG_TO_RAD), 360.0);

  const meanObliq =
    23.0 + (26.0 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60.0) / 60.0;
  const obliq = meanObliq + 0.00256 * Math.cos(omega * DEG_TO_RAD);

  let y = Math.tan((obliq * DEG_TO_RAD) / 2.0);
  y *= y;
  const eqTime =
    4.0 *
    RAD_TO_DEG *
    (y * Math.sin(2.0 * l0 * DEG_TO_RAD) -
      2.0 * e * Math.sin(m * DEG_TO_RAD) +
      4.0 * e * y * Math.sin(m * DEG_TO_RAD) * Math.cos(2.0 * l0 * DEG_TO_RAD) -
      0.5 * y * y * Math.sin(4.0 * l0 * DEG_TO_RAD) -
      1.25 * e * e * Math.sin(2.0 * m * DEG_TO_RAD));

  return {
    meanLongitude: l0,
    meanAnomaly: m,
    eccentricity: e,
    apparentLongitude: apparentLong,
    obliquity: obliq,
    equationOfTime: eqTime,
  };
}

export interface SolarPositionResult {
  altitudeDegrees: number;
  azimuthDegrees: number;
  declinationDegrees: number;
  hourAngleDegrees: number;
  equationOfTimeMinutes: number;
  isUp: boolean;
}

/** Solar altitude and azimuth for a Julian Day (UTC) and position. */
export function solarPosition(julian: number, latDeg: number, lonDeg: number): SolarPositionResult {
  const terms = computeSolarTerms(julian);

  const declination =
    Math.asin(Math.sin(terms.obliquity * DEG_TO_RAD) * Math.sin(terms.apparentLongitude * DEG_TO_RAD)) *
    RAD_TO_DEG;

  const minutesUtc = (julian + 0.5 - Math.floor(julian + 0.5)) * 1440.0;
  // Positive modulo matters (see the C# reference): for western longitudes a
  // signed % would put the hour angle near -266 degrees instead of +94 and
  // flip the azimuth branch below.
  const trueSolarTime = mod(minutesUtc + terms.equationOfTime + 4.0 * lonDeg, 1440.0);
  const hourAngle = trueSolarTime / 4.0 - 180.0;

  const lat = latDeg * DEG_TO_RAD;
  const dec = declination * DEG_TO_RAD;
  const ha = hourAngle * DEG_TO_RAD;

  const cosZenith = clamp(
    Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(ha),
    -1.0,
    1.0,
  );
  const zenith = Math.acos(cosZenith);
  const altitude = 90.0 - zenith * RAD_TO_DEG;

  const sinZenith = Math.sin(zenith);
  // NOTE: the azimuth computed here uses the shared Unity/golden-vector
  // convention (cosAz numerator sign as ported from the C# reference), which
  // is NOT the standard from-north azimuth. Consumers needing a true
  // from-north azimuth must convert — see azimuthFromNorth() in
  // scene/environment.ts. Do not "fix" this formula without regenerating
  // GeospatialGoldenVectors.json and updating the Unity code together.
  let azimuth: number;
  if (Math.abs(sinZenith) < 1e-9) {
    azimuth = 180.0;
  } else {
    const cosAz = clamp(
      (Math.sin(lat) * cosZenith - Math.sin(dec)) / (Math.cos(lat) * sinZenith),
      -1.0,
      1.0,
    );
    azimuth = Math.acos(cosAz) * RAD_TO_DEG;
    if (hourAngle > 0.0) {
      azimuth = 360.0 - azimuth;
    }
  }

  return {
    altitudeDegrees: altitude,
    azimuthDegrees: azimuth,
    declinationDegrees: declination,
    hourAngleDegrees: hourAngle,
    equationOfTimeMinutes: terms.equationOfTime,
    isUp: altitude > 0.0,
  };
}
