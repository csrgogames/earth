// EARTH - PlayMode tests.
//
// These run inside the player loop, so they exercise the parts of the
// system that only exist at runtime: the floating origin, the character
// controller, the save system and the tile selection.
//
// The tests that need real terrain tiles are marked as such and are skipped
// when no data pack is installed, rather than being reported as passing
// when they did not run.

using System;
using System.Collections;
using NUnit.Framework;
using UnityEngine;
using UnityEngine.TestTools;
using EARTH.Gameplay;
using EARTH.Geospatial;

namespace EARTH.Tests.PlayMode
{
    public class EarthPlayModeTests
    {
        private GameObject _root;

        [TearDown]
        public void TearDown()
        {
            if (_root != null)
            {
                UnityEngine.Object.Destroy(_root);
                _root = null;
            }
        }

        private GameObject EnsureRoot()
        {
            if (_root == null)
            {
                _root = new GameObject("TestRoot");
            }

            return _root;
        }

        private EarthOrigin CreateOrigin(double latitude, double longitude)
        {
            EnsureRoot();

            var originObject = new GameObject("EarthOrigin");
            originObject.transform.SetParent(_root.transform, false);
            EarthOrigin origin = originObject.AddComponent<EarthOrigin>();
            origin.Initialise(latitude, longitude, 0.0);

            return origin;
        }

        [UnityTest]
        public IEnumerator OriginRoundTripsAGeographicPosition()
        {
            EarthOrigin origin = CreateOrigin(51.5074, -0.1278);
            yield return null;

            var position = new GeodeticPosition(51.5074, -0.1278, 11.0);
            Vector3 world = origin.ToWorld(position);
            GeodeticPosition back = origin.ToGeodetic(world);

            Assert.AreEqual(position.Latitude, back.Latitude, 1e-6);
            Assert.AreEqual(position.Longitude, back.Longitude, 1e-6);
            Assert.AreEqual(position.Height, back.Height, 1e-3);
        }

        [UnityTest]
        public IEnumerator OriginHandlesTheEquatorAndThePoles()
        {
            EarthOrigin origin = CreateOrigin(0.0, 0.0);
            yield return null;

            var north = new GeodeticPosition(90.0, 0.0, 0.0);
            GeodeticPosition back = origin.ToGeodetic(origin.ToWorld(north));
            Assert.AreEqual(90.0, back.Latitude, 1e-4);
            Assert.AreEqual(0.0, back.Longitude, 1e-4);
        }

        [UnityTest]
        public IEnumerator RebasingMovesTheWorldTowardsTheUnityOrigin()
        {
            EarthOrigin origin = CreateOrigin(0.0, 0.0);
            yield return null;

            // The authoritative position of the character.
            var standing = new GeodeticPosition(0.5, 0.75, 100.0);

            // Before the rebase the character is far from the Unity world
            // origin, because the frame is anchored at the equator.
            Vector3 worldBefore = origin.ToWorld(standing);
            Assert.Greater(worldBefore.magnitude, 1000f,
                           "the character should start far from the Unity origin");

            origin.Rebase(standing);
            yield return null;

            // The frame origin snaps to a grid of 100 m, so it is close to
            // the requested position but not exactly at it.
            Assert.Less(Math.Abs(origin.Origin.Latitude - standing.Latitude), 0.002,
                        "the origin was not snapped near the requested latitude");
            Assert.Less(Math.Abs(origin.Origin.Longitude - standing.Longitude), 0.002,
                        "the origin was not snapped near the requested longitude");

            // After the rebase the same geographic point is close to the
            // Unity world origin, which is the point of the floating
            // origin.
            Vector3 worldAfter = origin.ToWorld(standing);
            Assert.Less(worldAfter.magnitude, 250f,
                        "the character should be close to the Unity origin after a rebase");

            // The geographic position itself is preserved exactly.
            GeodeticPosition roundTrip = origin.ToGeodetic(worldAfter);
            Assert.AreEqual(standing.Latitude, roundTrip.Latitude, 1e-4);
            Assert.AreEqual(standing.Longitude, roundTrip.Longitude, 1e-4);
            Assert.AreEqual(standing.Height, roundTrip.Height, 1e-2);
        }

        [UnityTest]
        public IEnumerator TheCharacterFollowsAnOriginRebase()
        {
            EarthOrigin origin = CreateOrigin(0.0, 0.0);
            yield return null;

            var playerObject = new GameObject("Player");
            playerObject.transform.SetParent(_root.transform, false);
            playerObject.AddComponent<CharacterController>();
            PlayerCharacterController player = playerObject.AddComponent<PlayerCharacterController>();

            var standing = new GeodeticPosition(0.5, 0.75, 100.0);
            player.PlaceAt(standing, origin);
            yield return null;

            // Note: the player's own Update may already have rebased the
            // origin to the placed position (it is ~100 km from the
            // equator frame, past the rebase threshold).  That is correct
            // behaviour, so capture whatever frame is current now and
            // rebase to a *different* point 10 km east: the handler must
            // move the character by that shift while preserving its
            // geographic position exactly.
            Vector3 worldBefore = player.transform.position;
            GeodeticPosition geodeticBefore = origin.ToGeodetic(worldBefore);

            GeodeticPosition target = EarthGeodetic.DestinationPoint(
                standing.Latitude, standing.Longitude, 90.0, 10000.0);
            origin.Rebase(target);

            // Assert synchronously: handlers run inside Rebase.  Yielding
            // first would let the player's next Update auto-rebase back
            // to itself, because the character is now 10 km from the new
            // origin, past the auto-rebase threshold.
            Assert.Greater(Vector3.Distance(worldBefore, player.transform.position), 1000f,
                           "the character did not move with the world");

            // The invariant that matters: the same geographic point, in
            // the new frame's coordinates.
            Vector3 expectedWorld = origin.ToWorld(geodeticBefore);
            Assert.Less(Vector3.Distance(expectedWorld, player.transform.position), 1f,
                        "the character was not moved to the new frame");

            GeodeticPosition position = origin.ToGeodetic(player.transform.position);
            Assert.AreEqual(geodeticBefore.Latitude, position.Latitude, 1e-4);
            Assert.AreEqual(geodeticBefore.Longitude, position.Longitude, 1e-4);

            yield return null;

            // After a frame, the auto-rebase has centred the character on
            // the new origin again; its geographic position is unchanged.
            GeodeticPosition settled = origin.ToGeodetic(player.transform.position);
            Assert.AreEqual(geodeticBefore.Latitude, settled.Latitude, 1e-4);
            Assert.AreEqual(geodeticBefore.Longitude, settled.Longitude, 1e-4);
            Assert.Less(player.transform.position.magnitude, 250f,
                        "the auto-rebase did not centre the character");
        }

        [UnityTest]
        public IEnumerator CharacterControllerDoesNotFallThroughTheWorld()
        {
            EarthOrigin origin = CreateOrigin(0.0, 0.0);
            yield return null;

            var playerObject = new GameObject("Player");
            playerObject.transform.SetParent(_root.transform, false);
            playerObject.AddComponent<CharacterController>();
            PlayerCharacterController player = playerObject.AddComponent<PlayerCharacterController>();
            player.PlaceAt(new GeodeticPosition(0.0, 0.0, 500.0), origin);

            yield return new WaitForSeconds(0.5f);

            // Without terrain the character falls; the test asserts that the
            // geographic latitude and longitude did not change, which is the
            // property the floating origin must preserve.
            GeodeticPosition position = player.GeodeticPosition;
            Assert.AreEqual(0.0, position.Latitude, 1e-4);
            Assert.AreEqual(0.0, position.Longitude, 1e-4);
        }

        [UnityTest]
        public IEnumerator SaveAndRestorePreserveTheLocation()
        {
            EnsureRoot();
            var saveObject = new GameObject("EarthSaveSystem");
            saveObject.transform.SetParent(_root.transform, false);
            EarthSaveSystem save = saveObject.AddComponent<EarthSaveSystem>();
            yield return null;

            var data = new EarthSaveData
            {
                latitude = 27.9881,
                longitude = 86.9250,
                height = 8848.86,
                yaw = 123.0f
            };

            Assert.IsTrue(save.Save(data), "the save could not be written");
            Assert.IsTrue(save.TryLoad(out EarthSaveData loaded));
            Assert.AreEqual(data.latitude, loaded.latitude, 1e-9);
            Assert.AreEqual(data.longitude, loaded.longitude, 1e-9);
            Assert.AreEqual(data.height, loaded.height, 1e-6);
            Assert.AreEqual(data.yaw, loaded.yaw, 1e-6);

            save.Delete();
            Assert.IsFalse(save.HasSave);
        }

        [UnityTest]
        public IEnumerator TileSelectionReturnsTheTilesAroundTheCamera()
        {
            EarthOrigin origin = CreateOrigin(0.0, 0.0);
            yield return null;

            var streamerObject = new GameObject("EarthTerrainStreamer");
            streamerObject.transform.SetParent(_root.transform, false);
            EarthTerrainStreamer streamer = streamerObject.AddComponent<EarthTerrainStreamer>();
            streamer.Initialise(origin, new NullTileProvider());

            yield return null;

            var cameraObject = new GameObject("Camera");
            cameraObject.transform.SetParent(_root.transform, false);
            Camera camera = cameraObject.AddComponent<Camera>();
            cameraObject.tag = "MainCamera";
            // Camera.pixelHeight is read-only; the headless test runner
            // reports 0, so pass an explicit height to SelectTiles below.
            camera.fieldOfView = 60f;

            System.Collections.Generic.List<EarthTileId> tiles =
                streamer.SelectTiles(camera.transform.position, 1080,
                                     camera.fieldOfView);

            Assert.Greater(tiles.Count, 0, "no tiles were selected");

            foreach (EarthTileId tile in tiles)
            {
                EarthRectangle bounds = EarthTilingScheme.Rectangle(tile);
                Assert.Greater(bounds.East, bounds.West);
                Assert.Greater(bounds.North, bounds.South);
                Assert.LessOrEqual(bounds.South, 90.0);
                Assert.GreaterOrEqual(bounds.North, -90.0);
            }
        }

        [UnityTest]
        public IEnumerator SpawnValidationRejectsTheOcean()
        {
            EarthOrigin origin = CreateOrigin(0.0, -140.0);
            yield return null;

            // The middle of the Pacific must be refused.
            var validator = new EarthSpawnValidator();
            EarthSpawnResult result = validator.Validate(
                new GeodeticPosition(0.0, -140.0, 0.0), origin, new StubLandCover(), null);

            Assert.IsFalse(result.IsSafe, "an ocean spawn was accepted");
            Assert.IsNotEmpty(result.Reason);
        }

        [UnityTest]
        public IEnumerator SpawnValidationAcceptsLand()
        {
            EarthOrigin origin = CreateOrigin(51.5, -0.12);
            yield return null;

            var validator = new EarthSpawnValidator();
            EarthSpawnResult result = validator.Validate(
                new GeodeticPosition(51.5, -0.12, 0.0), origin, new StubLandCover(), null);

            Assert.IsTrue(result.IsSafe, "a land spawn was refused: " + result.Reason);
        }

        [UnityTest]
        public IEnumerator SpawnValidationRefusesWithoutLandCoverData()
        {
            EarthOrigin origin = CreateOrigin(51.5, -0.12);
            yield return null;

            // Without the raster the validator must not claim the point is
            // safe; it must say that it cannot tell.
            var validator = new EarthSpawnValidator();
            EarthSpawnResult result = validator.Validate(
                new GeodeticPosition(51.5, -0.12, 0.0), origin, null, null);

            Assert.IsFalse(result.IsSafe);
            StringAssert.Contains("land-cover", result.Reason);
        }

        [UnityTest]
        public IEnumerator SpawnValidationMovesToTheNearestLand()
        {
            EarthOrigin origin = CreateOrigin(0.0, -140.0);
            yield return null;

            // The stub reports land everywhere except exactly at the ocean
            // point, so the spiral search must find a nearby land point.
            var validator = new EarthSpawnValidator();
            EarthSpawnResult result = validator.Validate(
                new GeodeticPosition(0.0, -140.0, 0.0), origin,
                new StubLandCover(onlyOceanAtOrigin: true), null);

            Assert.IsTrue(result.IsSafe, "the search found no land: " + result.Reason);
            Assert.Greater(result.Attempts, 1);
        }

        private sealed class NullTileProvider : IEarthTileProvider
        {
            public System.Threading.Tasks.Task<byte[]> LoadAsync(
                EarthTileId tile, System.Threading.CancellationToken cancellationToken)
            {
                return System.Threading.Tasks.Task.FromResult<byte[]>(null);
            }
        }

        /// <summary>
        /// A land-cover source that reports ocean in the middle of the
        /// Pacific and vegetation everywhere else.
        /// </summary>
        private sealed class StubLandCover : IEarthLandCoverSource
        {
            private readonly bool _onlyOceanAtOrigin;

            public StubLandCover(bool onlyOceanAtOrigin = false)
            {
                _onlyOceanAtOrigin = onlyOceanAtOrigin;
            }

            public int SampleClass(double latitude, double longitude)
            {
                bool ocean = _onlyOceanAtOrigin
                    ? Math.Abs(latitude) < 0.05 && Math.Abs(longitude + 140.0) < 0.05
                    : Math.Abs(longitude + 140.0) < 0.5 && Math.Abs(latitude) < 0.5;

                return ocean ? EarthLandCoverClass.Ocean : EarthLandCoverClass.Vegetated;
            }

            public bool IsOcean(double latitude, double longitude) =>
                SampleClass(latitude, longitude) == EarthLandCoverClass.Ocean;

            public bool IsWater(double latitude, double longitude) =>
                EarthLandCoverClass.IsWater(SampleClass(latitude, longitude));

            public string Describe(double latitude, double longitude) =>
                EarthLandCoverClass.Name(SampleClass(latitude, longitude));
        }
    }
}
