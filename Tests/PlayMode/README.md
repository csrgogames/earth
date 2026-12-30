# PlayMode tests

The Unity PlayMode tests live in **`Assets/Tests/PlayMode/`**, because Unity
only compiles assemblies that are inside `Assets/` or `Packages/`.  A test
assembly in this directory would never be compiled and would never run, so
the source is kept where the engine can see it.

| File | What it covers |
|---|---|
| `Assets/Tests/PlayMode/EarthPlayModeTests.cs` | The floating origin, the character controller, the save system, the tile selection and the spawn validator |

The assembly definition is `Assets/Tests/PlayMode/EARTH.PlayModeTests.asmdef`.

The PlayMode suite runs in the `ci` workflow through
`game-ci/unity-test-runner`.  It has never been executed, because the
build environment has no Unity editor; see `BUILD_STATUS.md`.

The Python test suite lives in `Tests/Geospatial/` and runs with pytest.
