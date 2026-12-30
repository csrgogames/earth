// EARTH (web) - application entry point.
//
// Boot sequence: WebGL2 check -> Babylon engine/scene -> globe imagery tiles
// (streamed, per-tile) -> ellipsoid globe mesh -> interactive picking.
// Every failure path lands in a readable error panel; the loading screen is
// always resolved one way or the other (never a blank page).

import "./style.css";
import {
  AbstractMesh,
  ArcRotateCamera,
  Color4,
  DirectionalLight,
  Engine,
  HemisphericLight,
  PointerEventTypes,
  Scene,
  Vector3,
} from "@babylonjs/core";
import { TileClient } from "./data/tileClient";
import { Diagnostics } from "./diagnostics";
import type { GeodeticPosition } from "./geo/geodesy";
import {
  babylonToLatLon,
  buildGlobeCanvas,
  createGlobeMesh,
  createMarker,
  formatLatLon,
  GLOBE_RADIUS,
} from "./scene/globe";

const BUILD_SHA: string = __BUILD_SHA__;
const APP_VERSION: string = __APP_VERSION__;

const INIT_ALPHA = 0; // Babylon ArcRotate alpha 0 puts the camera on +X: looking at lon 0 (verified in browser: alpha=PI/2 centred lon -90)
const INIT_BETA = 1.22; // ~20 deg north of the equator
const INIT_RADIUS = 235;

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
}

type DomWindow = Window & { __earth?: EarthDebugHandle };

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (node === null) {
    throw new Error(`Missing required DOM element #${id}`);
  }
  return node as T;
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

  constructor() {
    this.canvas = el<HTMLCanvasElement>("renderCanvas");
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

    this.setLoading(0.1, "Creating the Babylon.js engine…");
    this.engine = new Engine(this.canvas, true, { adaptToDeviceRatio: true }, true);
    this.scene = new Scene(this.engine);
    this.scene.clearColor = new Color4(0.008, 0.016, 0.04, 1);

    this.camera = new ArcRotateCamera(
      "globe-camera",
      INIT_ALPHA,
      INIT_BETA,
      INIT_RADIUS,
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
    this.camera.panningSensibility = 0; // globe mode: orbit + zoom only
    this.camera.wheelPrecision = 60;
    this.camera.pinchPrecision = 80;

    // Milestone 1 lighting: viewer-friendly key light. Milestone 4 replaces
    // this with the real solar direction from date/time/location.
    const hemi = new HemisphericLight("hemi", new Vector3(0, 1, 0), this.scene);
    hemi.intensity = 0.85;
    const sun = new DirectionalLight("key", new Vector3(-0.72, -0.4, -0.55), this.scene);
    sun.intensity = 1.15;

    this.tileClient = new TileClient(import.meta.env.BASE_URL);

    this.startRenderLoop();
    this.installLifecycleHandlers();
    this.installPicking(createMarker(this.scene));

    this.setLoading(0.16, "Streaming globe imagery tiles…");
    const canvas = await buildGlobeCanvas(this.tileClient, 2, (done, total) => {
      const frac = 0.16 + (0.78 * done) / total;
      this.setLoading(frac, `Streaming globe imagery tiles (${done}/${total})…`);
    });

    this.setLoading(0.97, "Building the globe…");
    const globe = createGlobeMesh(this.scene, canvas);
    this.installPickingTarget(globe);

    this.exposeDebugHandle();
    this.ready = true;
    this.setLoading(1, "Ready");
    const loading = el("loadingScreen");
    loading.classList.add("hidden");
    window.setTimeout(() => {
      loading.style.display = "none";
    }, 500);
    this.updateDiagnosticsPanel();
  }

  // -- boot plumbing -------------------------------------------------------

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
      this.scene.render();
      this.updateCenterChip();
    });
  }

  private stopRenderLoop(): void {
    if (!this.renderLoopRunning) {
      return;
    }
    this.renderLoopRunning = false;
    this.engine.stopRenderLoop();
  }

  // -- picking -------------------------------------------------------------

  private marker: ReturnType<typeof createMarker> | null = null;
  private globeMesh: AbstractMesh | null = null;

  private installPicking(marker: ReturnType<typeof createMarker>): void {
    this.marker = marker;
  }

  private installPickingTarget(globe: AbstractMesh): void {
    this.globeMesh = globe;
    // Babylon 8 removed onPointerDown/UpObservable; onPointerObservable
    // carries the event type in info.type.
    this.scene.onPointerObservable.add((info) => {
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

  // -- lifecycle -----------------------------------------------------------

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

  // -- UI ------------------------------------------------------------------

  private wireUi(): void {
    const panelData = el("panelData");
    const panelDiag = el("panelDiag");
    const toggle = (panel: HTMLElement): void => {
      const opening = !panel.classList.contains("open");
      panelData.classList.remove("open");
      panelDiag.classList.remove("open");
      if (opening) {
        panel.classList.add("open");
        if (panel === panelDiag) {
          this.updateDiagnosticsPanel();
        }
      }
    };

    el("btnData").addEventListener("click", () => toggle(panelData));
    el("btnDiag").addEventListener("click", () => toggle(panelDiag));
    el("btnCloseData").addEventListener("click", () => panelData.classList.remove("open"));
    el("btnCloseDiag").addEventListener("click", () => panelDiag.classList.remove("open"));
    el("btnReset").addEventListener("click", () => {
      this.camera.alpha = INIT_ALPHA;
      this.camera.beta = INIT_BETA;
      this.camera.radius = INIT_RADIUS;
      this.camera.setTarget(Vector3.Zero());
    });
    el("errorReloadBtn").addEventListener("click", () => window.location.reload());

    document.addEventListener("keydown", (evt) => {
      if (evt.key === "Escape") {
        panelData.classList.remove("open");
        panelDiag.classList.remove("open");
      }
    });

    // UTC clock chip (real time control arrives in Milestone 4).
    const clock = el("clockChip");
    const tick = (): void => {
      const now = new Date();
      const pad = (v: number): string => String(v).padStart(2, "0");
      clock.textContent = `${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}:${pad(now.getUTCSeconds())} UTC`;
    };
    tick();
    window.setInterval(tick, 1000);

    // Keep the diagnostics panel fresh while it is open.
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
    const lines = [
      `EARTH web ${APP_VERSION}`,
      `Build SHA: ${BUILD_SHA}`,
      `Babylon.js: ${babylonVersion}`,
      `WebGL2: ${this.diagnostics.webGl2Supported ? "supported" : "NOT supported"}`,
      `Renderer: ${this.diagnostics.rendererString}`,
      `Device pixel ratio: ${window.devicePixelRatio}`,
      `Canvas: ${this.canvas.width} x ${this.canvas.height}`,
      `Quality preset: ${this.diagnostics.qualityPreset}`,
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
