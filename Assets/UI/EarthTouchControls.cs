// EARTH - Android touch controls.
//
// A left virtual joystick for movement, a right-hand drag area for camera
// look, and contextual buttons for jump, run, crouch, map and pause.
//
// The controls are built entirely from code so that the project does not
// depend on hand-authored prefabs that cannot be reviewed in source
// control, and so that the layout can adapt to the settings (left-handed
// mode, joystick size, button opacity).

using System;
using UnityEngine;
using UnityEngine.EventSystems;
using UnityEngine.UI;
using EARTH.Gameplay;
using EARTH.Geospatial;

namespace EARTH.UI
{
    /// <summary>The virtual joystick and the look drag area.</summary>
    public sealed class EarthTouchControls : MonoBehaviour, IDragHandler, IPointerDownHandler,
        IPointerUpHandler
    {
        [Header("References")]
        [SerializeField] private PlayerCharacterController player;
        [SerializeField] private ThirdPersonCameraRig cameraRig;

        [Header("Movement")]
        [SerializeField] private RectTransform joystickArea;
        [SerializeField] private RectTransform joystickHandle;

        [Header("Look")]
        [SerializeField] private RectTransform lookArea;

        [Header("Buttons")]
        [SerializeField] private Button jumpButton;
        [SerializeField] private Button runButton;
        [SerializeField] private Button crouchButton;
        [SerializeField] private Button mapButton;
        [SerializeField] private Button pauseButton;

        private Vector2 _moveInput;
        private bool _dragging;
        private int _pointerId = -1;

        /// <summary>True when the look area is being dragged.</summary>
        public bool IsLooking => _dragging;

        /// <summary>The current movement input, for diagnostics.</summary>
        public Vector2 MoveInput => _moveInput;

        private void Awake()
        {
            if (player == null)
            {
                player = FindFirstObjectByType<PlayerCharacterController>();
            }

            if (cameraRig == null)
            {
                cameraRig = FindFirstObjectByType<ThirdPersonCameraRig>();
            }

            ApplySettings();
        }

        private void Start()
        {
            HookButton(jumpButton, () => player?.Jump());
            HookButton(runButton, () => player?.SetRunning(true));
            HookButton(crouchButton, () => player?.SetCrouching(true));
        }

        /// <summary>Re-apply the persisted layout and opacity settings.</summary>
        public void ApplySettings()
        {
            float size = EarthSettings.JoystickSize;
            if (joystickArea != null)
            {
                joystickArea.sizeDelta = new Vector2(size, size);
            }

            if (joystickHandle != null)
            {
                joystickHandle.sizeDelta = new Vector2(size * 0.35f, size * 0.35f);
            }

            float opacity = EarthSettings.ButtonOpacity;

            // The run and crouch buttons are toggles, so they show their
            // pressed state rather than latching.
            SetOpacity(runButton, opacity);
            SetOpacity(crouchButton, opacity);
            SetOpacity(jumpButton, opacity);
            SetOpacity(mapButton, opacity);
            SetOpacity(pauseButton, opacity);

            if (EarthSettings.LeftHanded)
            {
                // Mirror the layout for a left-handed player.
                if (joystickArea != null)
                {
                    joystickArea.anchorMin = new Vector2(1f, 0f);
                    joystickArea.anchorMax = new Vector2(1f, 0f);
                    joystickArea.anchoredPosition = new Vector2(-48f, 48f);
                }

                if (lookArea != null)
                {
                    lookArea.anchorMin = new Vector2(0f, 0f);
                    lookArea.anchorMax = new Vector2(0f, 0f);
                    lookArea.anchoredPosition = new Vector2(48f, 48f);
                }
            }
        }

        private static void SetOpacity(Button button, float opacity)
        {
            if (button == null)
            {
                return;
            }

            var image = button.GetComponent<Image>();
            if (image != null)
            {
                Color color = image.color;
                color.a = opacity;
                image.color = color;
            }
        }

        private static void HookButton(Button button, UnityEngine.Events.UnityAction action)
        {
            if (button == null)
            {
                return;
            }

            button.onClick.AddListener(action);
        }

        /// <summary>The look area forwards drag deltas to the camera rig.</summary>
        public void OnDrag(PointerEventData eventData)
        {
            if (cameraRig == null)
            {
                return;
            }

            Vector2 delta = eventData.delta;
            if (EarthSettings.InvertLookX)
            {
                delta.x = -delta.x;
            }

            if (EarthSettings.InvertLookY)
            {
                delta.y = -delta.y;
            }

            cameraRig.ApplyLook(delta * EarthSettings.LookSensitivity);
        }

        /// <summary>Begin a look drag.</summary>
        public void OnPointerDown(PointerEventData eventData)
        {
            _dragging = true;
            _pointerId = eventData.pointerId;
        }

        /// <summary>End a look drag.</summary>
        public void OnPointerUp(PointerEventData eventData)
        {
            if (eventData.pointerId == _pointerId)
            {
                _dragging = false;
                _pointerId = -1;
            }
        }

        /// <summary>
        /// Update the joystick from a touch position.
        /// Called by the joystick area's own drag handler.
        /// </summary>
        public void SetJoystickPosition(Vector2 screenPosition)
        {
            if (joystickArea == null || joystickHandle == null)
            {
                return;
            }

            Vector2 centre = RectTransformUtility.WorldToScreenPoint(null, joystickArea.position);
            Vector2 offset = screenPosition - centre;
            float radius = joystickArea.sizeDelta.x * 0.5f;

            if (offset.magnitude > radius)
            {
                offset = offset.normalized * radius;
            }

            _moveInput = offset / Mathf.Max(radius, 1f);

            joystickHandle.anchoredPosition = offset;
            player?.SetMoveInput(_moveInput);
        }

        /// <summary>Release the joystick.</summary>
        public void ReleaseJoystick()
        {
            _moveInput = Vector2.zero;

            if (joystickHandle != null)
            {
                joystickHandle.anchoredPosition = Vector2.zero;
            }

            player?.SetMoveInput(Vector2.zero);
        }
    }
}
