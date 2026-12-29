// EARTH - third person player character.
//
// A capsule based controller built on Unity's CharacterController (PhysX).
// The controller runs in the local tangent frame; the authoritative position
// is always the WGS84 geodetic position tracked by EarthOrigin.
//
// Phase 1 gameplay is peaceful nature exploration: no combat, no inventory,
// no human-made world objects.

using System;
using UnityEngine;
using EARTH.Geospatial;

namespace EARTH.Gameplay
{
    /// <summary>Locomotion states used by the animation controller.</summary>
    public enum PlayerMovementState
    {
        Idle,
        Walk,
        Run,
        Jump,
        Land,
        Crouch
    }

    /// <summary>Third person character controller.</summary>
    [RequireComponent(typeof(CharacterController))]
    public sealed class PlayerCharacterController : MonoBehaviour, IEarthRebaseHandler
    {
        [Header("Speeds (metres per second)")]
        [SerializeField] private float walkSpeed = 2.2f;
        [SerializeField] private float runSpeed = 5.6f;
        [SerializeField] private float crouchSpeed = 1.2f;
        [SerializeField] private float swimSpeed = 1.8f;

        [Header("Jump and gravity")]
        [SerializeField] private float jumpHeight = 1.05f;
        [SerializeField] private float gravity = -19.62f;
        [SerializeField] private float jumpHorizontalBoost = 1.08f;
        [SerializeField] private float groundedStickForce = 2.0f;

        [Header("Body")]
        [SerializeField] private float standingHeight = 1.8f;
        [SerializeField] private float crouchingHeight = 1.1f;
        [SerializeField] private float radius = 0.32f;

        [Header("Terrain")]
        [SerializeField] private float maxSlopeAngle = 52f;
        [SerializeField] private float stepOffset = 0.45f;
        [SerializeField] private float skinWidth = 0.04f;

        [Header("Swim")]
        [SerializeField] private float waterSurfaceOffset = 1.2f;

        private CharacterController _controller;
        private EarthOrigin _origin;
        private float _verticalVelocity;
        private float _currentSpeed;
        private bool _isCrouching;
        private bool _wasGrounded;
        private bool _controlsEnabled = true;
        private bool _teleported;
        private PlayerMovementState _state = PlayerMovementState.Idle;

        /// <summary>Current movement state, used by the animator and the HUD.</summary>
        public PlayerMovementState State => _state;

        /// <summary>True while the character is standing on terrain.</summary>
        public bool IsGrounded => _controller.isGrounded;

        /// <summary>True while the character is in water.</summary>
        public bool IsSwimming { get; private set; }

        /// <summary>The authoritative geodetic position of the character.</summary>
        public GeodeticPosition GeodeticPosition { get; private set; }

        /// <summary>Set false while the terrain collision under the player is not ready.</summary>
        public bool ControlsEnabled
        {
            get => _controlsEnabled;
            set => _controlsEnabled = value;
        }

        private void Awake()
        {
            _controller = GetComponent<CharacterController>();
            _controller.height = standingHeight;
            _controller.radius = radius;
            _controller.center = new Vector3(0f, standingHeight * 0.5f, 0f);
            _controller.slopeLimit = maxSlopeAngle;
            _controller.stepOffset = stepOffset;
            _controller.skinWidth = skinWidth;
            _controller.minMoveDistance = 0f;
        }

        private void Start()
        {
            _origin = FindFirstObjectByType<EarthOrigin>();
            if (_origin != null)
            {
                GeodeticPosition = _origin.ToGeodetic(transform.position);
                EarthOrigin.RegisterHandler(this);
            }
        }

        private void OnDestroy()
        {
            EarthOrigin.UnregisterHandler(this);
        }

        /// <summary>
        /// Follow an origin rebase.  The geographic position is
        /// authoritative and does not change, so the world position is
        /// recomputed in the new frame instead of being translated.
        /// </summary>
        public void OnOriginRebased()
        {
            if (_origin == null)
            {
                return;
            }

            transform.position = _origin.ToWorld(GeodeticPosition);

            // A CharacterController caches its capsule position during
            // the physics step, so simply moving the transform (even
            // with an enabled toggle) leaves the controller holding the
            // pre-rebase position: the next Move in Update would snap
            // the transform straight back.  Flag the teleport so the
            // next Update skips its Move while physics resyncs the
            // capsule to the new transform.
            _controller.enabled = false;
            _controller.enabled = true;
            _teleported = true;

            _verticalVelocity = 0f;
        }

        /// <summary>Place the character at a geodetic position.</summary>
        public void PlaceAt(GeodeticPosition position, EarthOrigin origin)
        {
            _origin = origin;
            GeodeticPosition = position;
            transform.position = origin.ToWorld(position);
            _controller.enabled = false;
            _controller.enabled = true;
            _teleported = true;

            // Register here as well as in Start(): a caller that places
            // the character before Start has run (as the PlayMode tests
            // do) still needs the rebase notifications.  Registration is
            // idempotent, so the double call is harmless.
            EarthOrigin.RegisterHandler(this);
        }

        /// <summary>Set the movement input from the touch controls.</summary>
        public void SetMoveInput(Vector2 input)
        {
            _moveInput = Vector2.ClampMagnitude(input, 1f);
        }

        /// <summary>Set the look input from the touch controls.</summary>
        public void SetLookInput(Vector2 input)
        {
            _lookInput = input;
        }

        public void SetRunning(bool running) => _runHeld = running;

        public void SetCrouching(bool crouching) => _crouchHeld = crouching;

        public void Jump()
        {
            if (_controlsEnabled && _controller.isGrounded && !IsSwimming)
            {
                _verticalVelocity = Mathf.Sqrt(jumpHeight * -2f * gravity);
                _state = PlayerMovementState.Jump;
            }
        }

        private Vector2 _moveInput;
        private Vector2 _lookInput;
        private bool _runHeld;
        private bool _crouchHeld;

        private void Update()
        {
            if (_origin == null)
            {
                return;
            }

            bool grounded = _controller.isGrounded;

            // Rotation follows the camera yaw so that movement is relative to
            // where the player is looking.
            if (_lookInput.sqrMagnitude > 0.0001f)
            {
                transform.Rotate(0f, _lookInput.x, 0f, Space.World);
            }

            Vector3 forward = transform.forward;
            Vector3 right = transform.right;
            Vector3 desired = (forward * _moveInput.y + right * _moveInput.x);

            if (desired.sqrMagnitude > 1f)
            {
                desired.Normalize();
            }

            bool crouching = _crouchHeld && grounded;
            if (crouching != _isCrouching)
            {
                _isCrouching = crouching;
                _controller.height = crouching ? crouchingHeight : standingHeight;
                _controller.center = new Vector3(0f, _controller.height * 0.5f, 0f);
            }

            float targetSpeed = IsSwimming
                ? swimSpeed
                : (_isCrouching ? crouchSpeed : (_runHeld ? runSpeed : walkSpeed));

            if (!_controlsEnabled)
            {
                targetSpeed = 0f;
            }

            _currentSpeed = Mathf.MoveTowards(_currentSpeed, targetSpeed, 12f * Time.deltaTime);

            // Gravity is applied in the local tangent frame; the frame's "up"
            // is the ellipsoid normal, so the acceleration is always -9.81 m/s^2
            // measured from the local horizon.
            if (grounded && _verticalVelocity <= 0f)
            {
                _verticalVelocity = -groundedStickForce;
                if (_state != PlayerMovementState.Land)
                {
                    _state = _currentSpeed > walkSpeed + 0.2f
                        ? PlayerMovementState.Run
                        : (_currentSpeed > 0.15f ? PlayerMovementState.Walk : PlayerMovementState.Idle);
                }
            }
            else
            {
                _verticalVelocity += gravity * Time.deltaTime;
                _state = PlayerMovementState.Jump;
            }

            Vector3 motion = desired * _currentSpeed;
            motion.y = _verticalVelocity;

            // A small forward boost on jump preserves the feel of a running
            // jump without changing the ballistic arc.
            if (_state == PlayerMovementState.Jump && _verticalVelocity > 0f)
            {
                motion.x *= jumpHorizontalBoost;
                motion.z *= jumpHorizontalBoost;
            }

            if (_teleported)
            {
                // The capsule has not resynced to the teleported
                // transform yet; moving now would undo the teleport.
                _teleported = false;
            }
            else
            {
                _controller.Move(motion * Time.deltaTime);
            }

            if (!_wasGrounded && grounded)
            {
                _state = PlayerMovementState.Land;
            }

            _wasGrounded = grounded;

            // Keep the authoritative geodetic position up to date and ask
            // the origin to rebase when we have travelled far enough.
            GeodeticPosition = _origin.ToGeodetic(transform.position);
            _origin.RequestRebase(GeodeticPosition);
        }

        /// <summary>Called by the water system when the character enters water.</summary>
        public void SetInWater(bool inWater)
        {
            IsSwimming = inWater;
            if (inWater)
            {
                _verticalVelocity = 0f;
            }
        }
    }
}
