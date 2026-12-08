import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { viteSingleFile } from "vite-plugin-singlefile";

/**
 * The card views (Skybridge web runtime + Apps SDK UI) and the local test
 * host. Each is one self-contained HTML file: JS and CSS inlined, no external
 * assets, so a card runs under an empty CSP. One build per page
 * (`VIEW=onboarding|dashboard|host`).
 */
const view = process.env.VIEW ?? "dashboard";
export default defineConfig({
  root: "src/views",
  plugins: [
    {
      name: "skybridge-current-request-handler",
      enforce: "pre",
      transform(code, id) {
        if (!id.endsWith("/skybridge/dist/web/bridges/mcp-app/bridge.js"))
          return;
        // Skybridge 2.1.2 still uses the deprecated ext-apps overload.
        // Use the same params schema and handler with the current signature.
        const oldCall = ".setRequestHandler(ListToolsRequestSchema,";
        if (!code.includes(oldCall)) return;
        return code.replace(
          oldCall,
          '.setRequestHandler("tools/list", { params: ListToolsRequestSchema.shape.params },',
        );
      },
    },
    react(),
    tailwindcss(),
    viteSingleFile(),
  ],
  build: {
    outDir: `../../dist/views/${view}`,
    emptyOutDir: true,
    rolldownOptions: { input: `src/views/${view}.html` },
  },
});
