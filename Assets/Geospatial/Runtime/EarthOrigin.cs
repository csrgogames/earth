// EARTH - floating origin.
//
// The planet is never represented in Unity world coordinates.  Instead the
// authoritative player position is a WGS84 geodetic position, and Unity world
// coordinates are ENU offsets from a local tangent frame that is anchored at
// a movable geographic origin.
//
// The frame origin sits at the Unity world origin.  When the player travels
// further than the rebase distance, the frame is re-anchored at the player's
// snapped geographic position and every world object is moved so that it
// keeps its geographic position.  The objects therefore stay close to the
// Unity world origin, which keeps the single precision of the Unity world
// coordinates well below the size of a footstep.
//
// The objects that hold a world position recompute it from their geographic
// position when the rebase is announced, so the geographic position of the
// player, of the camera and of the terrain is preserved exactly.

using System;
using System.Collections.Generic;
using UnityEngine;

namespace EARTH.Geospatial
{
    /// <summary>
    /// Implemented by the objects whose world position has to follow an
    /// origin rebase.  The handler is called after the new frame is in
    /// place, so the world position can be recomputed exactly from the
    /// geographic position.
    /// </summary>
    public interface IEarthRebaseHandler
    {
        /// <summary>Called after the origin has been rebased.</summary>
        void OnOriginRebased();
    }

    /// <summary>
    /// Maintains the mapping between authoritative geodetic coordinates and
    /// Unity world coordinates.
    /// </summary>
    [DisallowMultipleComponent]
    public sealed class EarthOrigin : MonoBehaviour
    {
        private static readonly List<IEarthRebaseHandler> _handlers =
            new List<IEarthRebaseHandler>();

        [Tooltip("Rebase when the player moves further than this many metres from the origin.")]
        [SerializeField] private float rebaseDistance = 250f;

        [Tooltip("Seconds between rebase evaluations.")]
        [SerializeField] private float rebaseInterval = 0.5f;

        [Tooltip("Snap the origin to a grid of this many metres so that rebasing does not jitter.")]
        [SerializeField] private float originSnapMetres = 100f;

        private GeodeticPosition _origin;
        private EarthGeodetic.LocalTangentFrame _frame;
        private Vector3Double _originEcef;
        private float _rebaseTimer;
        private bool _initialised;

        /// <summary>Raised after the origin has been rebased.</summary>
        public event Action Rebased;

        /// <summary>The current origin as a geodetic position.</summary>
        public GeodeticPosition Origin => _origin;

        /// <summary>The ENU frame anchored at the current origin.</summary>
        public EarthGeodetic.LocalTangentFrame Frame => _frame;

        /// <summary>
        /// The translation that the last rebase applied to the world
        /// objects.  It is the offset of the old frame origin in the new
        /// frame, expressed in metres.
        /// </summary>
        public Vector3 LastShift { get; private set; }

        /// <summary>Distance in metres from the origin to a world position.</summary>
        public float DistanceFromOrigin(Vector3 worldPosition)
        {
            Vector3 delta = worldPosition - transform.position;
            return delta.magnitude;
        }

        /// <summary>Initialise the origin at a specific geodetic position.</summary>
        public void Initialise(double latitude, double longitude, double height)
        {
            _origin = new GeodeticPosition(latitude, longitude, height);
            _frame = new EarthGeodetic.LocalTangentFrame(latitude, longitude, height);
            _originEcef = EarthGeodetic.GeodeticToEcef(latitude, longitude, height);
            _initialised = true;
            transform.position = Vector3.zero;
        }

        /// <summary>
        /// Convert a geodetic position into Unity world coordinates.
        /// </summary>
        public Vector3 ToWorld(GeodeticPosition position)
        {
            Vector3Double ecef =
                EarthGeodetic.GeodeticToEcef(position.Latitude, position.Longitude,
                                              position.Height);
            Vector3Double local = _frame.EcefToLocal(ecef.X, ecef.Y, ecef.Z);
            return new Vector3((float)local.X, (float)local.Y, (float)local.Z);
        }

        /// <summary>
        /// Convert a geodetic position into world coordinates relative to the
        /// origin, ignoring the origin's own world position.
        /// </summary>
        public Vector3 ToWorldOffset(GeodeticPosition position)
        {
            Vector3Double ecef =
                EarthGeodetic.GeodeticToEcef(position.Latitude, position.Longitude,
                                              position.Height);
            Vector3Double local = _frame.EcefToLocal(ecef.X, ecef.Y, ecef.Z);
            return new Vector3((float)local.X, (float)local.Y, (float)local.Z);
        }

        /// <summary>
        /// Convert Unity world coordinates back into a geodetic position.
        /// </summary>
        public GeodeticPosition ToGeodetic(Vector3 worldPosition)
        {
            Vector3 local = worldPosition - transform.position;
            return _frame.LocalToGeodetic(local.x, local.y, local.z);
        }

        /// <summary>Convert Unity world coordinates into an ENU offset (no origin offset).</summary>
        public Vector3Double ToLocal(Vector3 worldPosition)
        {
            Vector3 local = worldPosition - transform.position;
            return new Vector3Double(local.x, local.y, local.z);
        }

        /// <summary>Get the terrain height at a geodetic position, in metres.</summary>
        public double HeightAt(GeodeticPosition position)
        {
            return position.Height;
        }

        /// <summary>
        /// Called by the character controller.  Rebases the origin when the
        /// player has travelled far enough, keeping Unity's single-precision
        /// world coordinates accurate.
        /// </summary>
        public void RequestRebase(GeodeticPosition playerPosition)
        {
            if (!_initialised)
            {
                Initialise(playerPosition.Latitude, playerPosition.Longitude,
                           playerPosition.Height);
                return;
            }

            Vector3 playerWorld = ToWorld(playerPosition);
            if (playerWorld.magnitude < rebaseDistance)
            {
                return;
            }

            Rebase(playerPosition);
        }

        /// <summary>Perform the rebase now.</summary>
        public void Rebase(GeodeticPosition playerPosition)
        {
            if (!_initialised)
            {
                Initialise(playerPosition.Latitude, playerPosition.Longitude,
                           playerPosition.Height);
                return;
            }

            // Snap the new origin to a grid so that repeated rebases do not
            // produce a different origin every frame.
            double metresPerDegreeLat = EarthTilingScheme.MetresPerDegreeLatitude;
            double metresPerDegreeLon =
                EarthTilingScheme.MetresPerDegreeLongitude(playerPosition.Latitude);

            double snapLat = originSnapMetres / metresPerDegreeLat;
            double snapLon = originSnapMetres / Math.Max(metresPerDegreeLon, 1e-3);

            double newLat = Math.Round(playerPosition.Latitude / snapLat) * snapLat;
            double newLon = EarthGeodetic.WrapLongitude(
                Math.Round(playerPosition.Longitude / snapLon) * snapLon);

            newLat = Math.Max(-90.0, Math.Min(90.0, newLat));

            Vector3Double newOriginEcef =
                EarthGeodetic.GeodeticToEcef(newLat, newLon, 0.0);

            // The offset of the new origin in the old frame's axes.  Every
            // world object moves by the negative of it, so that it keeps its
            // geographic position while it approaches the Unity world origin.
            Vector3Double delta = _frame.EcefToLocal(newOriginEcef.X, newOriginEcef.Y,
                                                      newOriginEcef.Z);
            LastShift = new Vector3((float)-delta.X, (float)-delta.Y, (float)-delta.Z);

            // The frame origin stays at the Unity world origin; the objects
            // move instead of the origin, so the world coordinates of the
            // scene never grow without bound.
            transform.position = Vector3.zero;

            _origin = new GeodeticPosition(newLat, newLon, 0.0);
            _frame = new EarthGeodetic.LocalTangentFrame(newLat, newLon, 0.0);
            _originEcef = newOriginEcef;

            NotifyRebased();
            Rebased?.Invoke();
        }

        /// <summary>Register a handler that has to follow the rebases.</summary>
        public static void RegisterHandler(IEarthRebaseHandler handler)
        {
            if (handler == null || _handlers.Contains(handler))
            {
                return;
            }

            _handlers.Add(handler);
        }

        /// <summary>Remove a registered handler.</summary>
        public static void UnregisterHandler(IEarthRebaseHandler handler)
        {
            if (handler == null)
            {
                return;
            }

            _handlers.Remove(handler);
        }

        private static void NotifyRebased()
        {
            // The list is copied, because a handler may unregister itself
            // while it is being notified.
            IEarthRebaseHandler[] snapshot = _handlers.ToArray();

            foreach (IEarthRebaseHandler handler in snapshot)
            {
                try
                {
                    handler.OnOriginRebased();
                }
                catch (Exception exception)
                {
                    Debug.LogError($"EARTH: the rebase handler " +
                                   $"'{handler.GetType().Name}' failed: " +
                                   $"{exception.Message}");
                }
            }
        }

        private void Update()
        {
            if (!_initialised)
            {
                return;
            }

            _rebaseTimer += Time.deltaTime;
            if (_rebaseTimer >= rebaseInterval)
            {
                _rebaseTimer = 0f;
            }
        }
    }
}
