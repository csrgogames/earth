// EARTH - third person camera rig.
//
// Orbits the player character, avoids clipping through terrain with a sphere
// cast, and provides the camera states used by the continuous globe-to-ground
// zoom: orbital globe, high altitude inspection, regional landscape, low
// altitude free camera and third person.

using UnityEngine;
using EARTH.Geospatial;

namespace EARTH.Gameplay
{
    /// <summary>How the camera is currently being driven.</summary>
    public enum EarthCameraMode
    {
        /// <summary>Orbiting the whole planet from far away.</summary>
        Globe,

        /// <summary>Inspecting a region from high altitude.</summary>
        Inspection,

        /// <summary>Following the player on foot.</summary>
        ThirdPerson
    }

    /// <summary>Third person orbit camera with terrain-aware collision.</summary>
    [RequireComponent(typeof(Camera))]
    public sealed class ThirdPersonCameraRig : MonoBehaviour, IEarthRebaseHandler
    {
        [Header("Target")]
        [SerializeField] private Transform target;
        [SerializeField] private Vector3 targetOffset = new Vector3(0f, 1.55f, 0f);

        [Header("Orbit")]
        [SerializeField] private float distance = 5.2f;
        [SerializeField] private float minDistance = 1.6f;
        [SerializeField] private float maxDistance = 14f;
        [SerializeField] private float pitch = 14f;
        [SerializeField] private float minPitch = -35f;
        [SerializeField] private float maxPitch = 78f;

        [Header("Smoothing")]
        [SerializeField] private float positionSmoothTime = 0.09f;
        [SerializeField] private float rotationLerpSpeed = 14f;

        [Header("Collision")]
        [SerializeField] private float collisionRadius = 0.28f;
        [SerializeField] private float collisionBuffer = 0.22f;

        [Header("Input")]
        [SerializeField] private float lookSensitivity = 2.4f;
        [SerializeField] private float pinchSensitivity = 0.02f;

        private Camera _camera;
        private EarthOrigin _origin;
        private Vector3 _velocity;
        private float _targetDistance;
        private EarthCameraMode _mode = EarthCameraMode.ThirdPerson;

        /// <summary>The current camera mode.</summary>
        public EarthCameraMode Mode => _mode;

        /// <summary>Distance from the target.</summary>
        public float Distance
        {
            get => distance;
            set => distance = Mathf.Clamp(value, minDistance, maxDistance);
        }

        private void Awake()
        {
            _camera = GetComponent<Camera>();
            _targetDistance = distance;
        }

        private void Start()
        {
            if (target == null)
            {
                PlayerCharacterController player = FindFirstObjectByType<PlayerCharacterController>();
                if (player != null)
                {
                    target = player.transform;
                }
            }

            _origin = FindFirstObjectByType<EarthOrigin>();
            if (_origin != null)
            {
                EarthOrigin.RegisterHandler(this);
            }

            SnapToTarget();
        }

        private void OnDestroy()
        {
            EarthOrigin.UnregisterHandler(this);
        }

        /// <summary>
        /// Follow an origin rebase.  The target has already moved into the
        /// new frame, so the camera is snapped to it instead of gliding
        /// across the world.
        /// </summary>
        public void OnOriginRebased()
        {
            SnapToTarget();
        }

        /// <summary>Switch the rig between the camera modes.</summary>
        public void SetMode(EarthCameraMode mode)
        {
            _mode = mode;
            if (mode == EarthCameraMode.ThirdPerson)
            {
                SnapToTarget();
            }
        }

        /// <summary>Apply look input (delta in pixels).</summary>
        public void ApplyLook(Vector2 delta)
        {
            if (_mode != EarthCameraMode.ThirdPerson)
            {
                return;
            }

            float yaw = delta.x * lookSensitivity;
            float pitchDelta = delta.y * lookSensitivity;

            if (target != null)
            {
                target.Rotate(0f, yaw, 0f, Space.World);
            }

            pitch = Mathf.Clamp(pitch - pitchDelta, minPitch, maxPitch);
        }

        /// <summary>Apply a pinch gesture to zoom.</summary>
        public void ApplyPinch(float delta)
        {
            _targetDistance = Mathf.Clamp(_targetDistance - delta * pinchSensitivity * 100f,
                                          minDistance, maxDistance);
        }

        private void LateUpdate()
        {
            if (target == null || _mode != EarthCameraMode.ThirdPerson)
            {
                return;
            }

            distance = Mathf.Lerp(distance, _targetDistance, 1f - Mathf.Exp(-12f * Time.deltaTime));

            Quaternion rotation = Quaternion.Euler(pitch, target.eulerAngles.y, 0f);
            Vector3 pivot = target.position + targetOffset;
            Vector3 desired = pivot - rotation * Vector3.forward * distance;

            // Sphere cast from the pivot towards the desired position so the
            // camera never ends up inside a hillside.
            Vector3 direction = desired - pivot;
            float castLength = direction.magnitude;

            if (castLength > 0.001f && Physics.SphereCast(pivot, collisionRadius, direction,
                                                           out RaycastHit hit, castLength,
                                                           ~0, QueryTriggerInteraction.Ignore))
            {
                desired = pivot + direction.normalized *
                          Mathf.Max(0.05f, hit.distance - collisionBuffer);
            }

            transform.position = Vector3.SmoothDamp(transform.position, desired, ref _velocity,
                                                    positionSmoothTime);
            transform.rotation = Quaternion.Slerp(transform.rotation, rotation,
                                                   1f - Mathf.Exp(-rotationLerpSpeed *
                                                                  Time.deltaTime));
        }

        /// <summary>Snap the camera immediately behind the target.</summary>
        public void SnapToTarget()
        {
            if (target == null)
            {
                return;
            }

            Quaternion rotation = Quaternion.Euler(pitch, target.eulerAngles.y, 0f);
            Vector3 pivot = target.position + targetOffset;
            transform.position = pivot - rotation * Vector3.forward * distance;
            transform.rotation = rotation;
            _velocity = Vector3.zero;
        }
    }
}
