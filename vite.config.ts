import { spawnSync } from 'node:child_process';
import { defineConfig, type Plugin } from 'vite';

function canUsePipes() {
  if (process.platform !== 'win32') return true;
  return spawnSync(process.execPath, ['--version'], { stdio: 'pipe', windowsHide: true }).error?.code !== 'EPERM';
}

const nativeTransform = process.env.NEON_BAY_NATIVE_BUILD === '1' || !canUsePipes();

function localTypeScript(): Plugin {
  return {
    name: 'neon-bay-local-typescript',
    enforce: 'pre',
    async transform(source, id) {
      if (!id.endsWith('.ts') || id.includes('/node_modules/')) return;
      const ts = (await import('typescript')).default;
      const result = ts.transpileModule(source, {
        fileName: id,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2020,
          useDefineForClassFields: true,
          isolatedModules: true,
          sourceMap: true,
        },
      });
      return { code: result.outputText, map: result.sourceMapText ?? null };
    },
  };
}

export default defineConfig({
  base: './',
  plugins: nativeTransform ? [localTypeScript()] : [],
  esbuild: nativeTransform ? false : {},
  resolve: { preserveSymlinks: nativeTransform },
  optimizeDeps: nativeTransform ? { noDiscovery: true, include: [] } : undefined,
  publicDir: 'public',
  server: {
    host: '127.0.0.1',
    port: 5178,
    strictPort: false,
  },
  preview: {
    host: '127.0.0.1',
    port: 4178,
  },
  build: {
    // Windows sandboxes can prohibit the piped esbuild service used by Vite.
    target: nativeTransform ? 'esnext' : 'es2020',
    minify: nativeTransform ? false : 'esbuild',
    cssMinify: nativeTransform ? false : 'esbuild',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks: {
          'three-core': ['three'],
          'three-addons': [
            'three/examples/jsm/loaders/GLTFLoader.js',
            'three/examples/jsm/loaders/DRACOLoader.js',
            'three/examples/jsm/loaders/KTX2Loader.js',
            'three/examples/jsm/postprocessing/EffectComposer.js',
            'three/examples/jsm/postprocessing/RenderPass.js',
            'three/examples/jsm/postprocessing/UnrealBloomPass.js',
            'three/examples/jsm/postprocessing/SMAAPass.js',
            'three/examples/jsm/postprocessing/OutputPass.js',
          ],
        },
      },
    },
  },
});
