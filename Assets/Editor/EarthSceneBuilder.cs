// EARTH - procedural scene construction.
//
// The playable scene is built from code rather than from a hand-authored
// binary scene file, so the whole project stays reviewable in source
// control and the scene can never drift out of sync with the scripts.
//
// Run from the command line:
//
//   Unity -batchmode -quit -projectPath . -executeMethod \
//       EARTH.Editor.EarthSceneBuilder.BuildMainScene
//
// The build script calls this automatically when the scene file is missing.

using System.Collections.Generic;
using System.IO;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;
using EARTH.Geospatial;
using EARTH.Gameplay;
using EARTH.Weather;
using EARTH.Update;

namespace EARTH.Editor
{
    /// <summary>Creates the EARTH playable scene.</summary>
    public static class EarthSceneBuilder
    {
        /// <summary>The path of the generated scene, relative to the project.</summary>
        public const string ScenePath = "Assets/Scenes/Main.unity";

        /// <summary>Build the scene and save it.</summary>
        public static void BuildMainScene()
        {
            Scene scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene,
                                                       NewSceneMode.Single);

            var root = new GameObject("EARTH");

            // --- Geospatial core -------------------------------------------
            var origin = new GameObject("EarthOrigin");
            origin.transform.SetParent(root.transform, false);
            EarthOrigin originComponent = origin.AddComponent<EarthOrigin>();
            originComponent.Initialise(20.0, 0.0, 0.0);

            var streamer = new GameObject("EarthTerrainStreamer");
            streamer.transform.SetParent(root.transform, false);
            streamer.AddComponent<EarthTerrainStreamer>();

            var catalog = new GameObject("EarthDataCatalog");
            catalog.transform.SetParent(root.transform, false);
            catalog.AddComponent<EarthDataCatalog>();

            var landCover = new GameObject("EarthLandCover");
            landCover.transform.SetParent(root.transform, false);
            landCover.AddComponent<EarthLandCover>();

            // --- Player and camera -----------------------------------------
            var player = new GameObject("Player");
            player.transform.SetParent(root.transform, false);
            player.AddComponent<CharacterController>();
            player.AddComponent<PlayerCharacterController>();

            var cameraObject = new GameObject("MainCamera");
            cameraObject.transform.SetParent(root.transform, false);
            cameraObject.tag = "MainCamera";
            Camera camera = cameraObject.AddComponent<Camera>();
            cameraObject.AddComponent<AudioListener>();
            cameraObject.AddComponent<ThirdPersonCameraRig>();

            var sky = new GameObject("EarthSkySystem");
            sky.transform.SetParent(root.transform, false);
            sky.AddComponent<EarthSkySystem>();

            var weather = new GameObject("EarthWeatherSystem");
            weather.transform.SetParent(root.transform, false);
            weather.AddComponent<EarthWeatherSystem>();

            var quality = new GameObject("EarthQualityManager");
            quality.transform.SetParent(root.transform, false);
            quality.AddComponent<EarthQualityManager>();

            var overlay = new GameObject("EarthDebugOverlay");
            overlay.transform.SetParent(root.transform, false);
            overlay.AddComponent<EarthDebugOverlay>();

            var save = new GameObject("EarthSaveSystem");
            save.transform.SetParent(root.transform, false);
            save.AddComponent<EarthSaveSystem>();

            var updates = new GameObject("EarthUpdateManager");
            updates.transform.SetParent(root.transform, false);
            updates.AddComponent<EARTH.Update.EarthUpdateManager>();

            Directory.CreateDirectory(Path.GetDirectoryName(ScenePath));
            EditorSceneManager.SaveScene(scene, ScenePath);
            AssetDatabase.Refresh();

            Debug.Log($"EARTH: wrote the playable scene to {ScenePath}");
        }

        /// <summary>Make sure the scene exists before a build.</summary>
        public static void EnsureMainScene()
        {
            if (File.Exists(ScenePath))
            {
                return;
            }

            Debug.Log("EARTH: the playable scene was missing; it is being generated.");
            BuildMainScene();
        }
    }
}
