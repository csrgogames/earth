// EARTH - runtime access to the land-cover class raster.
//
// The land-cover class raster produced by the offline pipeline is a
// nearest-neighbour lookup table: the class value must be read exactly, so
// the texture is loaded with point filtering and no mipmaps.
//
// The raster ships inside the data archive and is extracted by
// EarthAssetBootstrap before the game starts.

using System;
using System.Collections;
using System.IO;
using UnityEngine;
using UnityEngine.Networking;

namespace EARTH.Geospatial
{
    /// <summary>The land-cover classes produced by the data pipeline.</summary>
    public static class EarthLandCoverClass
    {
        public const int Unknown = 0;
        public const int Ocean = 1;
        public const int InlandWater = 2;
        public const int Ice = 3;
        public const int Desert = 4;
        public const int Mountain = 5;
        public const int Tundra = 6;
        public const int Plain = 7;
        public const int Plateau = 8;
        public const int Lowland = 9;
        public const int Wetland = 10;
        public const int Valley = 11;
        public const int Foothills = 12;
        public const int Vegetated = 13;

        /// <summary>The display name of a class value.</summary>
        public static string Name(int value)
        {
            switch (value)
            {
                case Ocean: return "Ocean";
                case InlandWater: return "Inland water";
                case Ice: return "Ice";
                case Desert: return "Desert";
                case Mountain: return "Mountain";
                case Tundra: return "Tundra";
                case Plain: return "Plain";
                case Plateau: return "Plateau";
                case Lowland: return "Lowland";
                case Wetland: return "Wetland";
                case Valley: return "Valley";
                case Foothills: return "Foothills";
                case Vegetated: return "Vegetated";
                default: return "Unknown";
            }
        }

        /// <summary>True when the class is a kind of water.</summary>
        public static bool IsWater(int value) =>
            value == Ocean || value == InlandWater;
    }

    /// <summary>
    /// A source of land-cover classes.
    ///
    /// The interface exists so that gameplay systems can be tested without a
    /// GPU and without the data pack installed.
    /// </summary>
    public interface IEarthLandCoverSource
    {
        /// <summary>The land-cover class at a position, or -1 when unknown.</summary>
        int SampleClass(double latitude, double longitude);

        /// <summary>True when the position is ocean.</summary>
        bool IsOcean(double latitude, double longitude);

        /// <summary>True when the position is any kind of water.</summary>
        bool IsWater(double latitude, double longitude);

        /// <summary>The human-readable class name.</summary>
        string Describe(double latitude, double longitude);
    }

    /// <summary>Runtime access to the land-cover class raster.</summary>
    [DisallowMultipleComponent]
    public sealed class EarthLandCover : MonoBehaviour, IEarthLandCoverSource
    {
        [Tooltip("8-bit land-cover class texture produced by the data pipeline.")]
        [SerializeField] private Texture2D classTexture;

        [Tooltip("Optional JSON with the class table and provenance.")]
        [SerializeField] private TextAsset index;

        private bool _loaded;

        /// <summary>True when the class raster is available.</summary>
        public bool IsLoaded => _loaded && classTexture != null;

        /// <summary>Provenance text for the loaded land-cover layer.</summary>
        public string Provenance { get; private set; } = string.Empty;

        /// <summary>
        /// Load the class raster from the extracted data archive.  The call
        /// returns immediately; the texture becomes available once the
        /// download finishes.
        /// </summary>
        public void Load(string fileName = "landcover.png")
        {
            if (classTexture == null)
            {
                classTexture = Resources.Load<Texture2D>("landcover");
                if (classTexture != null)
                {
                    ConfigureTexture(classTexture);
                    _loaded = true;
                }
            }

            string path = EarthAssetBootstrap.PackFile("landcover", fileName);

            if (File.Exists(path))
            {
                try
                {
                    byte[] bytes = File.ReadAllBytes(path);
                    ApplyPng(bytes);
                }
                catch (IOException exception)
                {
                    Debug.LogWarning($"EARTH: the land-cover raster could not be read: " +
                                     $"{exception.Message}");
                }

                return;
            }

            StartCoroutine(LoadFromUrl(path));
        }

        private IEnumerator LoadFromUrl(string path)
        {
            string url = EarthAssetBootstrap.ToStreamingUrl(path);

            using UnityWebRequest request = UnityWebRequest.Get(url);
            request.timeout = 60;

            yield return request.SendWebRequest();

            if (request.result != UnityWebRequest.Result.Success)
            {
                Debug.LogWarning($"EARTH: the land-cover raster could not be loaded " +
                                 $"({request.responseCode}): {request.error}");
                yield break;
            }

            ApplyPng(request.downloadHandler.data);
        }

        private void ApplyPng(byte[] bytes)
        {
            var texture = new Texture2D(2, 2, TextureFormat.RGBA32, false, false)
            {
                filterMode = FilterMode.Point,
                wrapMode = TextureWrapMode.Clamp
            };

            if (!ImageConversion.LoadImage(texture, bytes, false))
            {
                Debug.LogWarning("EARTH: the land-cover raster is not a valid PNG.");
                Destroy(texture);
                return;
            }

            ConfigureTexture(texture);

            if (classTexture != null && classTexture != texture)
            {
                Destroy(classTexture);
            }

            classTexture = texture;
            _loaded = true;
        }

        private static void ConfigureTexture(Texture2D texture)
        {
            texture.filterMode = FilterMode.Point;
            texture.wrapMode = TextureWrapMode.Clamp;
            texture.mipmapCount = 1;
            texture.anisoLevel = 0;
        }

        /// <summary>
        /// Sample the land-cover class at a geographic position.
        /// Returns -1 when no raster is loaded.
        /// </summary>
        public int SampleClass(double latitude, double longitude)
        {
            if (classTexture == null)
            {
                return -1;
            }

            int width = classTexture.width;
            int height = classTexture.height;

            double u = (longitude + 180.0) / 360.0;
            double v = (latitude + 90.0) / 180.0;

            int x = (int)Math.Floor(u * width);
            int y = (int)Math.Floor(v * height);

            x = Mathf.Clamp(x, 0, width - 1);
            y = Mathf.Clamp(y, 0, height - 1);

            Color32 pixel = classTexture.GetPixel(x, y);
            return pixel.r;
        }

        /// <summary>True when the position is ocean according to the class raster.</summary>
        public bool IsOcean(double latitude, double longitude)
        {
            int value = SampleClass(latitude, longitude);
            return value == EarthLandCoverClass.Ocean;
        }

        /// <summary>True when the position is any kind of water.</summary>
        public bool IsWater(double latitude, double longitude)
        {
            int value = SampleClass(latitude, longitude);
            return EarthLandCoverClass.IsWater(value);
        }

        /// <summary>The name of the land-cover class at a position.</summary>
        public string Describe(double latitude, double longitude)
        {
            int value = SampleClass(latitude, longitude);
            return value < 0 ? "unavailable" : EarthLandCoverClass.Name(value);
        }
    }
}
