// EARTH - runtime diagnostics collector (shown in the Diagnostics panel).

export class Diagnostics {
  lastError: string | null = null;
  webGl2Supported = false;
  rendererString = "unknown";
  qualityPreset = "default";
  tileSummary = "no tiles fetched yet";

  recordError(message: string): void {
    this.lastError = message;
  }

  /** Query the unmasked renderer via WEBGL_debug_renderer_info, defensively. */
  probeRenderer(canvas: HTMLCanvasElement): void {
    try {
      const gl = canvas.getContext("webgl2") as WebGL2RenderingContext | null;
      if (gl === null) {
        this.webGl2Supported = false;
        this.rendererString = "WebGL2 context unavailable";
        return;
      }
      this.webGl2Supported = true;
      const ext = gl.getExtension("WEBGL_debug_renderer_info") as
        | { UNMASKED_RENDERER_WEBGL: number }
        | null;
      this.rendererString = ext
        ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL))
        : String(gl.getParameter(gl.RENDERER));
    } catch {
      this.rendererString = "unknown (probe failed)";
    }
  }
}
