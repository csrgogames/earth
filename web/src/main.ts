// EARTH (web) - application entry point.
//
// Boot: WebGL2 check -> Babylon engine -> globe scene (streamed imagery) ->
// interactive globe. From the globe the player picks a point and descends
// (animated flight to the surface, then a ground scene: ENU patch, walker,
// sun/sky/water/vegetation). Both scenes share one engine; ground mode uses
// a free camera driven by GroundControls. Every failure path lands in a
// readable panel/toast — never a blank page.

import "./style.css";
import {
  AbstractMesh,
  ArcRotateCamera,
  Color4,
  Color3,
  DirectionalLight,
  Engine,
  FreeCamera,
  HemisphericLight,
  ImageProcessingConfiguration,
  Node,
  PointerEventTypes,
  Scene,
  CascadedShadowGenerator,
  ShadowGenerator,
  Vector3,
} from "@babylonjs/core";
import { Capacitor } from "@capacitor/core";
import { downloadAndInstallApk, fetchLatestUpdate, type UpdateInfo } from "./updates";
import { TileClient, dataUrl } from "./data/tileClient";
import { Diagnostics } from "./diagnostics";
import {
  LocalTangentFrame,
  clamp,
  julianDayFromDate,
  solarPosition,
  type GeodeticPosition,
} from "./geo/geodesy";
import {
  LANDCOVER_NAMES,
  TerrainSampler,
  seabedShelfHeight,
  isShowcaseSite,
} from "./geo/terrainSampler";
import {
  babylonToLatLon,
  buildGlobeCanvas,
  createGlobeMesh,
  createMarker,
  ecefToBabylon,
  formatLatLon,
  GLOBE_RADIUS,
  createGlobeSky,
} from "./scene/globe";
import { colorizeGlobeCanvas } from "./scene/globeColors";
import { geodeticToEcef } from "./geo/geodesy";
import { GroundPatch, buildGroundPatch, animateWater, animateMist } from "./scene/ground";
import { VegetationField } from "./scene/vegetation";
import { SkyRig } from "./scene/sky";
import { ProceduralTextures, createProceduralTextures } from "./scene/proceduralTextures";
import {
  EnvironmentLighting,
  TimeControl,
  environmentAt,
  globeSunDirection,
} from "./scene/environment";
import { Player } from "./player/player";
import {
  GroundControls,
  GroundSettings,
  cameraOffset,
  loadSettings,
} from "./player/controls";

const BUILD_SHA: string = __BUILD_SHA__;
const APP_VERSION: string = __APP_VERSION__;

const INIT_ALPHA = 0;
const INIT_BETA = 1.22;
const INIT_RADIUS = 235;

/** Portrait fit: grow the home distance so the whole disc fits the
 * narrower (horizontal) field of view on tall viewports. Landscape
 * framing is unchanged. */
function globeFitRadius(aspect: number, fovRad: number): number {
  if (aspect >= 1) {
    return INIT_RADIUS;
  }
  const hHalf = Math.atan(Math.tan(fovRad / 2) * aspect);
  return Math.max(INIT_RADIUS, GLOBE_RADIUS / Math.sin(hHalf * 0.92));
}

type AppMode = "globe" | "to-ground" | "ground" | "to-globe";
type QualityName = "low" | "medium" | "high";

interface QualityPreset {
  pixelRatio: number;
  segments: number;
  extentHalf: number;
  vegRadius: number;
  trees: number;
  rocks: number;
  bushes: number;
  grassRadius: number;
  grassCap: number;
  fernCap: number;
  flowerCap: number;
  reedCap: number;
  shadows: boolean;
  shadowSize: number;
}

const QUALITY: Record<QualityName, QualityPreset> = {
  low: {
    pixelRatio: 1, segments: 128, extentHalf: 1800, vegRadius: 260,
    trees: 340, rocks: 140, bushes: 180, grassRadius: 55, grassCap: 800,
    fernCap: 220, flowerCap: 160, reedCap: 120,
    shadows: false, shadowSize: 512,
  },
  medium: {
    pixelRatio: 1.5, segments: 192, extentHalf: 2200, vegRadius: 420,
    trees: 700, rocks: 240, bushes: 330, grassRadius: 78, grassCap: 1700,
    fernCap: 420, flowerCap: 300, reedCap: 220,
    shadows: true, shadowSize: 1024,
  },
  high: {
    pixelRatio: 2, segments: 288, extentHalf: 2600, vegRadius: 600,
    trees: 1200, rocks: 380, bushes: 540, grassRadius: 98, grassCap: 2800,
    fernCap: 650, flowerCap: 450, reedCap: 320,
    shadows: true, shadowSize: 2048,
  },
};

interface EarthDebugHandle {
  version: string;
  buildSha: string;
  ready: boolean;
  engine: Engine;
  scene: Scene;
  camera: ArcRotateCamera;
  tileClient: TileClient;
  diagnostics: Diagnostics;
  getSelected: () => GeodeticPosition | null;
  getCenterLatLon: () => GeodeticPosition;
  getMode: () => AppMode;
  descendTo: (lat: number, lon: number) => Promise<void>;
  returnToGlobe: () => Promise<void>;
  getPlayerPosition: () => Vector3 | null;
  getCameraPosition: () => Vector3 | null;
  getGroundHeightAt: (x: number, z: number) => number;
  getGroundScene: () => Scene | null;
  getControls: () => GroundControls | null;
  getPlayer: () => Player | null;
  getTimeControl: () => TimeControl;
  getAnchor: () => { latitude: number; longitude: number } | null;
}

type DomWindow = Window & { __earth?: EarthDebugHandle };

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (node === null) {
    throw new Error(`Missing required DOM element #${id}`);
  }
  return node as T;
}

function easeInOutCubic(k: number): number {
  return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
}

function angleLerp(a: number, b: number, t: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

class EarthApp {
  private readonly diagnostics = new Diagnostics();
  private readonly canvas: HTMLCanvasElement;
  private tileClient!: TileClient;
  private engine!: Engine;
  private scene!: Scene;
  private camera!: ArcRotateCamera;
  private selected: GeodeticPosition | null = null;
  private ready = false;
  private renderLoopRunning = false;
  private lastCenterText = "";
  private downX = 0;
  private downY = 0;
  private mode: AppMode = "globe";

  // Globe sun (real terminator).
  private globeHemi: HemisphericLight | null = null;
  private globeSunLight: DirectionalLight | null = null;

  // Ground world.
  private sampler!: TerrainSampler;
  private landcoverPromise: Promise<boolean> = Promise.resolve(false);
  private timeControl = new TimeControl();
  private settings: GroundSettings;
  private quality: QualityPreset;
  private groundScene: Scene | null = null;
  private groundCamera: FreeCamera | null = null;
  private envLighting: EnvironmentLighting | null = null;
  private sky: SkyRig | null = null;
  private textures: ProceduralTextures | null = null;
  private patch: GroundPatch | null = null;
  private globeClouds: ReturnType<typeof createGlobeSky>["clouds"] | null = null;
  private vegetation: VegetationField | null = null;
  private player: Player | null = null;
  private controls: GroundControls | null = null;
  private shadowGen: ShadowGenerator | null = null;
  private frame: LocalTangentFrame | null = null;
  private anchorLat = 0;
  private anchorLon = 0;
  private recentering = false;
  private elapsed = 0;
  private smoothTarget = Vector3.Zero();
  private smoothCamPos = new Vector3(0, 4, 8);
  private cameraSnapped = true;
  private lastGroundHudText = "";
  private toastTimer = 0;

  constructor() {
    this.canvas = el<HTMLCanvasElement>("renderCanvas");
    const coarse = window.matchMedia("(pointer: coarse)").matches;
    this.settings = loadSettings(coarse);
    this.quality = QUALITY[this.settings.quality];
  }

  async boot(): Promise<void> {
    this.installGlobalErrorHandlers();
    this.wireUi();
    this.updateBuildChip();

    this.setLoading(0.04, "Checking WebGL2 support…");
    if (document.createElement("canvas").getContext("webgl2") === null) {
      throw new Error(
        "EARTH needs WebGL2, which this browser or device does not provide. " +
          "Try a current version of Chrome, Edge, Firefox or Safari.",
      );
    }
    this.diagnostics.probeRenderer(this.canvas);
    this.diagnostics.qualityPreset = this.settings.quality;

    this.setLoading(0.1, "Creating the Babylon.js engine…");
    this.engine = new Engine(this.canvas, true, { adaptToDeviceRatio: true }, true);
    this.engine.setHardwareScalingLevel(1 / this.quality.pixelRatio);
    this.scene = new Scene(this.engine);
    this.scene.clearColor = new Color4(0.008, 0.016, 0.04, 1);
    // ACES tonemapping + exposure: the shaded-relief imagery is muted by
    // design; this keeps the terminator modelling without washing to grey.
    const globeIpc = this.scene.imageProcessingConfiguration;
    globeIpc.toneMappingEnabled = true;
    globeIpc.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
    globeIpc.exposure = 1.25;
    // NOTE: Babylon contrast is a multiplier around 0.5 (1.0 = neutral);
    // 0.04 would crush the whole frame to flat mid-grey (bisected live).
    globeIpc.contrast = 1.06;

    this.camera = new ArcRotateCamera(
      "globe-camera",
      INIT_ALPHA,
      INIT_BETA,
      globeFitRadius((this.engine.getRenderWidth() / Math.max(1, this.engine.getRenderHeight())), 0.8),
      Vector3.Zero(),
      this.scene,
    );
    this.camera.attachControl(this.canvas, true);
    this.camera.minZ = 0.5;
    this.camera.maxZ = 6000;
    this.camera.lowerRadiusLimit = GLOBE_RADIUS * 1.08;
    this.camera.upperRadiusLimit = GLOBE_RADIUS * 5.2;
    this.camera.lowerBetaLimit = 0.12;
    this.camera.upperBetaLimit = Math.PI - 0.12;
    this.camera.panningSensibility = 0;
    this.camera.wheelPrecision = 60;
    this.camera.pinchPrecision = 80;
    this.frameGlobeOnNoon();

    this.globeHemi = new HemisphericLight("hemi", new Vector3(0, 1, 0), this.scene);
    this.globeHemi.intensity = 0.85;
    this.globeSunLight = new DirectionalLight("key", new Vector3(-0.72, -0.4, -0.55), this.scene);
    this.globeSunLight.intensity = 1.15;

    this.tileClient = new TileClient(import.meta.env.BASE_URL);
    this.sampler = new TerrainSampler(this.tileClient);
    // Land cover loads in the background; descend awaits it before building.
    this.landcoverPromise = this.sampler.loadLandcover(
      dataUrl(this.tileClient.baseUrl, "landcover/landcover.png"),
    );

    this.startRenderLoop();
    this.installLifecycleHandlers();
    this.installPicking(createMarker(this.scene));

    this.setLoading(0.16, "Streaming globe imagery tiles…");
    const canvas = await buildGlobeCanvas(this.tileClient, 2, (done, total) => {
      const frac = 0.16 + (0.78 * done) / total;
      this.setLoading(frac, `Streaming globe imagery tiles (${done}/${total})…`);
    });

    // The imagery pack is grayscale shaded relief (saturating it changes
    // nothing); tint it from the land-cover grid, keeping pack luminance
    // as relief shading. Land cover streams in parallel with the tiles;
    // if it failed, the globe simply stays shaded-relief grey.
    const landcoverOk = await this.landcoverPromise;
    if (landcoverOk && this.sampler.landcoverReady) {
      this.setLoading(0.95, "Colourising the globe…");
      colorizeGlobeCanvas(canvas, (lat, lon) => this.sampler.classAt(lat, lon));
    }

    this.setLoading(0.97, "Building the globe…");
    const globe = createGlobeMesh(this.scene, canvas);
    this.globeClouds = createGlobeSky(this.scene).clouds;
    this.installPickingTarget(globe);
    this.canvas.addEventListener("dblclick", () => {
      if (this.mode === "globe" && this.selected) {
        void this.descendTo(this.selected.latitude, this.selected.longitude).catch((e) => {
          this.diagnostics.recordError(e instanceof Error ? e.message : String(e));
          this.toast("Could not descend there — try another point.");
        });
      }
    });

    this.exposeDebugHandle();
    this.ready = true;
    this.setLoading(1, "Ready");
    const loading = el("loadingScreen");
    loading.classList.add("hidden");
    window.setTimeout(() => {
      loading.style.display = "none";
    }, 500);
    this.updateDiagnosticsPanel();
    this.maybeRegisterServiceWorker();
    this.maybeCheckForUpdate();
  }

  // -- boot plumbing ---------------------------------------------------------

  private maybeRegisterServiceWorker(): void {
    try {
      if (!("serviceWorker" in navigator) || !import.meta.env.PROD) {
        return;
      }
      if (Capacitor.isNativePlatform()) {
        return; // the APK serves the bundle itself; no SW needed
      }
      const swUrl = `${import.meta.env.BASE_URL}sw.js`;
      void navigator.serviceWorker
        .register(swUrl)
        .catch(() => undefined); // offline is a bonus, never a boot blocker
    } catch {
      // ignore: PWA is progressive enhancement only
    }
  }

  // -- self-update check -----------------------------------------------------
  // Native launches ask GitHub for the newest web-* APK release; when
  // its build SHA differs from this build's, show an Update banner.
  // Tapping Update downloads via the native ApkUpdater plugin and
  // opens the system installer. Web builds skip the check (?earthCheckUpdate=1
  // forces it for QA screenshots, with a download-URL fallback).

  private maybeCheckForUpdate(): void {
    const force = new URLSearchParams(window.location.search).has("earthCheckUpdate");
    if (!Capacitor.isNativePlatform() && !force) {
      return;
    }
    void fetchLatestUpdate(BUILD_SHA).then((info) => {
      if (info) {
        this.showUpdateBanner(info);
      }
    });
  }

  /**
   * First paint: face the sub-solar longitude so the globe opens in daylight
   * instead of whichever hemisphere happens to be night-side at launch.
   * ArcRotateCamera places the camera at
   * (cos a * sin b, cos b, sin a * sin b) * r, hence a = atan2(z, x).
   */
  private frameGlobeOnNoon(): void {
    const now = new Date();
    const utcHours =
      now.getUTCHours() + now.getUTCMinutes() / 60 + now.getUTCSeconds() / 3600;
    // Approximate sub-solar longitude (equation of time ignored, <= ~4 deg).
    let lon = 180 - 15 * utcHours;
    lon = ((lon + 540) % 360) - 180;
    const sun = solarPosition(julianDayFromDate(now), 0, lon);
    const lat = clamp(sun.declinationDegrees, -35, 35);
    const phi = (lat * Math.PI) / 180;
    const lambda = (lon * Math.PI) / 180;
    const dir = ecefToBabylon(
      Math.cos(phi) * Math.cos(lambda),
      Math.cos(phi) * Math.sin(lambda),
      Math.sin(phi),
    ).normalize();
    this.camera.alpha = Math.atan2(dir.z, dir.x);
    this.camera.beta = clamp(Math.acos(clamp(dir.y, -1, 1)), 0.45, Math.PI - 0.45);
  }

  private showUpdateBanner(info: UpdateInfo): void {
    if (document.getElementById("update-banner")) {
      return;
    }
    const banner = document.createElement("div");
    banner.id = "update-banner";
    // On narrow phones the title row + buttons stack into two rows, so a
    // centred pill at +58px lands on top of the EARTH title / build pill.
    // There, drop below the header and stretch edge-to-edge instead.
    const narrow = window.matchMedia("(max-width: 640px)").matches;
    banner.style.cssText = [
      "position:fixed",
      narrow
        ? "top:calc(env(safe-area-inset-top, 0px) + 118px);left:8px;right:8px"
        : "top:calc(env(safe-area-inset-top, 0px) + 58px);left:50%;transform:translateX(-50%);max-width:min(92vw, 440px)",
      "z-index:60",
      "display:flex",
      "align-items:center",
      "gap:10px",
      "padding:8px 8px 8px 16px",
      "border-radius:999px",
      "background:rgba(13,20,36,0.88)",
      "border:1px solid rgba(255,255,255,0.16)",
      "backdrop-filter:blur(8px)",
      "-webkit-backdrop-filter:blur(8px)",
      "color:#e8eef7",
      "font:13px system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
      "box-shadow:0 6px 24px rgba(0,0,0,0.35)",
    ].join(";");

    const label = document.createElement("span");
    // flex + min-width:0 makes the ellipsis engage inside the pill instead
    // of the label forcing the pill wider than the viewport.
    label.style.cssText =
      "flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis";
    const labelMain = document.createElement("span");
    labelMain.textContent = narrow ? "Update available " : "New version available ";
    const labelTag = document.createElement("span");
    labelTag.textContent = `(${info.tag})`;
    labelTag.style.cssText = "opacity:0.65";
    label.append(labelMain, labelTag);

    const btn = document.createElement("button");
    btn.textContent = "Update";
    btn.style.cssText = [
      "flex:none",
      "border:none",
      "cursor:pointer",
      "padding:7px 16px",
      "border-radius:999px",
      "background:#2f9e44",
      "color:#fff",
      "font:600 13px system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
    ].join(";");
    btn.addEventListener("click", () => {
      btn.disabled = true;
      btn.textContent = "Downloading…";
      void downloadAndInstallApk(info, (pct) => {
        btn.textContent = `Downloading… ${pct}%`;
      })
        .then(() => {
          btn.textContent = "Installing…";
        })
        .catch((e: unknown) => {
          btn.disabled = false;
          btn.textContent = "Update";
          const msg = e instanceof Error ? e.message : String(e);
          if (msg.includes("permission-required")) {
            this.toast("Allow \u201cInstall unknown apps\u201d for EARTH in Settings, then tap Update again.");
          } else {
            this.toast("Update download failed — opening the release page instead.");
            window.open(info.htmlUrl || info.apkUrl, "_blank", "noopener");
          }
        });
    });

    const dismiss = document.createElement("button");
    dismiss.textContent = "×";
    dismiss.setAttribute("aria-label", "Dismiss update notice");
    dismiss.style.cssText = [
      "flex:none",
      "border:none",
      "background:transparent",
      "color:#9fb0c3",
      "cursor:pointer",
      "padding:4px 8px",
      "font-size:16px",
      "line-height:1",
    ].join(";");
    dismiss.addEventListener("click", () => banner.remove());

    banner.append(label, btn, dismiss);
    document.body.appendChild(banner);
  }

  private exposeDebugHandle(): void {
    (window as DomWindow).__earth = {
      version: APP_VERSION,
      buildSha: BUILD_SHA,
      ready: false,
      engine: this.engine,
      scene: this.scene,
      camera: this.camera,
      tileClient: this.tileClient,
      diagnostics: this.diagnostics,
      getSelected: () => this.selected,
      getCenterLatLon: () => this.centerLatLon(),
      getMode: () => this.mode,
      descendTo: (lat, lon) => this.descendTo(lat, lon),
      returnToGlobe: () => this.returnToGlobe(),
      getPlayerPosition: () => (this.player ? this.player.position.clone() : null),
      getCameraPosition: () => (this.groundCamera ? this.groundCamera.position.clone() : null),
      getGroundHeightAt: (x, z) => this.groundHeightAtENU(x, z),
      getGroundScene: () => this.groundScene,
      getControls: () => this.controls,
      getPlayer: () => this.player,
      getTimeControl: () => this.timeControl,
      getAnchor: () =>
        this.mode === "ground" || this.mode === "to-ground"
          ? { latitude: this.anchorLat, longitude: this.anchorLon }
          : null,
    };
  }

  private setReadyOnHandle(): void {
    const handle = (window as DomWindow).__earth;
    if (handle) {
      handle.ready = this.ready;
    }
  }

  private startRenderLoop(): void {
    if (this.renderLoopRunning) {
      return;
    }
    this.renderLoopRunning = true;
    this.engine.runRenderLoop(() => {
      try {
        const dt = Math.min(0.1, this.engine.getDeltaTime() / 1000);
        this.elapsed += dt;
        if (this.globeClouds) {
          this.globeClouds.rotation.y += dt * 0.004;
        }
        this.timeControl.tick();
        if (this.mode === "ground" && this.groundScene) {
          this.updateGround(dt);
          this.groundScene.render();
        } else {
          this.updateGlobeSun();
          this.scene.render();
          if (this.mode === "globe") {
            this.updateCenterChip();
          }
        }
      } catch (err) {
        // A single bad frame must never freeze the simulation view.
        console.error("tick error", err);
      }
    });
  }

  private stopRenderLoop(): void {
    if (!this.renderLoopRunning) {
      return;
    }
    this.renderLoopRunning = false;
    this.engine.stopRenderLoop();
  }

  // -- picking ---------------------------------------------------------------

  private marker: ReturnType<typeof createMarker> | null = null;
  private globeMesh: AbstractMesh | null = null;

  private installPicking(marker: ReturnType<typeof createMarker>): void {
    this.marker = marker;
  }

  private installPickingTarget(globe: AbstractMesh): void {
    this.globeMesh = globe;
    this.scene.onPointerObservable.add((info) => {
      if (this.mode !== "globe") {
        return;
      }
      if (info.type === PointerEventTypes.POINTERDOWN) {
        const evt = info.event as PointerEvent;
        this.downX = evt.offsetX;
        this.downY = evt.offsetY;
      } else if (info.type === PointerEventTypes.POINTERUP) {
        const dx = this.scene.pointerX - this.downX;
        const dy = this.scene.pointerY - this.downY;
        if (Math.hypot(dx, dy) < 7) {
          this.pickGlobe(this.scene.pointerX, this.scene.pointerY);
        }
      }
    });
  }

  private pickGlobe(x: number, y: number): void {
    if (this.globeMesh === null || this.marker === null) {
      return;
    }
    const globe = this.globeMesh;
    const pick = this.scene.pick(x, y, (mesh) => mesh === globe);
    if (pick === null || !pick.hit || pick.pickedPoint === null) {
      return;
    }
    const point = pick.pickedPoint;
    this.selected = babylonToLatLon(point);
    this.marker.position = point.multiplyByFloats(1.006, 1.006, 1.006);
    this.marker.setEnabled(true);
    const chip = el("selectedChip");
    chip.textContent = `Selected: ${formatLatLon(this.selected.latitude, this.selected.longitude)}`;
    chip.classList.add("visible");
    el<HTMLButtonElement>("btnDescend").disabled = false;
  }

  private centerLatLon(): GeodeticPosition {
    const dir = this.camera.position.clone();
    dir.normalize();
    return babylonToLatLon(dir.scale(GLOBE_RADIUS));
  }

  private updateCenterChip(): void {
    if (!this.ready) {
      return;
    }
    const center = this.centerLatLon();
    const text = formatLatLon(center.latitude, center.longitude);
    if (text !== this.lastCenterText) {
      this.lastCenterText = text;
      el("coordsChip").textContent = `Centre: ${text}`;
    }
  }

  private updateGlobeSun(): void {
    if (!this.globeSunLight || !this.globeHemi) {
      return;
    }
    const now = this.timeControl.now();
    const center = this.centerLatLon();
    const state = environmentAt(now, center.latitude, center.longitude);
    const dir = globeSunDirection(now);
    this.globeSunLight.direction = dir.scale(-1);
    this.globeSunLight.diffuse = state.palette.sunColor;
    this.globeSunLight.intensity = clamp(state.palette.sunIntensity, 0.1, 1.5) * 0.95;
    this.globeHemi.intensity = clamp(state.palette.hemiIntensity, 0.5, 1.1);
    this.globeHemi.diffuse = state.palette.hemiSky;
    this.globeHemi.groundColor = state.palette.hemiGround;
  }

  // -- ground world ----------------------------------------------------------

  private ensureGroundScene(): void {
    if (this.groundScene) {
      return;
    }
    const scene = new Scene(this.engine);
    scene.clearColor = new Color4(0.35, 0.55, 0.8, 1);
    const ipc = scene.imageProcessingConfiguration;
    ipc.toneMappingEnabled = true;
    ipc.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
    ipc.exposure = 1.02;
    ipc.contrast = 1.04; // multiplier around 0.5; 1.0 = neutral
    this.groundScene = scene;
    this.groundCamera = new FreeCamera("ground-camera", new Vector3(0, 4, 9), scene);
    this.groundCamera.maxZ = 9000;
    this.groundCamera.minZ = 0.1;
    this.textures = createProceduralTextures(scene);
    this.envLighting = new EnvironmentLighting(scene);
    this.sky = new SkyRig(scene, this.textures, 30);
    this.vegetation = new VegetationField(scene, this.textures, this.sampler);
    this.controls = new GroundControls(
      this.canvas,
      {
        joystickBase: el("joystick"),
        joystickKnob: el("joystickKnob"),
        btnJump: el("btnJump"),
        btnRun: el("btnRun"),
        btnCam: el("btnCam"),
      },
      {
        onSettingsChanged: (s) => {
          this.settings = s;
          if (s.quality !== this.diagnostics.qualityPreset) {
            this.applyQuality(s.quality, true);
          }
        },
      },
    );
    this.controls.settings = this.settings;
    this.controls.installSettingsPanel();
    this.rebuildShadowGenerator();
    // Vegetation respawns (player moved across the map) dispose the old
    // caster meshes; re-register so shadow casting survives indefinitely.
    if (this.vegetation) {
      this.vegetation.onSpawnChanged = () => this.registerShadowCasters();
    }
  }

  private rebuildShadowGenerator(): void {
    if (!this.groundScene || !this.envLighting) {
      return;
    }
    this.shadowGen?.dispose();
    this.shadowGen = null;
    if (!this.quality.shadows) {
      return;
    }
    // Cascaded shadows: splits follow the camera frustum so texel
    // density near the player is high (a single ortho box spanning the
    // 330 m vegetation radius makes character shadows sub-texel).
    // NOTE (QA round m5): shadow pools could not be reproduced in the
    // sandbox SwiftShader renderer under ANY configuration (plain or
    // cascaded generator, every filtering mode/frustum strategy, even a
    // giant world-space test caster at darkness 1.0) although casters,
    // cascade transforms, bounds and material defines all verify
    // correct — the sandbox depth-compare sampling path appears to
    // return fully-lit. Needs physical-device verification (see
    // VISUAL_QA_REPORT.md); the setup here follows Babylon defaults.
    const sg = new CascadedShadowGenerator(this.quality.shadowSize, this.envLighting.sun);
    sg.numCascades = 3;
    sg.lambda = 0.85;
    sg.autoCalcDepthBounds = true;
    // PCF: crisp contact shadows; blur-exponential smeared badly at
    // terrain scales (QA round m2).
    sg.usePercentageCloserFiltering = true;
    sg.setDarkness(0.45);
    sg.bias = -0.0002;
    sg.normalBias = 0.4;
    this.shadowGen = sg;
    this.registerShadowCasters();
  }

  private registerShadowCasters(): void {
    if (!this.shadowGen || !this.vegetation || !this.player || !this.groundScene) {
      return;
    }
    for (const mesh of this.vegetation.getSpawnedMeshes()) {
      this.shadowGen.addShadowCaster(mesh);
    }
    const root: Node = this.player.root;
    const isDescendant = (node: Node): boolean => {
      let cur: Node | null = node;
      while (cur) {
        if (cur === root) return true;
        cur = cur.parent;
      }
      return false;
    };
    for (const mesh of this.groundScene.meshes) {
      if (isDescendant(mesh)) {
        this.shadowGen.addShadowCaster(mesh);
      }
    }
  }

  /** ENU (x=east, z=-north) -> geodetic, via the current frame. */
  private enuToGeo(x: number, z: number, up = 0): GeodeticPosition {
    const f = this.frame as LocalTangentFrame;
    return f.localToGeodetic(x, -z, up);
  }

  /** Effective walkable ground height at an ENU position (wading-aware). */
  private groundHeightAtENU(x: number, z: number): number {
    const geo = this.enuToGeo(x, z);
    const gh = this.sampler.groundHeightAt(geo.latitude, geo.longitude);
    const bh = this.sampler.baseHeightAt(geo.latitude, geo.longitude);
    const sea = !Number.isNaN(bh) && bh < -0.3;
    // At sea the player wades: feet stay within ~1 m of the surface over
     // the visual shelf floor, so the figure is always grounded in view.
    return sea ? Math.max(seabedShelfHeight(gh), -1.05) : gh;
  }

  private inWaterAtENU(x: number, z: number): boolean {
    const geo = this.enuToGeo(x, z);
    const bh = this.sampler.baseHeightAt(geo.latitude, geo.longitude);
    return !Number.isNaN(bh) && bh < -0.3;
  }

  /**
   * (Re)build patch + vegetation centred at lat/lon. When `keepPlayerGeo`
   * is given, the player is re-placed at that geographic position in the
   * new frame (used on recentre/quality change).
   */
  private buildWorldAt(
    lat: number,
    lon: number,
    keepPlayerGeo: GeodeticPosition | null,
  ): void {
    const scene = this.groundScene as Scene;
    const textures = this.textures as ProceduralTextures;
    const q = this.quality;
    this.patch?.dispose();
    const frame = new LocalTangentFrame(lat, lon, 0);
    this.patch = buildGroundPatch(scene, textures, this.sampler, lat, lon, {
      extentHalf: q.extentHalf,
      segments: q.segments,
    });
    const veg = this.vegetation as VegetationField;
    veg.rebuild(lat, lon, frame, q.vegRadius, {
      trees: q.trees,
      rocks: q.rocks,
      bushes: q.bushes,
    });
    this.frame = frame;
    this.anchorLat = lat;
    this.anchorLon = lon;

    const groundH = this.sampler.groundHeightAt(lat, lon);
    // Clouds anchor to the sea-level datum, never the seabed: anchored at
    // groundH they sat kilometres under water over oceans (the floating
    // dark smears in the baseline audit, D1).
    this.sky?.anchorClouds(new Vector3(0, Math.max(groundH, 0), 0));

    if (this.player) {
      let pos: Vector3;
      if (keepPlayerGeo) {
        const enu = frame.geodeticToLocal(
          keepPlayerGeo.latitude,
          keepPlayerGeo.longitude,
          keepPlayerGeo.height,
        );
        pos = new Vector3(enu.x, enu.z, -enu.y);
      } else {
        pos = new Vector3(0, this.groundHeightAtENU(0, 0), 0);
      }
      this.player.placeAt(pos, keepPlayerGeo ? this.player.yaw : 0);
      veg.refreshNearField(
        keepPlayerGeo ? keepPlayerGeo.latitude : lat,
        keepPlayerGeo ? keepPlayerGeo.longitude : lon,
        frame,
        q.grassRadius,
        { grass: q.grassCap, ferns: q.fernCap, flowers: q.flowerCap, reeds: q.reedCap },
      );
      this.cameraSnapped = true;
    }
    this.registerShadowCasters();
  }

  private anchorBabylon(lat: number, lon: number): { position: Vector3; alpha: number; beta: number } {
    const ecef = geodeticToEcef(lat, lon, 0);
    const pos = ecefToBabylon(ecef.x, ecef.y, ecef.z);
    pos.normalize().scaleInPlace(GLOBE_RADIUS);
    const alpha = Math.atan2(pos.z, pos.x);
    const beta = Math.acos(clamp(pos.y / GLOBE_RADIUS, -1, 1));
    return { position: pos, alpha, beta };
  }

  private tweenCamera(durationMs: number, apply: (k: number) => void): Promise<void> {
    return new Promise((resolve) => {
      const t0 = performance.now();
      const step = (t: number): void => {
        const k = clamp((t - t0) / durationMs, 0, 1);
        apply(easeInOutCubic(k));
        if (k < 1) {
          requestAnimationFrame(step);
        } else {
          resolve();
        }
      };
      requestAnimationFrame(step);
    });
  }

  async descendTo(lat: number, lon: number): Promise<void> {
    if (this.mode === "to-ground" || this.mode === "to-globe") {
      return;
    }
    const fromGround = this.mode === "ground";
    this.mode = "to-ground";
    this.controls?.setEnabled(false);
    this.setVeil(true, `Descending to ${formatLatLon(lat, lon)}…`);
    try {
      await this.landcoverPromise;
      await this.sampler.preloadAround(lat, lon);
      this.ensureGroundScene();
      const scene = this.groundScene as Scene;
      if (!this.player) {
        const spawnH = this.sampler.groundHeightAt(lat, lon);
        this.player = new Player(scene, this.textures as ProceduralTextures, new Vector3(0, spawnH, 0));
        this.registerShadowCasters();
      }
      this.buildWorldAt(lat, lon, null);
      if (this.controls) {
        this.controls.yaw = isShowcaseSite(lat, lon) ? -0.61 : 0;
        this.controls.elevation = 0.42;
        this.controls.distance = 9;
        this.controls.settings = this.settings;
      }
      this.smoothTarget = this.player.position.add(new Vector3(0, 1.55, 0));
      this.cameraSnapped = true;

      if (!fromGround) {
        // Animated flight: current globe view -> hover over the anchor.
        this.camera.detachControl();
        const start = {
          alpha: this.camera.alpha,
          beta: this.camera.beta,
          radius: this.camera.radius,
          target: this.camera.getTarget().clone(),
        };
        const anchor = this.anchorBabylon(lat, lon);
        const endAlpha = anchor.alpha + Math.PI * 2 *
          Math.round((start.alpha - anchor.alpha) / (Math.PI * 2));
        const endBeta = clamp(anchor.beta, 0.18, Math.PI - 0.18);
        const endRadius = GLOBE_RADIUS * 1.02;
        await this.tweenCamera(2300, (k) => {
          this.camera.alpha = start.alpha + (endAlpha - start.alpha) * k;
          this.camera.beta = start.beta + (endBeta - start.beta) * k;
          this.camera.radius = start.radius + (endRadius - start.radius) * k;
          this.camera.setTarget(
            Vector3.Lerp(start.target, anchor.position, k),
          );
        });
      }
    } catch (error) {
      this.mode = fromGround ? "ground" : "globe";
      this.setVeil(false);
      if (!fromGround) {
        this.camera.attachControl(this.canvas, true);
      }
      throw error;
    }
    this.mode = "ground";
    document.body.classList.add("mode-ground");
    this.controls?.setEnabled(true);
    this.setVeil(false);
    this.lastGroundHudText = "";
  }

  async returnToGlobe(): Promise<void> {
    if (this.mode !== "ground") {
      return;
    }
    this.mode = "to-globe";
    this.controls?.setEnabled(false);
    this.setVeil(true, "Returning to orbit…");
    document.body.classList.remove("mode-ground");
    const anchor = this.anchorBabylon(this.anchorLat, this.anchorLon);
    this.camera.alpha = anchor.alpha;
    this.camera.beta = clamp(anchor.beta, 0.18, Math.PI - 0.18);
    this.camera.radius = GLOBE_RADIUS * 1.02;
    this.camera.setTarget(anchor.position);
    this.mode = "globe";
    this.setVeil(false);
    const endAlpha = INIT_ALPHA + Math.PI * 2 *
      Math.round((this.camera.alpha - INIT_ALPHA) / (Math.PI * 2));
    const start = {
      alpha: this.camera.alpha,
      beta: this.camera.beta,
      radius: this.camera.radius,
      target: this.camera.getTarget().clone(),
    };
    await this.tweenCamera(1700, (k) => {
      this.camera.alpha = start.alpha + (endAlpha - start.alpha) * k;
      this.camera.beta = start.beta + (INIT_BETA - start.beta) * k;
      this.camera.radius =
        start.radius + (globeFitRadius((this.engine.getRenderWidth() / Math.max(1, this.engine.getRenderHeight())), this.camera.fov) - start.radius) * k;
      this.camera.setTarget(Vector3.Lerp(start.target, Vector3.Zero(), k));
    });
    this.camera.attachControl(this.canvas, true);
  }

  private applyQuality(name: QualityName, rebuild: boolean): void {
    this.quality = QUALITY[name];
    this.settings.quality = name;
    this.diagnostics.qualityPreset = name;
    this.engine.setHardwareScalingLevel(1 / this.quality.pixelRatio);
    if (!this.groundScene) {
      return;
    }
    this.rebuildShadowGenerator();
    if (rebuild && this.player && this.frame) {
      const geo = this.enuToGeo(this.player.position.x, this.player.position.z, this.player.position.y);
      this.buildWorldAt(geo.latitude, geo.longitude, geo);
    }
  }

  private updateGround(dt: number): void {
    if (
      !this.player || !this.frame || !this.controls || !this.envLighting ||
      !this.sky || !this.groundCamera || !this.textures
    ) {
      return;
    }
    const player = this.player;
    const frame = this.controls.poll();
    const wish = this.controls.wishDirection(frame);

    player.update(
      dt,
      {
        wishDirX: wish.x,
        wishDirZ: wish.z,
        run: frame.run,
        jumpPressed: frame.jumpPressed,
      },
      (x, z) => this.groundHeightAtENU(x, z),
      this.vegetation?.obstacles ?? [],
      this.controls.yaw,
      (x, z) => this.inWaterAtENU(x, z),
    );

    const playerGeo = this.enuToGeo(player.position.x, player.position.z, player.position.y);
    const state = environmentAt(this.timeControl.now(), playerGeo.latitude, playerGeo.longitude);
    this.envLighting.apply(this.groundScene as Scene, state, player.position);
    this.sky.update(state, player.position, Math.min(dt, 0.1));
    animateWater(this.textures, this.elapsed);
    this.vegetation?.animateWind(this.elapsed);
    if (this.patch) {
      animateMist(this.patch, this.elapsed);
    }

    // Camera rig: smoothed chase target + orbit offset, ground-clamped.
    let target = player.position.add(new Vector3(0, 1.55, 0));
    if (!Number.isFinite(target.x + target.y + target.z)) {
      // Poisoned position (diag46): fall back to the last good target.
      target = Number.isFinite(this.smoothTarget.x + this.smoothTarget.y + this.smoothTarget.z)
        ? this.smoothTarget.clone()
        : new Vector3(0, 1.55, 0);
    }
    if (
      this.cameraSnapped ||
      !Number.isFinite(this.smoothTarget.x + this.smoothTarget.y + this.smoothTarget.z)
    ) {
      this.smoothTarget.copyFrom(target);
      const off0 = cameraOffset(this.controls.yaw, this.controls.elevation);
      this.smoothCamPos.copyFrom(
        target.add(new Vector3(off0.x, off0.y, off0.z).scale(this.controls.distance)),
      );
      this.cameraSnapped = false;
    }
    const kt = 1 - Math.exp(-22 * dt);
    this.smoothTarget.copyFrom(Vector3.Lerp(this.smoothTarget, target, kt));
    const off = cameraOffset(this.controls.yaw, this.controls.elevation);
    const desired = this.smoothTarget.add(
      new Vector3(off.x, off.y, off.z).scale(this.controls.distance),
    );
    // Segment-aware terrain collision (M6): sample the target->camera
    // segment and truncate it before the first point that would sink
    // into the terrain. Endpoint-only clamps let the camera clip
    // through rises standing between player and camera on steep
    // ground (and when orbiting at low elevation). Truncation pulls
    // the camera closer instead of lifting it, preserving framing.
    const segX = desired.x - this.smoothTarget.x;
    const segY = desired.y - this.smoothTarget.y;
    const segZ = desired.z - this.smoothTarget.z;
    let tLimit = 1;
    for (let i = 1; i <= 8; i++) {
      const t = i / 8;
      const px = this.smoothTarget.x + segX * t;
      const py = this.smoothTarget.y + segY * t;
      const pz = this.smoothTarget.z + segZ * t;
      if (py < this.groundHeightAtENU(px, pz) + 0.4) {
        tLimit = Math.max(0.12, (i - 1) / 8);
        break;
      }
    }
    if (tLimit < 1) {
      desired.copyFromFloats(
        this.smoothTarget.x + segX * tLimit,
        this.smoothTarget.y + segY * tLimit,
        this.smoothTarget.z + segZ * tLimit,
      );
    }
    const minY = this.groundHeightAtENU(desired.x, desired.z) + 0.45;
    if (desired.y < minY) {
      desired.y = minY;
    }
    // Snap faster when collision truncated the segment so the camera
    // never lags into the hillside while pulling in.
    if (!Number.isFinite(desired.x + desired.y + desired.z)) {
      desired.copyFrom(this.smoothTarget);
    }
    const kc = 1 - Math.exp(-(tLimit < 1 ? 30 : 18) * dt);
    this.smoothCamPos.copyFrom(Vector3.Lerp(this.smoothCamPos, desired, kc));
    if (!Number.isFinite(this.smoothCamPos.x + this.smoothCamPos.y + this.smoothCamPos.z)) {
      this.smoothCamPos.copyFrom(desired);
    }
    const floorY = this.groundHeightAtENU(this.smoothCamPos.x, this.smoothCamPos.z) + 0.35;
    if (this.smoothCamPos.y < floorY) {
      this.smoothCamPos.y = floorY;
    }
    this.groundCamera.position.copyFrom(this.smoothCamPos);
    this.groundCamera.setTarget(this.smoothTarget);

    // Patch recentring when the player strays from the anchor.
    const distFromAnchor = Math.hypot(player.position.x, player.position.z);
    if (distFromAnchor > 650 && !this.recentering) {
      this.recenter(playerGeo).catch((e) => {
        this.diagnostics.recordError(e instanceof Error ? e.message : String(e));
      });
    }

    // Grass carpet follows the player.
    if (
      this.vegetation &&
      this.vegetation.grassStale(playerGeo.latitude, playerGeo.longitude)
    ) {
      this.vegetation.refreshNearField(
        playerGeo.latitude,
        playerGeo.longitude,
        this.frame,
        this.quality.grassRadius,
        {
          grass: this.quality.grassCap,
          ferns: this.quality.fernCap,
          flowers: this.quality.flowerCap,
          reeds: this.quality.reedCap,
        },
      );
    }

    this.updateGroundHud(playerGeo);
  }

  private async recenter(playerGeo: GeodeticPosition): Promise<void> {
    this.recentering = true;
    try {
      await this.sampler.preloadAround(playerGeo.latitude, playerGeo.longitude);
      this.buildWorldAt(playerGeo.latitude, playerGeo.longitude, playerGeo);
    } finally {
      this.recentering = false;
    }
  }

  private updateGroundHud(playerGeo: GeodeticPosition): void {
    const cls = this.sampler.classAt(playerGeo.latitude, playerGeo.longitude);
    const h = Math.round(this.groundHeightAtENU(this.player?.position.x ?? 0, this.player?.position.z ?? 0));
    const text = `${formatLatLon(playerGeo.latitude, playerGeo.longitude)} · ${h} m · ${LANDCOVER_NAMES[cls] ?? "terrain"}`;
    if (text !== this.lastGroundHudText) {
      this.lastGroundHudText = text;
      el("groundCoordsChip").textContent = text;
    }
  }

  // -- lifecycle -------------------------------------------------------------

  private installLifecycleHandlers(): void {
    window.addEventListener("resize", () => {
      this.engine.resize();
    });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        this.stopRenderLoop();
      } else if (this.ready) {
        this.startRenderLoop();
        this.engine.resize();
      }
    });

    this.canvas.addEventListener("webglcontextlost", (evt) => {
      evt.preventDefault();
      this.diagnostics.recordError("WebGL context lost (canvas event)");
      el("contextLostOverlay").classList.remove("hidden");
    });
    this.canvas.addEventListener("webglcontextrestored", () => {
      el("contextLostOverlay").classList.add("hidden");
      this.engine.resize();
      this.diagnostics.recordError("WebGL context restored");
    });
  }

  private installGlobalErrorHandlers(): void {
    window.addEventListener("error", (evt) => {
      const message = evt.message || "Unknown runtime error";
      this.diagnostics.recordError(message);
      if (!this.ready) {
        this.showErrorPanel("Something went wrong while starting EARTH", message);
      }
    });
    window.addEventListener("unhandledrejection", (evt) => {
      const reason = evt.reason;
      const message = reason instanceof Error ? reason.message : String(reason);
      this.diagnostics.recordError(message);
      if (!this.ready) {
        this.showErrorPanel("Something went wrong while starting EARTH", message);
      }
    });
  }

  // -- UI --------------------------------------------------------------------

  private panels(): HTMLElement[] {
    return [el("panelData"), el("panelDiag"), el("panelSettings")];
  }

  private closeAllPanels(): void {
    for (const p of this.panels()) {
      p.classList.remove("open");
    }
  }

  private togglePanel(panel: HTMLElement): void {
    const opening = !panel.classList.contains("open");
    this.closeAllPanels();
    if (opening) {
      panel.classList.add("open");
      if (panel === el("panelDiag")) {
        this.updateDiagnosticsPanel();
      }
    }
  }

  private setVeil(on: boolean, text?: string): void {
    const veil = el("transitionVeil");
    if (text) {
      el("veilStatus").textContent = text;
    }
    veil.classList.toggle("on", on);
  }

  private toast(message: string): void {
    const node = el("toast");
    node.textContent = message;
    node.classList.add("on");
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => node.classList.remove("on"), 4200);
  }

  private wireUi(): void {
    const panelData = el("panelData");
    const panelDiag = el("panelDiag");
    const panelSettings = el("panelSettings");

    el("btnData").addEventListener("click", () => this.togglePanel(panelData));
    el("btnDiag").addEventListener("click", () => this.togglePanel(panelDiag));
    el("btnCloseData").addEventListener("click", () => panelData.classList.remove("open"));
    el("btnCloseDiag").addEventListener("click", () => panelDiag.classList.remove("open"));
    el("btnCloseSettings").addEventListener("click", () => panelSettings.classList.remove("open"));
    el("btnGroundData").addEventListener("click", () => this.togglePanel(panelData));
    el("btnGroundSettings").addEventListener("click", () => this.togglePanel(panelSettings));
    el("btnGlobe").addEventListener("click", () => {
      void this.returnToGlobe().catch(() => undefined);
    });
    el("btnReset").addEventListener("click", () => {
      this.camera.alpha = INIT_ALPHA;
      this.camera.beta = INIT_BETA;
      this.camera.radius = globeFitRadius((this.engine.getRenderWidth() / Math.max(1, this.engine.getRenderHeight())), this.camera.fov);
      this.camera.setTarget(Vector3.Zero());
    });
    el("btnDescend").addEventListener("click", () => {
      if (this.selected && this.mode === "globe") {
        void this.descendTo(this.selected.latitude, this.selected.longitude).catch((e) => {
          this.diagnostics.recordError(e instanceof Error ? e.message : String(e));
          this.toast("Could not descend there — try another point.");
          this.camera.attachControl(this.canvas, true);
        });
      }
    });
    el("errorReloadBtn").addEventListener("click", () => window.location.reload());

    // Time controls (ground HUD).
    const timeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>(".time-btn"));
    for (const btn of timeButtons) {
      btn.addEventListener("click", () => {
        const kind = btn.dataset.time;
        switch (kind) {
          case "paused":
            this.timeControl.setMode("paused");
            break;
          case "real":
            this.timeControl.setMode("real");
            break;
          case "fast60":
            this.timeControl.setMode("fast", 60);
            break;
          case "fast300":
            this.timeControl.setMode("fast", 300);
            break;
          case "noon":
            this.timeControl.setLocalTime(12, this.anchorLon);
            break;
          case "midnight":
            this.timeControl.setLocalTime(0, this.anchorLon);
            break;
        }
        if (kind && kind !== "noon" && kind !== "midnight") {
          for (const b of timeButtons) {
            b.classList.toggle("active", b === btn);
          }
        }
      });
    }

    document.addEventListener("keydown", (evt) => {
      if (evt.key === "Escape") {
        const anyOpen = this.panels().some((p) => p.classList.contains("open"));
        if (anyOpen) {
          this.closeAllPanels();
        } else if (this.mode === "ground") {
          void this.returnToGlobe().catch(() => undefined);
        }
      }
    });

    // UTC clock chips (simulated time in ground mode, real time on globe).
    const tick = (): void => {
      const pad = (v: number): string => String(v).padStart(2, "0");
      const fmt = (d: Date): string =>
        `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} UTC`;
      const inGround = this.mode === "ground" || this.mode === "to-ground";
      el("clockChip").textContent = fmt(inGround ? this.timeControl.now() : new Date());
      el("groundClock").textContent = fmt(this.timeControl.now());
    };
    tick();
    window.setInterval(tick, 1000);

    window.setInterval(() => {
      if (panelDiag.classList.contains("open")) {
        this.updateDiagnosticsPanel();
      }
    }, 2000);
  }

  private updateBuildChip(): void {
    const short = BUILD_SHA.length > 7 ? BUILD_SHA.slice(0, 7) : BUILD_SHA;
    el("buildChip").textContent = `build ${short}`;
  }

  private updateDiagnosticsPanel(): void {
    const body = el("diagBody");
    const stats = this.tileClient?.stats;
    const babylonVersion =
      (Engine as unknown as { Version?: string }).Version ?? "8.49.7 (pinned in package.json)";
    const veg = this.vegetation?.counts;
    const lines = [
      `EARTH web ${APP_VERSION}`,
      `Build SHA: ${BUILD_SHA}`,
      `Babylon.js: ${babylonVersion}`,
      `WebGL2: ${this.diagnostics.webGl2Supported ? "supported" : "NOT supported"}`,
      `Renderer: ${this.diagnostics.rendererString}`,
      `Device pixel ratio: ${window.devicePixelRatio}`,
      `Canvas: ${this.canvas.width} x ${this.canvas.height}`,
      `Quality preset: ${this.diagnostics.qualityPreset}`,
      `Mode: ${this.mode}`,
      `Simulated time: ${this.timeControl.now().toISOString()}`,
      this.player
        ? `Anchor: ${this.anchorLat.toFixed(4)}, ${this.anchorLon.toFixed(4)}`
        : "Anchor: — (globe)",
      veg ? `Vegetation: trees=${veg.trees} rocks=${veg.rocks} bushes=${veg.bushes} grass=${veg.grassBlades}` : "Vegetation: —",
      `Base URL: ${import.meta.env.BASE_URL}`,
      "Tiles:",
      stats
        ? `  requests=${stats.requests} network=${stats.networkFetches} cacheHits=${stats.cacheHits}`
        : "  n/a",
      stats
        ? `  downloaded=${(stats.bytesDownloaded / 1024).toFixed(1)} KiB cacheEntries=${stats.cacheEntries} evictions=${stats.cacheEvictions}`
        : "",
      `Last error: ${this.diagnostics.lastError ?? "none"}`,
    ];
    body.textContent = lines.join("\n");
  }

  private setLoading(fraction: number, status: string): void {
    const pct = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
    el("loadingBarFill").style.width = `${pct}%`;
    el("loadingStatus").textContent = status;
  }

  private showErrorPanel(title: string, message: string): void {
    el("loadingScreen").classList.add("hidden");
    el("errorTitle").textContent = title;
    el("errorMessage").textContent = message;
    el("errorPanel").classList.remove("hidden");
    this.diagnostics.recordError(message);
  }

  async run(): Promise<void> {
    try {
      await this.boot();
      this.setReadyOnHandle();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.diagnostics.recordError(message);
      this.showErrorPanel(
        "EARTH could not start",
        `${message} The Diagnostics panel has details. If this keeps happening, try a different browser.`,
      );
    }
  }
}

const app = new EarthApp();
void app.run();
