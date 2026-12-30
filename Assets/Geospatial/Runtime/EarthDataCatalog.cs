// EARTH - runtime dataset catalogue.
//
// The catalogue is the runtime view of data/manifest.json: it records which
// datasets are installed on the device, what their coverage and resolution
// are, and where the tiles live.  The debug overlay and the spawn validator
// read from it so that the UI can state the truth about the data under the
// player instead of implying coverage that does not exist.

using System;
using System.Collections.Generic;
using UnityEngine;

namespace EARTH.Geospatial
{
    /// <summary>Coverage status of a single dataset on this device.</summary>
    public enum DatasetStatus
    {
        /// <summary>Not downloaded.</summary>
        NotInstalled,

        /// <summary>Downloaded and usable.</summary>
        Installed,

        /// <summary>Only a coarse global fallback is available.</summary>
        CoarseOnly
    }

    /// <summary>One installed dataset.</summary>
    [Serializable]
    public sealed class DatasetRecord
    {
        public string name;
        public string provider;
        public string version;
        public string licence;
        public string attribution;
        public string sourceUrl;
        public string crs;
        public string verticalDatum;
        public string resolution;
        public string coverage;
        public DatasetStatus status = DatasetStatus.NotInstalled;
        public string localPath = string.Empty;
        public double coverageMinLatitude;
        public double coverageMaxLatitude;
        public double coverageMinLongitude;
        public double coverageMaxLongitude;
    }

    /// <summary>Catalogue of the datasets available to the running client.</summary>
    [DisallowMultipleComponent]
    public sealed class EarthDataCatalog : MonoBehaviour
    {
        [SerializeField] private List<DatasetRecord> datasets = new List<DatasetRecord>();
        [SerializeField] private string manifestVersion = string.Empty;

        private static EarthDataCatalog _instance;

        public static EarthDataCatalog Instance
        {
            get
            {
                if (_instance == null)
                {
                    _instance = FindFirstObjectByType<EarthDataCatalog>();
                }

                return _instance;
            }
        }

        /// <summary>All known datasets.</summary>
        public IReadOnlyList<DatasetRecord> Datasets => datasets;

        /// <summary>The version of the installed data manifest.</summary>
        public string ManifestVersion => manifestVersion;

        /// <summary>Register or replace a dataset record.</summary>
        public void Register(DatasetRecord record)
        {
            if (record == null)
            {
                return;
            }

            for (int i = 0; i < datasets.Count; i++)
            {
                if (datasets[i] != null &&
                    string.Equals(datasets[i].name, record.name, StringComparison.Ordinal))
                {
                    datasets[i] = record;
                    return;
                }
            }

            datasets.Add(record);
        }

        /// <summary>Find a dataset by name.</summary>
        public DatasetRecord Find(string name)
        {
            foreach (DatasetRecord record in datasets)
            {
                if (record != null &&
                    string.Equals(record.name, name, StringComparison.OrdinalIgnoreCase))
                {
                    return record;
                }
            }

            return null;
        }

        /// <summary>
        /// True when the given position is covered by at least one installed
        /// elevation dataset.
        /// </summary>
        public bool IsElevationCovered(double latitude, double longitude)
        {
            foreach (DatasetRecord record in datasets)
            {
                if (record == null || record.status != DatasetStatus.Installed)
                {
                    continue;
                }

                if (latitude >= record.coverageMinLatitude &&
                    latitude <= record.coverageMaxLatitude &&
                    longitude >= record.coverageMinLongitude &&
                    longitude <= record.coverageMaxLongitude)
                {
                    return true;
                }
            }

            return false;
        }

        /// <summary>
        /// A short human-readable summary of the data under a position, used
        /// by the debug overlay.
        /// </summary>
        public string DescribeCoverage(double latitude, double longitude)
        {
            foreach (DatasetRecord record in datasets)
            {
                if (record == null)
                {
                    continue;
                }

                bool inside = latitude >= record.coverageMinLatitude &&
                              latitude <= record.coverageMaxLatitude &&
                              longitude >= record.coverageMinLongitude &&
                              longitude <= record.coverageMaxLongitude;

                if (inside && record.status == DatasetStatus.Installed)
                {
                    return $"{record.name} {record.version} @ {record.resolution}";
                }
            }

            return "no measured elevation installed (global base only)";
        }
    }
}
