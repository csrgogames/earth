// EARTH - settings, update and credits panels.
//
// Every control here is wired to something that actually works: the
// graphics preset changes the quality tier, the update button drives the
// real updater, and the credits panel lists the licences of the data that
// is installed on the device.

using System.Collections.Generic;
using UnityEngine;
using UnityEngine.UI;
using EARTH.Geospatial;
using EARTH.Update;

namespace EARTH.UI
{
    /// <summary>The settings / update / credits panel.</summary>
    public sealed class EarthSettingsPanel : MonoBehaviour
    {
        [Header("Panels")]
        [SerializeField] private GameObject root;
        [SerializeField] private GameObject settingsPage;
        [SerializeField] private GameObject updatePage;
        [SerializeField] private GameObject creditsPage;

        [Header("Settings controls")]
        [SerializeField] private Dropdown qualityDropdown;
        [SerializeField] private Slider fpsCapSlider;
        [SerializeField] private Slider lookSensitivitySlider;
        [SerializeField] private Slider joystickSizeSlider;
        [SerializeField] private Slider buttonOpacitySlider;
        [SerializeField] private Toggle invertLookXToggle;
        [SerializeField] private Toggle invertLookYToggle;
        [SerializeField] private Toggle leftHandedToggle;
        [SerializeField] private Toggle realTimeClockToggle;
        [SerializeField] private Toggle wifiOnlyToggle;
        [SerializeField] private Button closeButton;

        [Header("Update controls")]
        [SerializeField] private Button checkForUpdatesButton;
        [SerializeField] private Button downloadUpdateButton;
        [SerializeField] private Button installUpdateButton;
        [SerializeField] private Button deferUpdateButton;
        [SerializeField] private Text updateStatusText;
        [SerializeField] private Slider updateProgressSlider;

        [Header("Credits")]
        [SerializeField] private Text creditsText;

        private EarthQualityManager _quality;
        private EarthUpdateManager _updates;

        private void Awake()
        {
            _quality = FindFirstObjectByType<EarthQualityManager>();
            _updates = FindFirstObjectByType<EarthUpdateManager>();
        }

        private void Start()
        {
            BuildQualityOptions();
            BindSettings();
            BindUpdate();
            BuildCredits();

            if (closeButton != null)
            {
                closeButton.onClick.AddListener(Close);
            }

            if (_updates != null)
            {
                _updates.StateChanged += OnUpdateStateChanged;
            }

            SetActive(false);
        }

        /// <summary>Show or hide the panel.</summary>
        public void SetActive(bool active)
        {
            if (root != null)
            {
                root.SetActive(active);
            }

            Time.timeScale = active ? 0f : 1f;
        }

        /// <summary>Hide the panel.</summary>
        public void Close() => SetActive(false);

        /// <summary>Show the settings page.</summary>
        public void ShowSettings()
        {
            ShowPage(settingsPage);
        }

        /// <summary>Show the update page.</summary>
        public void ShowUpdates()
        {
            ShowPage(updatePage);
            OnUpdateStateChanged(_updates != null ? _updates.State : EarthUpdateState.Idle,
                                _updates != null ? _updates.StatusMessage : string.Empty);
        }

        /// <summary>Show the credits page.</summary>
        public void ShowCredits()
        {
            ShowPage(creditsPage);
        }

        private void ShowPage(GameObject page)
        {
            if (settingsPage != null) settingsPage.SetActive(page == settingsPage);
            if (updatePage != null) updatePage.SetActive(page == updatePage);
            if (creditsPage != null) creditsPage.SetActive(page == creditsPage);
        }

        private void BuildQualityOptions()
        {
            if (qualityDropdown == null)
            {
                return;
            }

            // Dropdown has ClearOptions(), not Clear().
            qualityDropdown.ClearOptions();
            qualityDropdown.SetValueWithoutNotify(0);

            if (_quality == null)
            {
                return;
            }

            foreach (EarthQualityTier tier in _quality.AvailableTiers)
            {
                EarthQualityProfile profile = null;
                switch (tier)
                {
                    case EarthQualityTier.Low: profile = FindProfile(tier); break;
                    case EarthQualityTier.Medium: profile = FindProfile(tier); break;
                    case EarthQualityTier.High: profile = FindProfile(tier); break;
                    case EarthQualityTier.Ultra: profile = FindProfile(tier); break;
                }

                string label = profile != null ? profile.displayName : tier.ToString();
                qualityDropdown.AddOptions(new List<string> { label });
            }

            qualityDropdown.value = Mathf.Clamp((int)_quality.CurrentTier, 0,
                                                 Mathf.Max(0, qualityDropdown.options.Count - 1));
        }

        private EarthQualityProfile FindProfile(EarthQualityTier tier)
        {
            // The manager keeps its profiles private; the display name is
            // enough for the dropdown.
            return _quality.CurrentProfile != null && tier == _quality.CurrentTier
                ? _quality.CurrentProfile
                : null;
        }

        private void BindSettings()
        {
            if (qualityDropdown != null)
            {
                qualityDropdown.onValueChanged.AddListener(index =>
                {
                    if (_quality == null || index < 0 ||
                        index >= _quality.AvailableTiers.Count)
                    {
                        return;
                    }

                    _quality.SetTier(_quality.AvailableTiers[index]);
                });
            }

            if (fpsCapSlider != null)
            {
                fpsCapSlider.value = Application.targetFrameRate <= 0
                    ? 120
                    : Application.targetFrameRate;
                fpsCapSlider.onValueChanged.AddListener(value =>
                {
                    int cap = (int)value;
                    Application.targetFrameRate = cap <= 0 ? -1 : cap;
                    EarthSettings.SetInt("performance.fpsCap", cap);
                });
            }

            if (lookSensitivitySlider != null)
            {
                lookSensitivitySlider.value = EarthSettings.LookSensitivity;
                lookSensitivitySlider.onValueChanged.AddListener(value =>
                    EarthSettings.SetFloat("look.sensitivity", value));
            }

            if (joystickSizeSlider != null)
            {
                joystickSizeSlider.value = EarthSettings.JoystickSize;
                joystickSizeSlider.onValueChanged.AddListener(value =>
                    EarthSettings.SetFloat("controls.joystickSize", value));
            }

            if (buttonOpacitySlider != null)
            {
                buttonOpacitySlider.value = EarthSettings.ButtonOpacity;
                buttonOpacitySlider.onValueChanged.AddListener(value =>
                    EarthSettings.SetFloat("controls.buttonOpacity", value));
            }

            if (invertLookXToggle != null)
            {
                invertLookXToggle.isOn = EarthSettings.InvertLookX;
                invertLookXToggle.onValueChanged.AddListener(value =>
                    EarthSettings.SetBool("look.invertX", value));
            }

            if (invertLookYToggle != null)
            {
                invertLookYToggle.isOn = EarthSettings.InvertLookY;
                invertLookYToggle.onValueChanged.AddListener(value =>
                    EarthSettings.SetBool("look.invertY", value));
            }

            if (leftHandedToggle != null)
            {
                leftHandedToggle.isOn = EarthSettings.LeftHanded;
                leftHandedToggle.onValueChanged.AddListener(value =>
                    EarthSettings.SetBool("controls.leftHanded", value));
            }

            if (realTimeClockToggle != null)
            {
                realTimeClockToggle.isOn = EarthSettings.RealTimeClock;
                realTimeClockToggle.onValueChanged.AddListener(value =>
                    EarthSettings.SetBool("time.realTime", value));
            }

            if (wifiOnlyToggle != null)
            {
                wifiOnlyToggle.isOn = EarthSettings.WifiOnlyDownloads;
                wifiOnlyToggle.onValueChanged.AddListener(value =>
                    EarthSettings.SetBool("network.wifiOnly", value));
            }
        }

        private void BindUpdate()
        {
            if (checkForUpdatesButton != null)
            {
                checkForUpdatesButton.onClick.AddListener(() => _updates?.CheckForUpdates());
            }

            if (downloadUpdateButton != null)
            {
                downloadUpdateButton.onClick.AddListener(() => _updates?.DownloadUpdate());
            }

            if (installUpdateButton != null)
            {
                installUpdateButton.onClick.AddListener(() => _updates?.InstallUpdate());
            }

            if (deferUpdateButton != null)
            {
                deferUpdateButton.onClick.AddListener(() => _updates?.Defer());
            }
        }

        private void OnUpdateStateChanged(EarthUpdateState state, string message)
        {
            if (updateStatusText != null)
            {
                updateStatusText.text = message;
            }

            if (updateProgressSlider != null)
            {
                updateProgressSlider.gameObject.SetActive(state == EarthUpdateState.Downloading);
                updateProgressSlider.value = _updates != null ? _updates.DownloadProgress : 0f;
            }

            SetButtonEnabled(downloadUpdateButton, state == EarthUpdateState.UpdateAvailable);
            SetButtonEnabled(installUpdateButton, state == EarthUpdateState.ReadyToInstall);
            SetButtonEnabled(deferUpdateButton, state == EarthUpdateState.UpdateAvailable ||
                                                state == EarthUpdateState.ReadyToInstall);
            SetButtonEnabled(checkForUpdatesButton,
                             state != EarthUpdateState.Checking &&
                             state != EarthUpdateState.Downloading);
        }

        private static void SetButtonEnabled(Button button, bool enabled)
        {
            if (button != null)
            {
                button.interactable = enabled;
            }
        }

        private void BuildCredits()
        {
            if (creditsText == null)
            {
                return;
            }

            EarthDataCatalog catalog = EarthDataCatalog.Instance;
            var builder = new System.Text.StringBuilder();
            builder.AppendLine("EARTH");
            builder.AppendLine("One Planet. Infinite Possibilities.");
            builder.AppendLine();
            builder.AppendLine("DATA");
            builder.AppendLine();

            if (catalog != null && catalog.Datasets != null && catalog.Datasets.Count > 0)
            {
                foreach (DatasetRecord record in catalog.Datasets)
                {
                    if (record == null)
                    {
                        continue;
                    }

                    builder.AppendLine($"{record.name} ({record.provider} {record.version})");
                    builder.AppendLine($"  {record.licence}");
                    if (!string.IsNullOrEmpty(record.attribution))
                    {
                        builder.AppendLine($"  {record.attribution}");
                    }

                    builder.AppendLine($"  CRS {record.crs}; vertical datum {record.verticalDatum}");
                    builder.AppendLine($"  {record.resolution}; {record.coverage}");
                    builder.AppendLine();
                }
            }
            else
            {
                builder.AppendLine("No dataset is installed on this device yet.");
                builder.AppendLine();
            }

            builder.AppendLine("CODE");
            builder.AppendLine("  EARTH project code. See THIRD_PARTY_NOTICES.md in the");
            builder.AppendLine("  repository for the full list of licences.");
            builder.AppendLine();
            builder.AppendLine("  Lunar position: Meeus, Astronomical Algorithms (2nd ed.),");
            builder.AppendLine("  chapter 47. Solar position: NOAA / Meeus.");
            builder.AppendLine("  Terrain format: quantized-mesh-1.0 (CesiumGS, Apache-2.0).");

            creditsText.text = builder.ToString();
        }
    }
}
