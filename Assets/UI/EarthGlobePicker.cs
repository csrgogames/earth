// EARTH - globe mode.
//
// The globe camera orbits the planet from far away.  The globe is drawn from
// the real Natural Earth relief imagery that the offline pipeline produced,
// so what the player sees is the actual geography of the world.
//
// Picking converts a screen position into a geographic coordinate by
// intersecting the pick ray with the WGS84 ellipsoid, which is exact for a
// sphere and accurate to the ellipsoid's flattening within a few hundred
// metres at intercontinental scale.

using System;
using UnityEngine;
using UnityEngine.UI;
using EARTH.Geospatial;

namespace EARTH.UI
{
    /// <summary>The globe camera and coordinate picker.</summary>
    [DisallowMultipleComponent]
    public sealed class EarthGlobePicker : MonoBehaviour
    {
        [Header("Camera")]
        [SerializeField] private Camera globeCamera;
        [SerializeField] private float orbitDistanceMetres = 26000000f;
        [SerializeField] private float minimumDistance = 4000000f;
        [SerializeField] private float maximumDistance = 60000000f;
        [SerializeField] private float rotationSensitivity = 0.25f;
        [SerializeField] private float zoomSensitivity = 0.0015f;

        [Header("Target")]
        [SerializeField] private EarthOrigin origin;
        [SerializeField] private float targetLatitude = 20f;
        [SerializeField] private float targetLongitude = 0f;

        [Header("UI")]
        [SerializeField] private Text coordinateText;
        [SerializeField] private Text targetText;
        [SerializeField] private Button confirmButton;

        private Vector2 _lastPointerPosition;
        private bool _dragging;
        private bool _active;

        /// <summary>Raised when the player confirms a location.</summary>
        public event Action<double, double> LocationConfirmed;

        /// <summary>True while the globe camera is active.</summary>
        public bool IsActive => _active;

        /// <summary>The geographic target of the globe camera.</summary>
        public GeodeticPosition Target =>
            new GeodeticPosition(targetLatitude, targetLongitude, 0.0);

        private void Awake()
        {
            if (globeCamera == null)
            {
                globeCamera = GetComponent<Camera>();
            }
        }

        private void Start()
        {
            if (origin == null)
            {
                origin = FindFirstObjectByType<EarthOrigin>();
            }

            if (confirmButton != null)
            {
                confirmButton.onClick.AddListener(Confirm);
            }
        }

        /// <summary>Enter globe mode, centred on the player's position.</summary>
        public void Enter(GeodeticPosition centre)
        {
            _active = true;
            targetLatitude = (float)centre.Latitude;
            targetLongitude = (float)centre.Longitude;
            ApplyCamera();
        }

        /// <summary>Leave globe mode.</summary>
        public void Exit()
        {
            _active = false;
        }

        /// <summary>Apply a drag to the globe camera.</summary>
        public void ApplyDrag(Vector2 delta)
        {
            if (!_active)
            {
                return;
            }

            targetLongitude -= delta.x * rotationSensitivity;
            targetLatitude += delta.y * rotationSensitivity;

            targetLatitude = (float)EarthGeodetic.Clamp(targetLatitude, -89.5, 89.5);
            targetLongitude = (float)EarthGeodetic.WrapLongitude(targetLongitude);

            ApplyCamera();
        }

        /// <summary>Apply a pinch to the globe camera.</summary>
        public void ApplyZoom(float delta)
        {
            if (!_active)
            {
                return;
            }

            orbitDistanceMetres = Mathf.Clamp(
                orbitDistanceMetres * (1f - delta * zoomSensitivity),
                minimumDistance, maximumDistance);

            ApplyCamera();
        }

        private void ApplyCamera()
        {
            if (globeCamera == null)
            {
                return;
            }

            Vector3 position = EarthGlobeGeometry.ToWorldDirection(
                targetLatitude, targetLongitude, orbitDistanceMetres);

            globeCamera.transform.position = position;
            globeCamera.transform.rotation = Quaternion.LookRotation(-position.normalized,
                                                                   Vector3.up);
        }

        /// <summary>
        /// Convert a screen position into a geographic coordinate by
        /// intersecting the pick ray with the WGS84 ellipsoid.
        /// </summary>
        public bool TryPick(Vector2 screenPosition, out GeodeticPosition position)
        {
            position = default;

            if (globeCamera == null)
            {
                return false;
            }

            Ray ray = globeCamera.ScreenPointToRay(screenPosition);

            if (!EarthGlobeGeometry.IntersectEllipsoid(ray.origin, ray.direction,
                                                       out double distance))
            {
                return false;
            }

            Vector3 hit = ray.origin + ray.direction * (float)distance;
            GeodeticPosition geodetic = EarthGlobeGeometry.ToGeodetic(hit);

            position = new GeodeticPosition(geodetic.Latitude, geodetic.Longitude, 0.0);
            return true;
        }

        /// <summary>Move the target to a screen position.</summary>
        public bool SetTargetFromScreen(Vector2 screenPosition)
        {
            if (!TryPick(screenPosition, out GeodeticPosition picked))
            {
                return false;
            }

            targetLatitude = (float)picked.Latitude;
            targetLongitude = (float)picked.Longitude;
            ApplyCamera();
            return true;
        }

        /// <summary>Set the target directly from a coordinate.</summary>
        public void SetTarget(double latitude, double longitude)
        {
            targetLatitude = (float)Mathf.Clamp((float)latitude, -89.5f, 89.5f);
            targetLongitude = (float)EarthGeodetic.WrapLongitude(longitude);
            ApplyCamera();
        }

        /// <summary>Confirm the current target and notify the listeners.</summary>
        public void Confirm()
        {
            LocationConfirmed?.Invoke(targetLatitude, targetLongitude);
        }

        private void Update()
        {
            if (!_active)
            {
                return;
            }

            if (coordinateText != null)
            {
                coordinateText.text = $"{targetLatitude:F4}, {targetLongitude:F4}";
            }

            if (targetText != null)
            {
                targetText.text =
                    $"{EarthHUD.FormatDegrees(targetLatitude, "N", "S")}  " +
                    $"{EarthHUD.FormatDegrees(targetLongitude, "E", "W")}";
            }
        }
    }

    /// <summary>Geometry helpers for the globe camera.</summary>
    public static class EarthGlobeGeometry
    {
        /// <summary>A unit vector pointing at the given geographic position.</summary>
        public static Vector3 ToWorldDirection(double latitude, double longitude)
        {
            double lat = latitude * Mathf.Deg2Rad;
            double lon = longitude * Mathf.Deg2Rad;

            double x = Math.Cos(lat) * Math.Cos(lon);
            double y = Math.Cos(lat) * Math.Sin(lon);
            double z = Math.Sin(lat);

            return new Vector3((float)x, (float)y, (float)z);
        }

        /// <summary>A position at the given altitude above the given coordinate.</summary>
        public static Vector3 ToWorldDirection(double latitude, double longitude,
                                               double altitudeMetres)
        {
            double radius = EarthGeodetic.SemiMajorAxis + altitudeMetres;
            return ToWorldDirection(latitude, longitude) * (float)radius;
        }

        /// <summary>Convert a world position into a geodetic position.</summary>
        public static GeodeticPosition ToGeodetic(Vector3 position)
        {
            GeodeticPosition result = EarthGeodetic.EcefToGeodetic(position.x, position.y,
                                                                    position.z);
            return result;
        }

        /// <summary>
        /// Intersect a ray with the WGS84 ellipsoid.
        /// Returns false when the ray misses the ellipsoid.
        /// </summary>
        public static bool IntersectEllipsoid(Vector3 origin, Vector3 direction,
                                              out double distance)
        {
            distance = 0.0;

            const double a = EarthGeodetic.SemiMajorAxis;
            const double b = EarthGeodetic.SemiMinorAxis;

            // Work in a frame where the ellipsoid is a unit sphere.
            double ox = origin.x / a;
            double oy = origin.y / a;
            double oz = origin.z / b;
            double dx = direction.x / a;
            double dy = direction.y / a;
            double dz = direction.z / b;

            double qa = dx * dx + dy * dy + dz * dz;
            double qb = 2.0 * (ox * dx + oy * dy + oz * dz);
            double qc = ox * ox + oy * oy + oz * oz - 1.0;

            double discriminant = qb * qb - 4.0 * qa * qc;
            if (discriminant < 0.0)
            {
                return false;
            }

            double root = Math.Sqrt(discriminant);
            double t0 = (-qb - root) / (2.0 * qa);
            double t1 = (-qb + root) / (2.0 * qa);

            double t = t0 > 0.0 ? t0 : t1;
            if (t <= 0.0)
            {
                return false;
            }

            // The parameter t is in the scaled frame; convert it back to the
            // number of ray parameters travelled.
            Vector3 hit = origin + direction * (float)t;
            distance = (hit - origin).magnitude;
            return true;
        }
    }
}
