// EARTH - runtime material library.
//
// Creates the shared URP materials at runtime so that the project does not
// depend on hand-authored binary .asset files that cannot be reviewed in
// source control.  Materials are built from URP's built-in shaders and then
// tuned per quality tier.

using System.Collections.Generic;
using UnityEngine;
using UnityEngine.Rendering;

namespace EARTH.Geospatial
{
    /// <summary>Creates and owns the shared runtime materials.</summary>
    public sealed class EarthMaterialLibrary : MonoBehaviour
    {
        private static EarthMaterialLibrary _instance;

        private readonly Dictionary<string, Material> _materials = new Dictionary<string, Material>();

        public Material TerrainMaterial { get; private set; }
        public Material WaterMaterial { get; private set; }
        public Material FoliageMaterial { get; private set; }
        public Material RockMaterial { get; private set; }
        public Material SkirtMaterial { get; private set; }
        public Material AtmosphereMaterial { get; private set; }

        public static EarthMaterialLibrary Instance
        {
            get
            {
                if (_instance == null)
                {
                    var go = new GameObject("EarthMaterialLibrary");
                    _instance = go.AddComponent<EarthMaterialLibrary>();
                    DontDestroyOnLoad(go);
                    _instance.Build();
                }

                return _instance;
            }
        }

        private void Build()
        {
            TerrainMaterial = CreateLit("Earth/Terrain", new Color(0.42f, 0.38f, 0.30f), 0.92f);
            WaterMaterial = CreateLit("Earth/Water", new Color(0.05f, 0.16f, 0.26f), 0.08f);
            FoliageMaterial = CreateLit("Earth/Foliage", new Color(0.16f, 0.30f, 0.11f), 0.88f);
            RockMaterial = CreateLit("Earth/Rock", new Color(0.33f, 0.31f, 0.29f), 0.85f);
            SkirtMaterial = CreateLit("Earth/Skirt", new Color(0.22f, 0.20f, 0.18f), 0.95f);
            AtmosphereMaterial = CreateLit("Earth/Atmosphere", new Color(0.45f, 0.62f, 0.85f), 0.0f);
        }

        private Material CreateLit(string name, Color colour, float smoothness)
        {
            Shader shader = Shader.Find("Universal Render Pipeline/Lit");
            if (shader == null)
            {
                shader = Shader.Find("Standard");
            }

            if (shader == null)
            {
                // new Material(null) throws; a missing material only
                // costs the surface its shading, so degrade instead of
                // taking the whole application down at startup.
                Debug.LogError(
                    $"EARTH: no shader is available for material '{name}'.");
                _materials[name] = null;
                return null;
            }

            var material = new Material(shader) { name = name };
            if (material.HasProperty("_BaseColor"))
            {
                material.SetColor("_BaseColor", colour);
            }

            if (material.HasProperty("_Smoothness"))
            {
                material.SetFloat("_Smoothness", smoothness);
            }

            if (material.HasProperty("_Glossiness"))
            {
                material.SetFloat("_Glossiness", smoothness);
            }

            if (material.HasProperty("_WorkflowMode"))
            {
                material.SetFloat("_WorkflowMode", 1f); // metallic
            }

            if (material.HasProperty("_Surface"))
            {
                material.SetFloat("_Surface", 0f); // opaque
            }

            _materials[name] = material;
            return material;
        }

        /// <summary>Fetch or create a material by name.</summary>
        public Material Get(string name)
        {
            if (_materials.TryGetValue(name, out Material material))
            {
                return material;
            }

            return CreateLit(name, Color.white, 0.5f);
        }
    }
}
