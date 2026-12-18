import { defineConfig } from "vite";

// Forge Custom UI serves the bundle from a sub-path, so every asset URL must be relative.
export default defineConfig({ base: "./", build: { outDir: "dist", emptyOutDir: true } });
